import {
  STELE_EXTENSION_API_VERSION,
  type OperationBinding,
  type Principal,
  type TransportDefinition,
  type TransportHost,
  type TransportInstance,
} from "stele-core";
import { defineTransport } from "stele-transport";
import pkg from "../package.json";
import { createProtocol, isLoopback, type DatagramFrame } from "./protocol";

export interface UdpOptions {
  name: string;
  port: number;
  operations: readonly OperationBinding<unknown, void>[];
  authenticate:
    "public" | ((proof: string, signal: AbortSignal) => Promise<Principal>);
  hostname?: string;
  onBound?(port: number): void;
  maxDatagramBytes?: number;
  maxInFlight?: number;
  timeoutMs?: number;
}

function configure(options: UdpOptions) {
  const {
    hostname = "127.0.0.1",
    port,
    authenticate,
    onBound,
    maxInFlight = 64,
    timeoutMs = 5_000,
  } = options;
  if (!isLoopback(hostname)) throw new TypeError("Invalid UDP hostname");
  if (typeof authenticate !== "function" && authenticate !== "public")
    throw new TypeError("Invalid UDP authentication");
  if (onBound !== undefined && typeof onBound !== "function")
    throw new TypeError("Invalid UDP binding callback");
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647
  )
    throw new RangeError("Invalid UDP timeoutMs");
  for (const { name } of options.operations)
    if (!name.isWellFormed() || Buffer.byteLength(name) > 128)
      throw new TypeError("Invalid UDP operation name");
  return {
    hostname,
    port,
    authenticate,
    onBound,
    maxInFlight,
    timeoutMs,
    protocol: createProtocol(options),
  };
}

export function udp(options: UdpOptions): TransportDefinition {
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
    create: (host) => new UdpServer(host, settings),
  });
}

function snapshotPrincipal(value: Principal): Principal {
  if (
    !value ||
    !Object.hasOwn(value, "tenant") ||
    !Object.hasOwn(value, "subject")
  )
    throw new TypeError("Invalid UDP principal");
  const { tenant, subject } = value;
  if (
    typeof tenant !== "string" ||
    !tenant.trim() ||
    typeof subject !== "string" ||
    !subject.trim()
  )
    throw new TypeError("Invalid UDP principal");
  return { tenant, subject };
}

type Socket = Bun.udp.Socket<"buffer">;

class UdpServer implements TransportInstance {
  private socket: Socket | undefined;
  private opening: Promise<void> | undefined;
  private withdrawn = false;
  private readonly metrics;
  private readonly verifying = new Set<AbortController>();
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly host: TransportHost,
    private readonly settings: ReturnType<typeof configure>,
  ) {
    this.metrics = host.sessionMetrics;
  }

  private retiring() {
    return (
      this.withdrawn || this.host.signal.aborted || this.host.draining.aborted
    );
  }

  private accepting() {
    return (
      !this.retiring() &&
      !this.opening &&
      !!this.socket &&
      !this.socket.closed &&
      this.host.accepting?.() === true
    );
  }

  async open() {
    if (this.host.mode !== "network" || this.retiring()) return;
    if (typeof this.host.accepting !== "function")
      throw new TypeError("UDP requires TransportHost.accepting");
    this.opening = this.bind();
    try {
      await this.opening;
    } finally {
      this.opening = undefined;
    }
  }

  private async bind() {
    const { hostname, port, onBound } = this.settings;
    const socket = await Bun.udpSocket({
      hostname,
      port,
      socket: {
        data: (_socket, bytes, _port, _address, flags) =>
          this.receive(bytes, flags.truncated),
        error: (socket) => this.socketError(socket),
      },
    });
    this.socket = socket;
    try {
      if (this.retiring()) return this.withdraw();
      if (socket.closed) throw new Error("UDP listener closed during startup");
      await onBound?.(socket.port);
      if (this.retiring()) return this.withdraw();
      if (socket.closed) throw new Error("UDP listener closed during startup");
    } catch (error) {
      this.withdraw();
      throw error;
    }
  }

  private socketError(socket: Socket) {
    if (this.retiring()) return;
    if (this.metrics) this.metrics.errors++;
    // UDP errors may concern a single packet. Only loss of the listener is fatal.
    if (socket === this.socket && socket.closed) {
      this.withdraw();
      this.host.fatal(new Error("UDP listener closed unexpectedly"));
    }
  }

  private reject() {
    if (this.metrics) this.metrics.rejected++;
  }

  private receive(bytes: Uint8Array, truncated: boolean) {
    const { protocol, maxInFlight, timeoutMs } = this.settings;
    if (
      !this.accepting() ||
      truncated ||
      bytes.byteLength > protocol.maxDatagramBytes ||
      this.pending.size >= maxInFlight
    )
      return this.reject();
    const deadlineMs = Date.now() + timeoutMs;
    let frame: DatagramFrame;
    try {
      frame = protocol.decode(bytes);
    } catch {
      return this.reject();
    }
    // Own the decoded input and reserve capacity before any application code.
    const task = Promise.resolve().then(() => this.process(frame, deadlineMs));
    this.pending.add(task);
    const release = () => this.pending.delete(task);
    void task.then(release, release);
  }

  private async process(frame: DatagramFrame, deadlineMs: number) {
    const { authenticate } = this.settings;
    const remaining = deadlineMs - Date.now();
    if (!this.accepting() || remaining <= 0) return this.reject();
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      let principal: Principal | undefined;
      if (authenticate !== "public") {
        if (!Object.hasOwn(frame, "proof") || !frame.proof)
          return this.reject();
        this.verifying.add(controller);
        try {
          principal = snapshotPrincipal(
            await authenticate(frame.proof, signal),
          );
        } catch {
          return this.reject();
        } finally {
          this.verifying.delete(controller);
        }
      }
      if (signal.aborted || !this.accepting() || deadlineMs <= Date.now())
        return this.reject();
      try {
        await this.host.dispatch(frame.operation, frame.input, {
          ...(principal && { principal }),
          signal,
          deadlineMs,
        });
      } catch {
        // Core records every operation outcome. UDP never sends a response.
      }
    } finally {
      clearTimeout(timer);
    }
  }

  withdraw() {
    this.withdrawn = true;
    for (const controller of this.verifying) controller.abort();
    if (this.socket && !this.socket.closed) this.socket.close();
    this.socket = undefined;
  }

  async close() {
    this.withdraw();
    // open() reports any acquisition failure to Core.
    await this.opening?.catch(() => undefined);
    await Promise.allSettled(this.pending);
  }

  hasPendingWork() {
    return !!this.opening || !!this.socket || this.pending.size > 0;
  }
}
