import { isIPv4 } from "node:net";
import { checkServerIdentity } from "node:tls";
import type { OperationErrorCode } from "stele-core";
import type { TcpFraming } from "./framing";
import {
  createProtocol,
  type ResponseFrame,
  type ResultFrame,
} from "./protocol";
import { TcpWriter } from "./writer";

type Synchronous<T> = T extends { then: (...args: never[]) => unknown }
  ? never
  : T;

/** Both parsers must return synchronously or throw. */
export interface TcpMethod<I, O> {
  name: string;
  parseInput(raw: unknown): Synchronous<I>;
  parseOutput(raw: unknown): Synchronous<O>;
}

export type TcpClientOptions = {
  port: number;
  hostname?: string;
  credential?: string;
  tls?: Pick<Bun.TLSOptions, "ca" | "serverName"> & {
    rejectUnauthorized?: true;
  };
  framing?: TcpFraming;
  maxFrameBytes?: number;
  maxQueuedFrames?: number;
  maxQueuedBytes?: number;
  maxPending?: number;
  connectTimeoutMs?: number;
  frameTimeoutMs?: number;
  timeoutMs?: number;
};

export type TcpCallOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  commandId?: string;
};

export interface TcpClient {
  call<I, O>(
    method: TcpMethod<I, O>,
    input: NoInfer<I>,
    options?: TcpCallOptions,
  ): Promise<O>;
  close(): Promise<void>;
}

type Code =
  OperationErrorCode | "disconnected" | "protocol" | "timeout" | "tls";

export class TcpError extends Error {
  constructor(
    readonly code: Code,
    /** Some request bytes were sent and no usable result was received. */
    readonly indeterminate: boolean,
  ) {
    super(`TCP ${code}`);
    this.name = "TcpError";
  }
}

function validTimeout(value: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
}

function synchronous<T>(value: T): T {
  if (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  ) {
    // Observe rejections without adopting an unbounded parser promise.
    void Promise.resolve(value).catch(() => {});
    throw new TypeError("TCP parsers must be synchronous");
  }
  return value;
}

function configure({
  port,
  hostname = "127.0.0.1",
  credential,
  tls,
  framing,
  maxFrameBytes,
  maxQueuedFrames = 32,
  maxQueuedBytes = 262_144,
  maxPending = 64,
  connectTimeoutMs = 5_000,
  frameTimeoutMs = 5_000,
  timeoutMs = 5_000,
}: TcpClientOptions) {
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535 ||
    typeof hostname !== "string" ||
    !hostname ||
    hostname.trim() !== hostname ||
    ![maxQueuedFrames, maxQueuedBytes, maxPending].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    ) ||
    ![connectTimeoutMs, frameTimeoutMs, timeoutMs].every(validTimeout)
  )
    throw new TcpError("invalid", false);

  const local =
    hostname === "::1" || (isIPv4(hostname) && hostname.startsWith("127."));
  const serverName = tls?.serverName ?? hostname;
  if (
    (!local && !tls) ||
    (tls !== undefined &&
      (!tls ||
        typeof tls !== "object" ||
        (tls.rejectUnauthorized !== undefined &&
          tls.rejectUnauthorized !== true) ||
        typeof serverName !== "string" ||
        !serverName ||
        serverName.trim() !== serverName))
  )
    throw new TcpError("invalid", false);

  const protocol = createProtocol({
    ...(framing !== undefined && { framing }),
    ...(maxFrameBytes !== undefined && { maxFrameBytes }),
  });
  const hello = protocol.request.encode({
    v: 1,
    type: "hello",
    ...(credential !== undefined && { credential }),
  });
  return {
    port,
    hostname,
    connectTimeoutMs,
    tls: tls && { ca: tls.ca, serverName, rejectUnauthorized: true },
    // A custom encoder may return a view reused by another connection while dialing.
    hello: new Uint8Array(hello),
    decoder: protocol.response.decoder(),
    request: protocol.request,
    maxQueuedFrames,
    maxQueuedBytes,
    maxPending,
    frameTimeoutMs,
    timeoutMs,
  };
}

