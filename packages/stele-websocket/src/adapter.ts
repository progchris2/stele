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
  decodeCall,
  encodeResult,
  isIdentifier,
  isResultCode,
  type CallFrame,
  type ResultFrame,
} from "./protocol";

export type SocketOptions = {
  name: string;
  path: string;
  upgrade: UpgradeOptions;
  operations: readonly OperationBinding[];
  maxInFlight?: number;
  maxSessions?: number;
  maxCallsPerSession?: number;
  maxResponseBytes?: number;
};

type Limits = Required<
  Pick<SocketOptions, "maxSessions" | "maxCallsPerSession" | "maxResponseBytes">
>;

export function websocket(options: SocketOptions): TransportDefinition {
  const {
    name,
    path,
    upgrade,
    operations,
    maxInFlight,
    maxSessions = 256,
    maxCallsPerSession = 16,
    maxResponseBytes = 65_536,
  } = options;
  const limits = { maxSessions, maxCallsPerSession, maxResponseBytes };
  for (const [key, value] of Object.entries(limits))
    if (!Number.isSafeInteger(value) || value < 1)
      throw new RangeError(`Invalid WebSocket ${key}`);
  if (!upgrade) throw new TypeError("Expected a WebSocket handshake");
  if (operations.some((binding) => !isIdentifier(binding.name)))
    throw new TypeError("Invalid WebSocket operation name");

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
    operations,
    create: (host) => new SocketRuntime(host, limits),
  });
}

class Session {
  readonly calls = new Set<string>();
  readonly abort = new AbortController();
  readonly principal;
  readonly expiresAtMs;
  timer?: ReturnType<typeof setTimeout>;

  constructor(
    readonly peer: Peer,
    grant: SessionGrant,
  ) {
    const { tenant, subject } = grant.principal;
    this.principal = Object.freeze({ tenant, subject });
    this.expiresAtMs = grant.expiresAtMs;
  }
}

class SocketRuntime implements TransportInstance {
  private accepting = false;
  private reserved = 0;
  private readonly sessions = new Map<Peer, Session>();
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly host: TransportHost,
    private readonly limits: Limits,
  ) {}

  readonly upgrade: UpgradeAdapter = {
    tryReserve: () => {
      if (!this.accepting || this.reserved >= this.limits.maxSessions)
        return false;
      this.reserved++;
      return true;
    },
    // Core pairs every reservation, even when upgrade fails before open().
    releaseReservation: () => {
      this.reserved--;
    },
    open: (peer, grant) => {
      this.detach(peer);
      const session = new Session(peer, grant);
      this.sessions.set(peer, session);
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
    drain() {},
    close: (peer) => this.detach(peer),
  };

  async open() {
    this.accepting = true;
  }

  withdraw() {
    this.accepting = false;
    for (const session of this.sessions.values()) this.end(session, 1001);
  }

  async close() {
    this.withdraw();
    await Promise.all(this.pending);
  }

  hasPendingWork() {
    return this.pending.size !== 0 || this.sessions.size !== 0;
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
    clearTimeout(session.timer);
    session.abort.abort();
  }

  private end(session: Session, code: number) {
    const { peer } = session;
    if (this.sessions.get(peer) !== session) return;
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
    let call: CallFrame;
    try {
      call = decodeCall(frame);
    } catch {
      return this.end(session, 1007);
    }

    // An error with an active ID could be mistaken for the original reply.
    const { id } = call;
    if (session.calls.has(id)) return this.end(session, 1008);
    if (session.calls.size >= this.limits.maxCallsPerSession)
      return this.reply(session, {
        v: 1,
        type: "result",
        id,
        ok: false,
        code: "overloaded",
      });

    session.calls.add(id);
    const task = Promise.resolve()
      .then(() => this.execute(session, call))
      .catch(() => this.end(session, 1011))
      .finally(() => {
        session.calls.delete(id);
        this.pending.delete(task);
      });
    this.pending.add(task);
  }

  private async execute(session: Session, call: CallFrame) {
    if (!this.current(session)) return;
    const { id, commandId, operation, input } = call;
    let result: ResultFrame;
    try {
      const value = await this.host.dispatch(operation, input, {
        principal: session.principal,
        signal: session.abort.signal,
        deadlineMs: session.expiresAtMs,
        correlationId: id,
        ...(commandId !== undefined && { commandId }),
      });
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
    let frame: string | undefined;
    try {
      frame = encodeResult(result);
    } catch {
      // Only a public failure may escape the serialization boundary.
    }
    if (!frame || Buffer.byteLength(frame) > this.limits.maxResponseBytes) {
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
    if (!this.current(session)) return;
    try {
      if (session.peer.send(frame) === 0) this.end(session, 1011);
    } catch {
      this.end(session, 1011);
    }
  }
}
