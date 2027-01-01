import {
  OperationError,
  STELE_EXTENSION_API_VERSION,
  type OperationBinding,
  type Peer,
  type SessionGrant,
  type TransportDefinition,
  type TransportHost,
  type TransportInstance,
  type UpgradeAdapter,
  type UpgradeOptions,
} from "stele-core";
import { defineTransport } from "stele-transport";
import pkg from "../package.json";
import {
  decisionName,
  groupOperation,
  LocalGroups,
  type GroupOptions,
} from "./groups";
import { SendQueue } from "./send-queue";
import {
  decodeRequest,
  encodeResult,
  isIdentifier,
  isResultCode,
  type CallFrame,
  type GroupFrame,
  type ResultFrame,
} from "./protocol";

export type SocketOptions<T = unknown> = {
  name: string;
  path: string;
  upgrade: UpgradeOptions;
  operations: readonly OperationBinding[];
  maxInFlight?: number;
  maxSessions?: number;
  maxCallsPerSession?: number;
  maxResponseBytes?: number;
  groups?: GroupOptions<T>;
  maxGroupsPerSession?: number;
  maxQueuedMessages?: number;
  maxQueuedBytes?: number;
};

type Limits = Required<
  Pick<
    SocketOptions,
    | "maxSessions"
    | "maxCallsPerSession"
    | "maxResponseBytes"
    | "maxGroupsPerSession"
    | "maxQueuedMessages"
    | "maxQueuedBytes"
  >
>;

export function websocket<T = unknown>(
  options: SocketOptions<T>,
): TransportDefinition {
  const {
    name,
    path,
    upgrade,
    operations,
    maxInFlight,
    maxSessions = 256,
    maxCallsPerSession = 16,
    maxResponseBytes = 65_536,
    maxGroupsPerSession = 32,
    maxQueuedMessages = 32,
    maxQueuedBytes = 262_144,
    groups,
  } = options;
  const limits = {
    maxSessions,
    maxCallsPerSession,
    maxResponseBytes,
    maxGroupsPerSession,
    maxQueuedMessages,
    maxQueuedBytes,
  };
  for (const [key, value] of Object.entries(limits))
    if (!Number.isSafeInteger(value) || value < 1)
      throw new RangeError(`Invalid WebSocket ${key}`);
  if (!upgrade) throw new TypeError("Expected a WebSocket handshake");
  if (operations.some((binding) => !isIdentifier(binding.name)))
    throw new TypeError("Invalid WebSocket operation name");
  if (groups && operations.some((binding) => binding.name === decisionName))
    throw new TypeError("Reserved group operation name");
  const decision = groups && groupOperation(groups.access);
  const onOpen = groups?.onOpen;

  return defineTransport({
    name,
    ...(maxInFlight !== undefined && { maxInFlight }),
    manifest: {
      name: pkg.name,
      version: pkg.version,
      coreRange: pkg.peerDependencies["stele-core"],
      apiVersion: STELE_EXTENSION_API_VERSION,
    },
    endpoint: { kind: "http", path, upgrade },
    operations: decision ? [...operations, decision] : operations,
    create: (host) =>
      new SocketRuntime<T>(
        host,
        limits,
        decision ? Math.max(1, (maxInFlight ?? 64) - 1) : 0,
        onOpen,
      ),
  });
}

class Session {
  readonly calls = new Set<string>();
  readonly memberships = new Map<string, { joined: boolean }>();
  readonly abort = new AbortController();
  readonly principal;
  readonly expiresAtMs;
  timer?: ReturnType<typeof setTimeout>;

  constructor(
    readonly peer: Peer,
    grant: SessionGrant,
    readonly queue: SendQueue,
  ) {
    const { tenant, subject } = grant.principal;
    this.principal = Object.freeze({ tenant, subject });
    this.expiresAtMs = grant.expiresAtMs;
  }
}

class SocketRuntime<T> implements TransportInstance {
  private accepting = false;
  private reserved = 0;
  private readonly sessions = new Map<Peer, Session>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly groups?: LocalGroups<T>;

  constructor(
    private readonly host: TransportHost,
    private readonly limits: Limits,
    fanout: number,
    private readonly onOpen?: GroupOptions<T>["onOpen"],
  ) {
    if (fanout)
      this.groups = new LocalGroups(
        host,
        this.sessions,
        (peer) => {
          const session = this.sessions.get(peer);
          return session && this.current(session) ? session : undefined;
        },
        limits,
        fanout,
        (task) => this.track(task),
      );
  }

  readonly upgrade: UpgradeAdapter = {
    tryReserve: () => {
      if (!this.accepting || this.reserved >= this.limits.maxSessions) {
        if (this.host.sessionMetrics) this.host.sessionMetrics.rejected++;
        return false;
      }
      this.reserved++;
      return true;
    },
    // Core pairs every reservation, even when upgrade fails before open().
    releaseReservation: () => {
      this.reserved--;
    },
    open: (peer, grant) => {
      this.detach(peer);
      const session: Session = new Session(
        peer,
        grant,
        new SendQueue(
          peer,
          this.limits,
          this.host.sessionMetrics,
          (code) => this.end(session, code),
          () => this.current(session),
        ),
      );
      this.sessions.set(peer, session);
      if (this.host.sessionMetrics) this.host.sessionMetrics.activeSessions++;
      const schedule = () => {
        if (!this.current(session)) return;
        const remaining = session.expiresAtMs - Date.now();
        session.timer = setTimeout(
          schedule,
          Math.min(remaining, 2_147_483_647),
        );
      };
      schedule();
    },
    message: (peer, frame) => {
      const session = this.sessions.get(peer);
      if (session && this.current(session)) this.receive(session, frame);
    },
    drain: (peer) =>
      this.sessions.get(peer)?.queue.drain((task) => this.track(task)),
    close: (peer) => this.detach(peer),
  };

