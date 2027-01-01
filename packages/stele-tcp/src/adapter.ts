import { isIPv4 } from "node:net";
import {
  STELE_EXTENSION_API_VERSION,
  type OperationBinding,
  type SessionGrant,
  type TransportDefinition,
  type TransportHost,
  type TransportInstance,
} from "stele-core";
import { defineTransport } from "stele-transport";
import pkg from "../package.json";
import { TcpConnection } from "./connection";
import type { TcpFraming } from "./framing";
import { createProtocol } from "./protocol";

export type TcpOptions = {
  name: string;
  port: number;
  operations: readonly OperationBinding[];
  authenticate:
    | "public"
    | ((credential: string, signal: AbortSignal) => Promise<SessionGrant>);
  hostname?: string;
  tls?: Bun.TLSOptions;
  framing?: TcpFraming;
  onBound?(port: number): void;
  maxConnections?: number;
  maxInFlight?: number;
  maxFrameBytes?: number;
  maxQueuedFrames?: number;
  maxQueuedBytes?: number;
  helloTimeoutMs?: number;
  authTimeoutMs?: number;
  frameTimeoutMs?: number;
  idleTimeoutMs?: number;
  timeoutMs?: number;
};

function configure(options: TcpOptions) {
  const {
    port,
    hostname = "127.0.0.1",
    tls,
    onBound,
    authenticate,
    framing,
    maxConnections = 128,
    maxInFlight = 64,
    maxQueuedFrames = 32,
    maxQueuedBytes = 262_144,
    helloTimeoutMs = 5_000,
    authTimeoutMs = 5_000,
    frameTimeoutMs = 5_000,
    idleTimeoutMs = 30_000,
    timeoutMs = 5_000,
  } = options;
  const limits = {
    maxConnections,
    maxInFlight,
    maxQueuedFrames,
    maxQueuedBytes,
    helloTimeoutMs,
    authTimeoutMs,
    frameTimeoutMs,
    idleTimeoutMs,
    timeoutMs,
  };
  for (const [key, value] of Object.entries(limits)) {
    if (
      !Number.isSafeInteger(value) ||
      value < 1 ||
      (key.endsWith("Ms") && value > 2_147_483_647)
    )
      throw new RangeError(`Invalid TCP ${key}`);
  }
  if (
    typeof hostname !== "string" ||
    !hostname.trim() ||
    hostname !== hostname.trim()
  )
    throw new TypeError("Invalid TCP hostname");
  const loopback =
    hostname === "::1" || (isIPv4(hostname) && hostname.startsWith("127."));
  const secure = tls === undefined ? undefined : { ...tls };
  if (
    (!loopback && !secure) ||
    (secure &&
      (!secure.key || !secure.cert || secure.rejectUnauthorized === false))
  )
    throw new TypeError("Expected TCP server TLS credentials");
  if (typeof authenticate !== "function" && authenticate !== "public")
    throw new TypeError("Invalid TCP authentication");
  if (onBound !== undefined && typeof onBound !== "function")
    throw new TypeError("Invalid TCP binding callback");
  if (
    framing !== undefined &&
    (typeof framing?.encode !== "function" ||
      typeof framing.decoder !== "function")
  )
    throw new TypeError("Invalid TCP framing");
  for (const { name } of options.operations)
    if (!name.isWellFormed() || Buffer.byteLength(name) > 128)
      throw new TypeError("Invalid TCP operation name");
  return {
    ...limits,
    hostname,
    port,
    tls: secure,
    onBound,
    authenticate,
    protocol: createProtocol(options),
  };
}

export function tcp(options: TcpOptions): TransportDefinition {
  const snapshot = { ...options };
  const settings = configure(snapshot);
  return defineTransport({
    name: snapshot.name,
    maxInFlight: settings.maxInFlight,
    endpoint: { kind: "listener", port: settings.port },
    operations: snapshot.operations,
    manifest: {
      name: pkg.name,
      version: pkg.version,
      coreRange: pkg.peerDependencies["stele-core"],
      apiVersion: STELE_EXTENSION_API_VERSION,
    },
    create: (host) => new TcpServer(host, settings),
  });
}

