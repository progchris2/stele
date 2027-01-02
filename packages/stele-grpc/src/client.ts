import { constants, type ClientHttp2Stream } from "node:http2";
import { isIP, isIPv4 } from "node:net";
import {
  connect as secure,
  checkServerIdentity,
  type TLSSocket,
} from "node:tls";
import { Code } from "@connectrpc/connect";
import { Http2SessionManager } from "@connectrpc/connect-node";
import { checkMethod, type RpcKind, type RpcMethod } from "./method";
import { GrpcError, Responses } from "./flow-control";
import { RequestWriter, envelope, type BidiCall } from "./duplex";

export { GrpcError, type BidiCall };

export type GrpcClientOptions = {
  port: number;
  hostname?: string;
  tls?: {
    ca?: string | Buffer;
    serverName?: string;
    rejectUnauthorized?: true;
  };
  maxInFlight?: number;
  maxMessageBytes?: number;
  maxMetadataBytes?: number;
  timeoutMs?: number;
  streamTimeoutMs?: number;
  maxQueuedMessages?: number;
  maxQueuedBytes?: number;
};

export type CallOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  credential?: string;
  correlationId?: string;
  commandId?: string;
};

export interface GrpcClient {
  unary<I, O>(
    method: RpcMethod<I, O, "unary">,
    input: NoInfer<I>,
    options?: CallOptions,
  ): Promise<O>;
  serverStream<I, O>(
    method: RpcMethod<I, O, "server">,
    input: NoInfer<I>,
    options?: CallOptions,
  ): AsyncIterable<O>;
  clientStream<I, O>(
    method: RpcMethod<I, O, "client">,
    input: AsyncIterable<NoInfer<I>>,
    options?: CallOptions,
  ): Promise<O>;
  bidi<I, O>(
    method: RpcMethod<I, O, "bidi">,
    options?: CallOptions,
  ): BidiCall<I, O>;
  close(): Promise<void>;
}

function validHost(value: string) {
  return (
    typeof value === "string" &&
    (isIP(value) > 0 || /^[a-z\d](?:[a-z\d.-]*[a-z\d])?$/i.test(value))
  );
}