  async open() {
    if (this.groups) await this.onOpen?.(this.groups, this.host.signal);
    this.accepting = !this.host.signal.aborted;
  }

  withdraw() {
    this.accepting = false;
    for (const session of this.sessions.values()) this.end(session, 1001);
  }

  async close() {
    this.withdraw();
    // Group callers observe their own rejections, including cancellation.
    await Promise.allSettled(this.pending);
  }

  hasPendingWork() {
    return this.pending.size !== 0 || this.sessions.size !== 0;
  }

  private track<R>(task: Promise<R>): Promise<R> {
    this.pending.add(task);
    const done = () => this.pending.delete(task);
    void task.then(done, done);
    return task;
  }

  private current(session: Session): boolean {
    if (this.sessions.get(session.peer) !== session) return false;
    if (
      !this.accepting ||
      this.host.signal.aborted ||
      this.host.draining.aborted
    )
      this.end(session, 1001);
    else if (session.expiresAtMs <= Date.now()) this.end(session, 1008);
    else return true;
    return false;
  }

  private detach(peer: Peer) {
    const session = this.sessions.get(peer);
    if (!session) return;
    this.sessions.delete(peer);
    if (this.host.sessionMetrics) this.host.sessionMetrics.activeSessions--;
    session.memberships.clear();
    session.queue.close();
    clearTimeout(session.timer);
    session.abort.abort();
  }

  private end(session: Session, code: number) {
    const { peer } = session;
    if (this.sessions.get(peer) !== session) return;
    if (this.host.sessionMetrics) {
      if (code === 1008) this.host.sessionMetrics.rejected++;
      else if (code === 1003 || code === 1007 || code === 1009)
        this.host.sessionMetrics.errors++;
    }
    this.detach(peer);
    // Both native callbacks and abort listeners can re-enter synchronously.
    try {
      peer.close(code);
    } catch {
      try {
        peer.terminate();
      } catch {
        /* Already detached. */
      }
    }
  }

  private receive(session: Session, frame: string | Uint8Array) {
    if (typeof frame !== "string") return this.end(session, 1003);
    let call: CallFrame | GroupFrame;
    try {
      call = decodeRequest(frame);
    } catch {
      return this.end(session, 1007);
    }

    // An error with an active ID could be mistaken for the original reply.
    const { id } = call;
    if (session.calls.has(id) || session.queue.hasReply(id))
      return this.end(session, 1008);
    // Leaving must invalidate a pending join even at full operation capacity.
    if (call.type === "leave") {
      this.groups?.leave(session.peer, call.group);
      return this.reply(
        session,
        this.groups
          ? { v: 1, type: "result", id, ok: true, value: null }
          : { v: 1, type: "result", id, ok: false, code: "denied" },
      );
    }
    if (session.calls.size >= this.limits.maxCallsPerSession)
      return this.reply(session, {
        v: 1,
        type: "result",
        id,
        ok: false,
        code: "overloaded",
      });

    session.calls.add(id);
    const task = this.execute(session, call)
      .catch(() => this.end(session, 1011))
      .finally(() => {
        session.calls.delete(id);
      });
    this.track(task);
  }

  private async execute(session: Session, call: CallFrame | GroupFrame) {
    if (!this.current(session)) return;
    const { id } = call;
    let result: ResultFrame;
    try {
      let value: unknown = null;
      if (call.type === "call") {
        const { commandId, operation, input } = call;
        if (this.groups && operation === decisionName)
          throw new OperationError("denied");
        value = await this.host.dispatch(operation, input, {
          principal: session.principal,
          signal: session.abort.signal,
          deadlineMs: session.expiresAtMs,
          correlationId: id,
          ...(commandId !== undefined && { commandId }),
        });
      } else {
        if (!this.groups) throw new OperationError("denied");
        await this.groups.join(session.peer, call.group, id);
      }
      result = { v: 1, type: "result", id, ok: true, value };
    } catch (error) {
      const code =
        error instanceof OperationError && isResultCode(error.code)
          ? error.code
          : "internal";
      result = { v: 1, type: "result", id, ok: false, code };
    }
    this.reply(session, result);
  }

  private reply(session: Session, result: ResultFrame) {
    if (!this.current(session)) return;
    const metrics = this.host.sessionMetrics;
    let internalError = !result.ok && result.code === "internal";
    if (!result.ok && !internalError && metrics) metrics.rejected++;
    let frame: string | undefined;
    try {
      frame = encodeResult(result);
    } catch {
      // Only a public failure may escape the serialization boundary.
    }
    if (!frame || Buffer.byteLength(frame) > this.limits.maxResponseBytes) {
      internalError = true;
      frame = encodeResult({
        v: 1,
        type: "result",
        id: result.id,
        ok: false,
        code: "internal",
      });
      if (Buffer.byteLength(frame) > this.limits.maxResponseBytes)
        return this.end(session, 1009);
    }
    // A 1009 close already accounts for the failed response in end().
    if (internalError && metrics) metrics.errors++;
    session.queue.write(frame, { id: result.id });
  }
}