type Pending = {
  emitted: boolean;
  deadlineMs: number;
  expire(): void;
  reply(frame: ResultFrame): void;
  fail(code: Code): void;
};

export async function connectTcp(
  options: TcpClientOptions,
): Promise<TcpClient> {
  let settings: ReturnType<typeof configure>;
  try {
    settings = configure(options);
  } catch {
    throw new TcpError("invalid", false);
  }
  return connect(settings);
}

function connect({
  port,
  hostname,
  tls,
  hello,
  connectTimeoutMs,
  decoder,
  request,
  maxPending,
  frameTimeoutMs,
  timeoutMs: defaultTimeout,
  ...limits
}: ReturnType<typeof configure>): Promise<TcpClient> {
  const opening = Promise.withResolvers<TcpClient>();
  const pending = new Map<string, Pending>();
  let socket: Bun.Socket | undefined;
  let writer: TcpWriter | undefined;
  let state: "connecting" | "ready" | "closed" = "connecting";
  let serial = 0n;
  let partial: ReturnType<typeof setTimeout> | undefined;
  let frameDeadline = 0;
  const deadline = Date.now() + connectTimeoutMs;
  const timer = setTimeout(() => stop("timeout"), connectTimeoutMs);

  function stop(code: Code) {
    if (state === "closed") return;
    if (state === "connecting") opening.reject(new TcpError(code, false));
    state = "closed";
    hello = new Uint8Array();
    clearTimeout(timer);
    clearTimeout(partial);
    writer?.close();
    for (const call of pending.values()) call.fail(code);
    socket?.terminate();
  }

  function disconnected() {
    stop(tls && socket && !writer ? "tls" : "disconnected");
  }

  // Both the promise and open can outlive the connection deadline.
  function track(connection: Bun.Socket) {
    if (socket === connection) return;
    socket = connection;
    if (state === "closed") connection.terminate();
  }

  function login(connection: Bun.Socket) {
    if (Date.now() >= deadline) return stop("timeout");
    writer = new TcpWriter(connection, limits, (reason) =>
      stop(reason === "slow" ? "overloaded" : "disconnected"),
    );
    writer.enqueue(hello);
    hello = new Uint8Array();
  }

  function drain() {
    const now = Date.now();
    if (state === "connecting" && now >= deadline) return stop("timeout");
    if (!writer?.pending) return;
    // A socket event can precede a due timer on a busy event loop.
    for (const entry of pending.values())
      if (now >= entry.deadlineMs) entry.expire();
    writer.drain();
  }

  function receive(frame: ResponseFrame) {
    clearTimeout(partial);
    partial = undefined;
    if (state === "connecting") {
      if (Date.now() >= deadline) return stop("timeout");
      if (frame.type !== "ready" || !writer || writer.pending)
        return stop("protocol");
      clearTimeout(timer);
      state = "ready";
      opening.resolve({
        call,
        async close() {
          stop("disconnected");
        },
      });
      return;
    }
    if (frame.type !== "result") return stop("protocol");
    const entry = pending.get(frame.id);
    // Expired and duplicate results cannot match a subsequent call.
    if (!entry) return;
    if (!entry.emitted || writer?.has(frame.id)) return stop("protocol");
    entry.reply(frame);
  }

  function data(_socket: Bun.Socket, bytes: Uint8Array) {
    if (state === "closed") return;
    if (partial && Date.now() >= frameDeadline) return stop("protocol");
    try {
      decoder.push(bytes, (frame) => {
        receive(frame);
        if (state === "closed") throw new Error("TCP client closed");
      });
      if (decoder.pending && !partial) {
        frameDeadline = Date.now() + frameTimeoutMs;
        partial = setTimeout(() => stop("protocol"), frameTimeoutMs);
      }
    } catch {
      stop("protocol");
    }
  }

  function cancel(id: string) {
    if (!writer || writer.cancel(id)) return;
    try {
      const frame = request.encode({ v: 1, type: "cancel", id });
      if (writer.canQueue(frame.byteLength)) writer.enqueue(frame);
    } catch {
      // Cancellation is best effort. A custom codec cannot fail other calls.
    }
  }

  async function call<I, O>(
    method: TcpMethod<I, O>,
    input: NoInfer<I>,
    { signal, timeoutMs = defaultTimeout, commandId }: TcpCallOptions = {},
  ): Promise<O> {
    function check() {
      if (state !== "ready") throw new TcpError("disconnected", false);
      if (signal?.aborted) throw new TcpError("cancelled", false);
      if (pending.size >= maxPending) throw new TcpError("overloaded", false);
    }
    if (
      !validTimeout(timeoutMs) ||
      (signal !== undefined && !(signal instanceof AbortSignal))
    )
      throw new TcpError("invalid", false);
    check();
    const deadlineMs = Date.now() + timeoutMs;
    const id = String(++serial);
    let frame: Uint8Array;
    try {
      frame = request.encode({
        v: 1,
        type: "call",
        id,
        operation: method.name,
        input: synchronous(method.parseInput(input)),
        deadlineMs,
        ...(commandId !== undefined && { commandId }),
      });
    } catch {
      throw new TcpError("invalid", false);
    }
    // Application validators and custom encoders can reenter this client.
    check();
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) throw new TcpError("timeout", false);
    const result = Promise.withResolvers<O>();
    function release() {
      pending.delete(id);
      signal?.removeEventListener("abort", abort);
      clearTimeout(timeout);
    }
    function abandon(code: "timeout" | "cancelled") {
      if (!pending.has(id)) return;
      entry.fail(code);
      cancel(id);
    }
    const abort = () => abandon("cancelled");
    const expire = () => abandon("timeout");
    const timeout = setTimeout(expire, remaining);
    const entry: Pending = {
      emitted: false,
      deadlineMs,
      expire,
      fail(code) {
        release();
        result.reject(new TcpError(code, entry.emitted));
      },
      reply(reply) {
        if (Date.now() >= deadlineMs) return expire();
        release();
        if (!reply.ok) {
          // Server cancellation or output encoding can fail after commit.
          const uncertain =
            reply.code === "internal" || reply.code === "cancelled";
          return result.reject(new TcpError(reply.code, uncertain));
        }
        try {
          result.resolve(synchronous(method.parseOutput(reply.value)));
        } catch {
          result.reject(new TcpError("invalid", true));
        }
      },
    };
    pending.set(id, entry);
    signal?.addEventListener("abort", abort, { once: true });
    writer!.enqueue(frame, {
      id,
      onStart() {
        entry.emitted = true;
      },
    });
    return result.promise;
  }

  try {
    void Bun.connect({
      hostname,
      port,
      ...(tls && { tls }),
      socket: {
        open(connection) {
          track(connection);
          if (state !== "closed" && !tls) login(connection);
        },
        handshake(connection, success, error) {
          if (!tls || state === "closed") return;
          // With a handshake callback Bun can open and resolve connect before
          // verifying TLS. Require both the chain and the intended peer name.
          try {
            if (
              !success ||
              error ||
              !connection.authorized ||
              checkServerIdentity(
                tls.serverName,
                connection.getPeerCertificate(),
              )
            )
              return stop("tls");
          } catch {
            return stop("tls");
          }
          login(connection);
        },
        data,
        drain,
        error: disconnected,
        close: disconnected,
        end() {
          try {
            decoder.finish();
          } catch {
            return stop("protocol");
          }
          disconnected();
        },
      },
    }).then(track, disconnected);
  } catch {
    disconnected();
  }
  return opening.promise;
}
