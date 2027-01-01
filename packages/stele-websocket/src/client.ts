import {
  decodeResponse,
  encodeFrame,
  isIdentifier,
  type CallFrame,
  type GroupFrame,
  type EventFrame,
  type ResultCode,
  type ResultFrame,
} from "./protocol";

export interface Method<I, O> {
  name: string;
  parseInput(raw: unknown): I;
  parseOutput(raw: unknown): O;
}

export type ClientOptions = {
  maxResponseBytes?: number;
  signal?: AbortSignal;
  reconnect?: { maxAttempts: number; delayMs: number };
  /** Supply a new socket on each attempt, e.g. for credentials outside a browser. */
  createSocket?: (url: URL) => WebSocket;
  onSubscriptionError?: (group: string, error: unknown) => void;
};

export type CallOptions = {
  commandId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export interface SocketClient {
  call<I, O>(
    method: Method<I, O>,
    input: NoInfer<I>,
    options?: CallOptions,
  ): Promise<O>;
  subscribe<T>(
    group: string,
    parse: (raw: unknown) => T,
    receive: (value: NoInfer<T>) => void,
  ): Promise<() => void>;
  close(): Promise<void>;
}

export class SocketError extends Error {
  constructor(
    readonly code: ResultCode | "disconnected" | "indeterminate",
    readonly commandId?: string,
    cause?: unknown,
  ) {
    super(`WebSocket ${code}`, { cause });
    this.name = "SocketError";
  }
}

type Pending = {
  reply(frame: ResultFrame): void;
  lost(cause: unknown): void;
};

type Subscription = {
  active: boolean;
  deliver(raw: unknown): void;
};

const defaultTimeout = 10_000;

function validDelay(ms: number, min: number) {
  return Number.isSafeInteger(ms) && ms >= min && ms <= 2_147_483_647;
}

function acknowledgement(raw: unknown) {
  if (raw !== null) throw new TypeError("Invalid group acknowledgement");
}

export async function connect(
  url: URL,
  options: ClientOptions = {},
): Promise<SocketClient> {
  const { signal, reconnect, maxResponseBytes } = options;
  signal?.throwIfAborted();
  if (
    maxResponseBytes !== undefined &&
    (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1)
  )
    throw new RangeError("Invalid response size limit");
  if (
    reconnect &&
    (!Number.isSafeInteger(reconnect.maxAttempts) ||
      reconnect.maxAttempts < 0 ||
      !validDelay(reconnect.delayMs, 0))
  )
    throw new RangeError("Invalid reconnect options");
  return new Client(url.href, { ...options }).open();
}

class Client implements SocketClient {
  private socket: WebSocket | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private remaining: number;
  private readonly delay: number;
  private readonly initial = Promise.withResolvers<SocketClient>();
  private readonly pending = new Map<string, Pending>();
  private readonly groups = new Map<string, Subscription>();
  private serial = 0;

  constructor(
    private readonly href: string,
    private readonly options: ClientOptions,
  ) {
    this.remaining = options.reconnect?.maxAttempts ?? 0;
    this.delay = options.reconnect?.delayMs ?? 0;
  }

  open() {
    this.options.signal?.addEventListener("abort", this.abort, { once: true });
    this.attempt();
    return this.initial.promise;
  }

  private readonly abort = () => this.end(this.options.signal?.reason);

  private attempt() {
    if (this.closed) return;
    let socket: WebSocket;
    try {
      socket =
        this.options.createSocket?.(new URL(this.href)) ??
        new WebSocket(this.href);
    } catch (error) {
      this.disconnected(error);
      return;
    }
    if (this.closed) return socket.close();
    this.socket = socket;
    this.timer = setTimeout(() => {
      if (this.socket === socket)
        this.disconnected(
          new DOMException("Connection timeout", "TimeoutError"),
        );
    }, defaultTimeout);
    socket.onopen = () => {
      if (this.socket !== socket) return;
      clearTimeout(this.timer);
      this.initial.resolve(this);
      void this.restore(socket);
    };
    socket.onmessage = ({ data }) => {
      if (this.socket === socket) this.receive(data);
    };
    socket.onerror = socket.onclose = () => {
      if (this.socket === socket)
        this.disconnected(new SocketError("disconnected"));
    };
  }

  private detach(cause: unknown) {
    clearTimeout(this.timer);
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      socket.close();
    }
    for (const subscription of this.groups.values())
      subscription.active = false;
    for (const request of this.pending.values()) request.lost(cause);
  }

  private disconnected(cause: unknown) {
    if (this.closed) return;
    if (this.remaining === 0) return this.end(cause);
    this.remaining--;
    this.detach(cause);
    this.timer = setTimeout(() => this.attempt(), this.delay);
  }

  private end(cause: unknown) {
    if (this.closed) return;
    this.closed = true;
    this.options.signal?.removeEventListener("abort", this.abort);
    this.detach(cause);
    this.groups.clear();
    this.initial.reject(cause);
  }

  async close() {
    this.end(new SocketError("disconnected"));
  }

  async call<I, O>(
    method: Method<I, O>,
    input: NoInfer<I>,
    options: CallOptions = {},
  ): Promise<O> {
    const { commandId } = options;
    if (
      !isIdentifier(method.name) ||
      (commandId !== undefined && !isIdentifier(commandId))
    )
      throw new TypeError("Invalid operation or command identifier");
    return this.request(
      {
        v: 1,
        type: "call",
        id: String(++this.serial),
        operation: method.name,
        input: method.parseInput(input),
        ...(commandId !== undefined && { commandId }),
      },
      (raw) => method.parseOutput(raw),
      options,
    );
  }

  private async request<T>(
    frame: CallFrame | GroupFrame,
    parse: (raw: unknown) => T,
    { signal, timeoutMs = defaultTimeout }: CallOptions = {},
  ): Promise<T> {
    if (!validDelay(timeoutMs, 1)) throw new RangeError("Invalid timeout");
    const text = encodeFrame(frame);
    signal?.throwIfAborted();
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN)
      throw new SocketError("disconnected");
    const { id } = frame;
    const commandId = frame.type === "call" ? frame.commandId : undefined;
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        this.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      };
      const uncertain = (cause: unknown) =>
        commandId ? new SocketError("indeterminate", commandId, cause) : cause;
      const lost = (cause: unknown) => {
        cleanup();
        reject(uncertain(cause));
      };
      const abort = () => lost(signal?.reason);
      const timer = setTimeout(
        () => lost(new DOMException("Response timeout", "TimeoutError")),
        timeoutMs,
      );
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        lost,
        reply(result) {
          cleanup();
          if (!result.ok) {
            const error = new SocketError(result.code);
            // Cancellation and reply encoding can fail after the write commits.
            if (result.code === "internal" || result.code === "cancelled")
              return reject(uncertain(error));
            return reject(error);
          }
          try {
            resolve(parse(result.value));
          } catch (error) {
            reject(uncertain(error));
          }
        },
      });
      try {
        socket.send(text);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  private receive(data: unknown) {
    let frame;
    try {
      frame = decodeResponse(data, this.options.maxResponseBytes);
    } catch (error) {
      this.end(error);
      return;
    }
    if (frame.type === "result") {
      // A cancelled or timed-out call may still complete on the server.
      this.pending.get(frame.id)?.reply(frame);
      return;
    }
    const subscription = this.groups.get(frame.group);
    if (subscription?.active) void this.deliver(subscription, frame);
  }

  private async deliver(
    subscription: Subscription,
    { group, data }: EventFrame,
  ) {
    try {
      await subscription.deliver(data);
    } catch (error) {
      void this.notify(group, error);
    }
  }

  private async notify(group: string, error: unknown) {
    try {
      await this.options.onSubscriptionError?.(group, error);
    } catch {
      // An application observer must not interrupt other groups or reconnection.
    }
  }

  private async join(group: string, subscription: Subscription) {
    const socket = this.socket;
    try {
      await this.request(
        { v: 1, type: "join", id: String(++this.serial), group },
        (raw) => {
          acknowledgement(raw);
          subscription.active = true;
        },
      );
    } catch (error) {
      // A late or malformed acknowledgement does not mean the join failed.
      if (
        !(error instanceof SocketError) &&
        this.socket === socket &&
        this.groups.get(group) === subscription
      )
        this.leave(group);
      throw error;
    }
  }

  private leave(group: string) {
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) return;
    void this.request(
      { v: 1, type: "leave", id: String(++this.serial), group },
      acknowledgement,
    ).catch((error) => {
      if (this.socket !== socket) return;
      // A fresh session is the only safe fallback for an unconfirmed leave.
      this.disconnected(error);
      void this.notify(group, error);
    });
  }

  private async restore(socket: WebSocket) {
    // Restore in order, without bursting past the server's concurrent call limit.
    for (const [group, subscription] of [...this.groups]) {
      if (this.socket !== socket) return;
      if (this.groups.get(group) !== subscription) continue;
      try {
        await this.join(group, subscription);
      } catch (error) {
        if (this.socket !== socket || this.groups.get(group) !== subscription)
          continue;
        this.groups.delete(group);
        void this.notify(group, error);
      }
    }
  }

  async subscribe<T>(
    group: string,
    parse: (raw: unknown) => T,
    receive: (value: NoInfer<T>) => void,
  ): Promise<() => void> {
    if (!isIdentifier(group) || this.groups.has(group))
      throw new TypeError("Invalid or duplicate group");
    const subscription: Subscription = {
      active: false,
      deliver: (raw) => receive(parse(raw)),
    };
    this.groups.set(group, subscription);
    try {
      await this.join(group, subscription);
    } catch (error) {
      this.groups.delete(group);
      throw error;
    }
    return () => {
      if (this.groups.get(group) !== subscription) return;
      this.groups.delete(group);
      this.leave(group);
    };
  }
}