function configure(options: GrpcClientOptions) {
  const {
    port,
    hostname = "127.0.0.1",
    tls,
    maxInFlight = 64,
    maxMessageBytes = 65536,
    maxMetadataBytes = 8192,
    timeoutMs = 5000,
    streamTimeoutMs = options.timeoutMs ?? 60_000,
    maxQueuedMessages = 32,
    maxQueuedBytes = 256 * 1024,
  } = options;
  const local =
    hostname === "::1" || (isIPv4(hostname) && hostname.startsWith("127."));
  const serverName = tls?.serverName ?? hostname;
  if (
    !validHost(hostname) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    (!local && !tls) ||
    (tls !== undefined &&
      (!tls ||
        typeof tls !== "object" ||
        !validHost(serverName) ||
        (tls.rejectUnauthorized !== undefined &&
          tls.rejectUnauthorized !== true))) ||
    ![
      maxInFlight,
      maxMessageBytes,
      maxMetadataBytes,
      timeoutMs,
      streamTimeoutMs,
      maxQueuedMessages,
      maxQueuedBytes,
    ].every((n) => Number.isSafeInteger(n) && n > 0) ||
    maxMessageBytes > 0xffff_ffff ||
    streamTimeoutMs > 0x7fff_ffff ||
    timeoutMs > 0x7fff_ffff
  )
    throw new GrpcError(Code.InvalidArgument, false);
  const scheme = tls ? "https" : "http";
  const host = isIP(hostname) === 6 ? `[${hostname}]` : hostname;
  const authority = `${host}:${port}`;
  // Never forward arbitrary TLS options (in particular a custom verifier).
  const trust = tls
    ? {
        servername: serverName,
        rejectUnauthorized: true,
        ...(tls.ca !== undefined && { ca: Buffer.from(tls.ca) }),
      }
    : undefined;
  function session() {
    let handshake: TLSSocket | undefined;
    function destroyHandshake() {
      const socket = handshake;
      handshake = undefined;
      socket?.destroy();
    }
    const manager = new Http2SessionManager(
      `${scheme}://${authority}`,
      {},
      trust && {
        createConnection() {
          // On Bun, destroying an HTTP/2 session during the TLS handshake does
          // not release its socket. Retain the dialing socket until secureConnect.
          destroyHandshake();
          const socket = secure({
            ...trust,
            host: hostname,
            port,
            ALPNProtocols: ["h2"],
          });
          handshake = socket;
          const clear = () => {
            if (handshake === socket) handshake = undefined;
          };
          socket.once("close", clear);
          socket.once("secureConnect", () => {
            clear();
            const mismatch = checkServerIdentity(
              serverName,
              socket.getPeerCertificate(),
            );
            if (!socket.authorized || mismatch || socket.alpnProtocol !== "h2")
              socket.destroy(mismatch ?? new Error("TLS verification failed"));
          });
          return socket;
        },
      },
    );
    // Keep at most one continuation attached to a stalled handshake.
    // Cancelled callers must release their frames even while a neighbour waits.
    const waiting = new Set<(ready: boolean) => void>();
    return {
      manager,
      waiting,
      connect(notify: (ready: boolean) => void) {
        waiting.add(notify);
        if (waiting.size === 1)
          void manager.connect().then((state) => {
            // The manager's own timeout can win before any RPC deadline.
            if (state === "error") destroyHandshake();
            for (const complete of waiting) complete(state !== "error");
            waiting.clear();
          });
      },
      abort() {
        destroyHandshake();
        manager.abort();
      },
    };
  }
  return {
    session,
    scheme,
    authority,
    maxInFlight,
    maxMessageBytes,
    maxMetadataBytes,
    timeoutMs,
    streamTimeoutMs,
    maxQueuedMessages,
    maxQueuedBytes,
  };
}

type Settings = ReturnType<typeof configure>;

function headers(
  settings: Settings,
  path: string,
  kind: RpcKind,
  options: CallOptions,
  remaining: () => number,
) {
  const block: Record<string, string> = {
    ":authority": settings.authority,
    ":scheme": settings.scheme,
    "content-type": "application/grpc",
    te: "trailers",
    // Recheck the deadline when Connect copies the headers after dialing.
    get "grpc-timeout"() {
      const ms = remaining();
      return ms <= 99_999_999 ? `${ms}m` : `${Math.ceil(ms / 1000)}S`;
    },
  };
  for (const [name, value] of [
    ["authorization", options.credential],
    ["x-command-id", options.commandId],
    ["x-correlation-id", options.correlationId],
  ] as const) {
    if (value === undefined) continue;
    if (
      typeof value !== "string" ||
      !value ||
      value.trim() !== value ||
      /[^\x20-\x7e]|,/.test(value)
    )
      throw new GrpcError(Code.InvalidArgument, false);
    if (kind !== "unary" && name === "x-command-id") continue;
    block[name] = value;
  }
  let bytes = Buffer.byteLength(":methodPOST:path" + path);
  for (const [key, value] of Object.entries(block))
    bytes += Buffer.byteLength(key) + Buffer.byteLength(value);
  if (bytes > settings.maxMetadataBytes)
    throw new GrpcError(Code.ResourceExhausted, false);
  return block;
}

function handshakeError(error: unknown) {
  // Keep the category for callers, never a socket error, hostname or certificate.
  const reason = String(error);
  const tlsFailure = /hostname|altnames|peer name|alternate names/i.test(reason)
    ? "wrong-name"
    : /unable to verify|issuer|self.signed|unknown ca|untrusted|certificate verify failed/i.test(
          reason,
        )
      ? "unknown-ca"
      : undefined;
  return new GrpcError(Code.Unavailable, false, tlsFailure);
}