type Data = TcpConnection | undefined;

export class TcpServer implements TransportInstance {
  private listener: Bun.TCPSocketListener<Data> | undefined;
  private withdrawn = false;
  private readonly peers = new Set<TcpConnection>();
  private readonly authentications = new Set<Promise<void>>();
  private readonly calls = new Set<Promise<void>>();

  constructor(
    readonly host: TransportHost,
    readonly settings: ReturnType<typeof configure>,
  ) {}

  accepting(): boolean {
    return (
      !this.withdrawn &&
      !this.host.signal.aborted &&
      !this.host.draining.aborted &&
      this.host.accepting?.() === true
    );
  }

  async open() {
    if (
      this.host.mode !== "network" ||
      this.withdrawn ||
      this.host.signal.aborted
    )
      return;
    if (typeof this.host.accepting !== "function")
      throw new TypeError("TCP requires TransportHost.accepting");
    const { hostname, port, tls, onBound } = this.settings;
    // Bun reports binding failure synchronously. Its error/close callbacks are
    // per socket, never evidence of a permanently failed listener.
    const listener = Bun.listen<Data>({
      hostname,
      port,
      exclusive: true,
      ...(tls && { tls }),
      socket: {
        open: (socket) => this.attach(socket),
        handshake: (socket, success) => socket.data?.handshake(success),
        data: (socket, bytes) => socket.data?.receive(bytes),
        drain: (socket) => socket.data?.drain(),
        end: (socket) => socket.data?.end(),
        error: (socket) => socket.data?.close("error"),
        close: (socket, error) =>
          socket.data?.close(error ? "error" : undefined),
      },
    });
    this.listener = listener;
    try {
      if (!this.withdrawn && !this.host.signal.aborted)
        await onBound?.(listener.port);
      if (this.withdrawn || this.host.signal.aborted) this.withdraw();
    } catch (error) {
      this.withdraw();
      throw error;
    }
  }

  private attach(socket: Bun.Socket<Data>) {
    const metrics = this.host.sessionMetrics;
    if (!this.accepting() || this.peers.size >= this.settings.maxConnections) {
      if (metrics) metrics.rejected++;
      socket.terminate();
      return;
    }
    try {
      const connection = new TcpConnection(socket, this, () => {
        this.peers.delete(connection);
        if (metrics) metrics.activeSessions--;
      });
      socket.data = connection;
      this.peers.add(connection);
      if (metrics) metrics.activeSessions++;
    } catch {
      if (metrics) metrics.errors++;
      socket.terminate();
    }
  }

  // Reserve before running user code. A disconnected peer cannot release a
  // slot occupied by an authenticator that ignores its cancellation signal.
  start(kind: "auth" | "call", work: () => Promise<void>): boolean {
    const auth = kind === "auth";
    const pending = auth ? this.authentications : this.calls;
    const limit = auth
      ? this.settings.maxConnections
      : this.settings.maxInFlight;
    if (pending.size >= limit) return false;
    const task = Promise.resolve().then(work);
    pending.add(task);
    const release = () => pending.delete(task);
    void task.then(release, release);
    return true;
  }

  withdraw() {
    this.withdrawn = true;
    this.listener?.stop(false);
    this.listener = undefined;
    for (const peer of this.peers) peer.withdraw();
  }

  async close() {
    this.withdraw();
    for (const peer of this.peers) peer.close();
    await Promise.allSettled([...this.authentications, ...this.calls]);
  }

  hasPendingWork() {
    return (
      !!this.listener ||
      !!this.peers.size ||
      !!this.authentications.size ||
      !!this.calls.size
    );
  }
}
