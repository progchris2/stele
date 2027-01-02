import {
  createSecureServer,
  createServer,
  type Http2Server,
  type Http2SecureServer,
  type Http2ServerRequest,
  type Http2ServerResponse,
  type ServerHttp2Session,
} from "node:http2";
import type { Socket } from "node:net";
import {
  Code,
  createConnectRouter,
  createContextKey,
} from "@connectrpc/connect";
import type { TransportHost, TransportInstance } from "stele-core";
import type { Settings } from "./adapter";
import { ServerCall, reply } from "./call";

const current = createContextKey<ServerCall | undefined>(undefined);

function handlers({ routes, maxMessageBytes }: Settings) {
  const router = createConnectRouter({
    grpc: true,
    connect: false,
    grpcWeb: false,
    acceptCompression: [],
    readMaxBytes: maxMessageBytes,
    writeMaxBytes: maxMessageBytes,
  });
  for (const { method } of routes.values()) {
    if (method.kind === "server")
      router.rpc(method.descriptor, (input, ctx) =>
        ctx.values.get(current)!.stream(input),
      );
    else if (method.kind === "client")
      router.rpc(method.descriptor, (input, ctx) =>
        ctx.values.get(current)!.aggregate(input),
      );
    else if (method.kind === "bidi")
      router.rpc(method.descriptor, (input, ctx) =>
        ctx.values.get(current)!.duplex(input),
      );
    else
      router.rpc(method.descriptor, (input, ctx) =>
        ctx.values.get(current)!.invoke(input),
      );
  }
  return new Map(
    router.handlers.map((handler) => [handler.requestPath, handler]),
  );
}

export class GrpcServer implements TransportInstance {
  private readonly handlers;
  private readonly sessions = new Set<ServerHttp2Session>();
  private readonly handshakes = new Set<Socket>();
  private readonly pending = new Map<ServerCall, Promise<void>>();
  private listener: Http2Server | Http2SecureServer | undefined;
  private withdrawn = false;
  private bound = false;
  private readonly stopped = Promise.withResolvers<void>();

  constructor(
    readonly host: TransportHost,
    readonly settings: Settings,
  ) {
    this.handlers = handlers(settings);
  }

  accepting() {
    return (
      !this.withdrawn &&
      !this.host.signal.aborted &&
      !this.host.draining.aborted &&
      this.host.accepting?.() === true
    );
  }

  async open() {
    const { host } = this;
    if (
      typeof host.dispatchStream !== "function" &&
      Array.from(this.settings.routes.values()).some(
        ({ method }) => method.kind !== "unary",
      )
    )
      throw new TypeError("gRPC streams require TransportHost.dispatchStream");
    if (host.mode !== "network" || host.signal.aborted || this.withdrawn)
      return;
    if (typeof host.accepting !== "function")
      throw new TypeError("gRPC requires TransportHost.accepting");
    const { hostname, port, tls, onBound } = this.settings;
    const listener = tls
      ? createSecureServer(tls, this.receive)
      : createServer(this.receive);
    this.listener = listener;
    host.signal.addEventListener("abort", this.withdraw, { once: true });
    const ready = Promise.withResolvers<void>();
    const lost = () => {
      if (this.withdrawn) return;
      this.withdraw();
      host.fatal(new Error("gRPC listener lost"));
    };
    // A TCP client can hold the TLS socket open without ever creating an
    // HTTP/2 session. Such sockets must not delay listener shutdown.
    if (tls) {
      listener.on("connection", (socket: Socket) => {
        if (this.withdrawn) return socket.destroy();
        this.handshakes.add(socket);
        socket.once("close", () => {
          this.handshakes.delete(socket);
          this.checkStopped();
        });
      });
      listener.on("secureConnection", (socket: Socket) =>
        this.handshakes.delete(socket),
      );
    }
    listener.on("session", (session) => this.attach(session));
    listener.on("error", (error: Error) => {
      if (this.bound) lost();
      else ready.reject(error);
    });
    listener.once("close", () => {
      this.listener = undefined;
      this.checkStopped();
      if (this.bound) lost();
      else ready.reject(new Error("gRPC listener closed before bind"));
    });
    try {
      listener.listen({ host: hostname, port, exclusive: true }, () => {
        this.bound = true;
        ready.resolve();
      });
      await ready.promise;
      const address = listener.address();
      if (!address || typeof address === "string")
        throw new Error("Missing gRPC port");
      if (this.withdrawn) listener.close();
      else await onBound?.(address.port);
    } catch (error) {
      this.withdraw();
      if (!this.bound) {
        this.listener = undefined;
        this.checkStopped();
      }
      throw error;
    }
  }

  private attach(session: ServerHttp2Session) {
    if (this.withdrawn) return session.destroy();
    const metrics = this.host.sessionMetrics;
    this.sessions.add(session);
    if (metrics) metrics.activeSessions++;
    session.on("error", () => {
      if (metrics) metrics.errors++;
    });
    session.once("close", () => {
      this.sessions.delete(session);
      if (metrics) metrics.activeSessions--;
      this.checkStopped();
    });
  }

  private readonly receive = (
    req: Http2ServerRequest,
    res: Http2ServerResponse,
  ) => {
    const metrics = this.host.sessionMetrics;
    const reject = (code: Code) => {
      if (metrics) metrics.rejected++;
      reply(res, code);
    };
    if (!this.accepting()) return reject(Code.Unavailable);
    if (this.pending.size >= this.settings.maxInFlight)
      return reject(Code.ResourceExhausted);
    const handler = this.handlers.get(req.url);
    const route = this.settings.routes.get(req.url);
    if (
      !handler ||
      !route ||
      req.method !== "POST" ||
      !/^application\/grpc(?:\+proto)?$/i.test(
        req.headers["content-type"] ?? "",
      ) ||
      (req.headers["grpc-encoding"] ?? "identity") !== "identity"
    )
      return reject(Code.Unimplemented);
    const call = new ServerCall(this, req, res, route);
    // Publish the slot synchronously, before any user code or body reader runs.
    const task = Promise.resolve().then(() => call.run(handler, current));
    this.pending.set(call, task);
    const release = () => this.pending.delete(call);
    void task.then(release, release);
  };

  readonly withdraw = () => {
    if (this.withdrawn) return;
    this.withdrawn = true;
    this.host.signal.removeEventListener("abort", this.withdraw);
    if (this.bound && this.listener?.listening) this.listener.close();
    for (const socket of this.handshakes) socket.destroy();
    for (const call of this.pending.keys()) call.withdraw();
  };

  private checkStopped() {
    // Bun can report the listener close before its last socket close.
    if (!this.listener && !this.sessions.size && !this.handshakes.size)
      this.stopped.resolve();
  }

  async close() {
    this.withdraw();
    for (const call of this.pending.keys()) call.closeWriter();
    await Promise.allSettled(this.pending.values());
    for (const session of this.sessions) session.destroy();
    this.checkStopped();
    await this.stopped.promise;
  }

  hasPendingWork() {
    return (
      !!this.listener ||
      !!this.pending.size ||
      !!this.sessions.size ||
      !!this.handshakes.size
    );
  }
}