// Wait for the terminal status before converting even a valid-looking receipt.
// The public session API gives us the original bytes before Protobuf coercion.
function receive<O>(
  session: Http2SessionManager,
  stream: ClientHttp2Stream,
  settings: Settings,
  responses?: Responses<O>,
  singleStreamReply = false,
) {
  const result = Promise.withResolvers<Uint8Array | undefined>();
  let status: number | undefined;
  let initial = false;
  let bytes = Buffer.alloc(5);
  let offset = 0;
  let failed = false;
  let received = false;
  function reject(code: Code, uncertain = true) {
    failed = true;
    result.reject(new GrpcError(code, uncertain));
  }
  function block(raw: string[], terminal: boolean) {
    let size = 0;
    for (let i = 0; i < raw.length; i += 2) {
      const key = raw[i]!,
        value = raw[i + 1]!;
      size += Buffer.byteLength(key) + Buffer.byteLength(value);
      if (size > settings.maxMetadataBytes)
        return reject(Code.ResourceExhausted);
      if (key === "grpc-status") {
        if (
          !terminal ||
          status !== undefined ||
          !/^(?:[0-9]|1[0-6])$/.test(value)
        )
          return reject(Code.Internal);
        status = Number(value);
      }
    }
  }
  // HTTP/2 can carry multiple 1xx blocks before the final HTTP response.
  stream.on("headers", (_headers, _flags, raw: string[]) => block(raw, false));
  stream.on("response", (headers, flags, raw: string[]) => {
    if (
      headers[":status"] !== 200 ||
      !/^application\/grpc(?:\+proto)?$/i.test(headers["content-type"] ?? "") ||
      (headers["grpc-encoding"] ?? "identity") !== "identity"
    )
      return reject(Code.Internal);
    initial = true;
    // A status in the initial block is legal only for trailers-only replies.
    block(raw, Boolean(flags & constants.NGHTTP2_FLAG_END_STREAM));
  });
  stream.on("trailers", (_headers, _flags, raw: string[]) => block(raw, true));
  stream.on("data", (chunk: Buffer) => {
    if (failed) return;
    if (singleStreamReply && chunk.length && !stream.writableEnded)
      return reject(Code.Internal);
    received ||= chunk.length > 0;
    session.notifyResponseByteRead(stream);
    if (responses) {
      try {
        responses.push(stream, chunk);
      } catch (error) {
        reject(error instanceof GrpcError ? error.status : Code.Internal);
      }
      return;
    }
    let start = 0;
    if (offset < 5) {
      start = Math.min(5 - offset, chunk.length);
      bytes.set(chunk.subarray(0, start), offset);
      offset += start;
      if (offset < 5) return;
      if (bytes[0] !== 0) return reject(Code.Internal);
      const length = bytes.readUInt32BE(1);
      if (
        length > settings.maxMessageBytes ||
        (singleStreamReply && length + 5 > settings.maxQueuedBytes)
      )
        return reject(Code.ResourceExhausted);
      bytes = Buffer.allocUnsafe(length + 5);
    }
    if (chunk.length - start > bytes.length - offset)
      return reject(Code.Internal);
    bytes.set(chunk.subarray(start), offset);
    offset += chunk.length - start;
  });
  stream.on("error", () => reject(Code.Unavailable));
  stream.on("close", () => reject(Code.Unavailable));
  stream.once("end", () => {
    if (!initial || status === undefined) return reject(Code.Unavailable);
    if (status !== 0)
      return reject(
        status,
        received ||
          ![
            Code.InvalidArgument,
            Code.PermissionDenied,
            Code.Unimplemented,
          ].includes(status),
      );
    if (responses) {
      if (responses.partial) return reject(Code.Internal);
      return result.resolve(undefined);
    }
    if (offset !== bytes.length) return reject(Code.Internal);
    result.resolve(bytes.subarray(5));
  });
  return result.promise;
}

// On Bun, close(CANCEL) first emits END_STREAM on an open request. The
// server can then mistake cancellation for a successful client half-close.
// Destroying with an AbortError sends RST_STREAM(CANCEL) directly.
function cancelRequest(stream: ClientHttp2Stream) {
  if (stream.writableEnded) stream.close(constants.NGHTTP2_CANCEL);
  else
    stream.destroy(
      Object.assign(new Error("gRPC request cancelled"), {
        name: "AbortError",
        code: "ABORT_ERR",
      }),
    );
}

type RequestBody<I> =
  | { kind: "unary" | "server"; input: I; writer?: never; source?: never }
  | { kind: "client"; writer: RequestWriter<I>; source: AsyncIterable<I> }
  | { kind: "bidi"; writer: RequestWriter<I>; source?: never };

export async function connectGrpc(
  options: GrpcClientOptions,
): Promise<GrpcClient> {
  const settings = configure(options);
  let session = settings.session();
  let closing: Promise<void> | undefined;
  const active = new Map<() => void, Promise<unknown>>();

  async function call<I, O, T>(
    method: RpcMethod<I, O, RpcKind>,
    body: RequestBody<NoInfer<I>>,
    options: CallOptions = {},
    finish: (frame: Uint8Array | undefined) => T,
    responses?: Responses<O>,
  ): Promise<T> {
    const { writer, source } = body;
    const started = Date.now();
    if (
      !options ||
      typeof options !== "object" ||
      Object.keys(options).some(
        (key) =>
          ![
            "signal",
            "timeoutMs",
            "credential",
            "correlationId",
            "commandId",
          ].includes(key),
      )
    )
      throw new GrpcError(Code.InvalidArgument, false);
    const cap =
      responses || writer ? settings.streamTimeoutMs : settings.timeoutMs;
    const { signal, timeoutMs = cap } = options;
    if (signal !== undefined && !(signal instanceof AbortSignal))
      throw new GrpcError(Code.InvalidArgument, false);
    if (closing) throw new GrpcError(Code.Unavailable, false);
    if (signal?.aborted) throw new GrpcError(Code.Canceled, false);
    if (!Number.isSafeInteger(timeoutMs))
      throw new GrpcError(Code.InvalidArgument, false);
    if (timeoutMs <= 0) throw new GrpcError(Code.DeadlineExceeded, false);
    if (active.size >= settings.maxInFlight)
      throw new GrpcError(Code.ResourceExhausted, false);
    const deadline = started + Math.min(cap, timeoutMs);
    responses?.setBudget(deadline, signal);
    const connection = session;
    const { manager: channel } = connection;
    const ready = Promise.withResolvers<boolean>();
    const done = Promise.withResolvers<T>();
    let stream: ClientHttp2Stream | undefined;
    let sent = false;
    let stopped = false;
    function cancel(status: Code) {
      stopped = true;
      responses?.discard(status);
      const error = new GrpcError(status, sent);
      writer?.close(error);
      if (connection.waiting.delete(ready.resolve)) ready.resolve(false);
      done.reject(error);
    }
    const abort = () => cancel(Code.Canceled);
    const shutdown = () => cancel(Code.Unavailable);
    function check() {
      const ms = deadline - Date.now();
      if (ms <= 0) cancel(Code.DeadlineExceeded);
      if (stopped) throw new GrpcError(Code.Canceled, sent);
      return ms;
    }
    active.set(shutdown, done.promise);
    signal?.addEventListener("abort", abort, { once: true });
    responses?.controller.signal.addEventListener("abort", abort, {
      once: true,
    });
    const timer = setTimeout(
      () => cancel(Code.DeadlineExceeded),
      Math.max(0, deadline - Date.now()),
    );
    async function send() {
      try {
        checkMethod(method, body.kind);
        if (
          body.kind === "client" &&
          typeof source?.[Symbol.asyncIterator] !== "function"
        )
          throw new TypeError("Missing request source");
      } catch {
        throw new GrpcError(Code.InvalidArgument, false);
      }
      const wire = writer
        ? undefined
        : envelope(
            method.input.encode,
            body.input,
            settings,
            responses ? settings.maxQueuedBytes : Infinity,
          );
      const path = method.path;
      const fields = headers(settings, path, method.kind, options, check);
      // No request (including credential headers) before a verified connection.
      check();
      connection.connect(ready.resolve);
      if (!(await ready.promise)) throw handshakeError(channel.error());
      check();
      stream = await channel.request("POST", path, fields, {
        endStream: false,
      });
      if (stopped) {
        stream.on("error", () => {});
        cancelRequest(stream);
        return;
      }
      check();
      const response = receive(channel, stream, settings, responses, !!source);
      sent = true;
      if (writer) {
        writer.attach(stream, check, done.reject);
        if (source) void writer.pump(source);
      } else {
        stream.end(wire);
      }
      const bytes = await response;
      check();
      let output;
      try {
        output = finish(bytes);
      } catch {
        throw new GrpcError(Code.Internal, true);
      }
      check();
      done.resolve(output);
    }
    void send().catch((error) =>
      done.reject(
        error instanceof GrpcError
          ? error
          : new GrpcError(Code.Unavailable, sent),
      ),
    );
    try {
      return await done.promise;
    } finally {
      stopped = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      responses?.controller.signal.removeEventListener("abort", abort);
      active.delete(shutdown);
      if (
        stream &&
        !stream.closed &&
        (!stream.readableEnded || !stream.writableEnded)
      )
        cancelRequest(stream);
      if (!active.size && channel.state() === "connecting") {
        connection.abort();
        session = settings.session();
      }
    }
  }

  return {
    unary<I, O>(
      method: RpcMethod<I, O, "unary">,
      input: NoInfer<I>,
      options?: CallOptions,
    ) {
      return call(method, { kind: "unary", input }, options, (frame) => {
        if (!frame) throw new Error("Missing unary response");
        return method.output.decode(frame);
      });
    },
    serverStream<I, O>(
      method: RpcMethod<I, O, "server">,
      input: NoInfer<I>,
      options?: CallOptions,
    ) {
      return new Responses<O>(
        settings,
        (sink) =>
          call(method, { kind: "server", input }, options, () => {}, sink),
        (bytes) => method.output.decode(bytes),
      );
    },
    clientStream<I, O>(
      method: RpcMethod<I, O, "client">,
      input: AsyncIterable<NoInfer<I>>,
      options?: CallOptions,
    ) {
      const writer = new RequestWriter<I>(method.input.encode, settings);
      return call(
        method,
        { kind: "client", writer, source: input },
        options,
        (frame) => {
          if (!frame) throw new Error("Missing stream response");
          return method.output.decode(frame);
        },
      ).finally(() => writer.close());
    },
    bidi<I, O>(method: RpcMethod<I, O, "bidi">, options?: CallOptions) {
      const writer = new RequestWriter<I>(method.input.encode, settings);
      const responses = new Responses<O>(
        settings,
        async (sink) => {
          try {
            await call(
              method,
              { kind: "bidi", writer },
              options,
              () => {},
              sink,
            );
            writer.close();
          } catch (error) {
            writer.close(
              error instanceof GrpcError
                ? error
                : new GrpcError(Code.Internal, true),
            );
            throw error;
          }
        },
        (bytes) => method.output.decode(bytes),
      );
      return {
        send: (input: I) => writer.send(input),
        end: () => writer.end(),
        responses,
        cancel: () => responses.controller.abort(),
      };
    },
    close() {
      if (!closing) {
        closing = Promise.allSettled(active.values()).then(() => {
          session.abort();
        });
        for (const stop of active.keys()) stop();
      }
      return closing;
    },
  };
}
