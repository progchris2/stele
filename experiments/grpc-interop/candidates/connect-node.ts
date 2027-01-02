import { createSecureServer, createServer } from "node:http2";
import {
  Code,
  ConnectError,
  createClient,
  type HandlerContext,
} from "@connectrpc/connect";
import {
  connectNodeAdapter,
  createGrpcTransport,
  Http2SessionManager,
} from "@connectrpc/connect-node";
import { Inventory } from "../gen/es/stele/inventory/v1/inventory_pb.ts";
import {
  address,
  deadlineMs,
  identity,
  maxSend,
  open,
  result,
  root,
  run,
  scenario,
  service,
  stats,
  type Client,
} from "./probe.ts";

const limits = {
  readMaxBytes: 65536,
  writeMaxBytes: maxSend,
  acceptCompression: [],
};
function create(): Client {
  const baseUrl = `${root ? "https" : "http"}://${address}`;
  const sessionManager = new Http2SessionManager(
    baseUrl,
    {},
    root ? { ca: root, servername: "localhost" } : {},
  );
  const transport = createGrpcTransport({ ...limits, baseUrl, sessionManager });
  const client = createClient(Inventory, transport);
  function options(token: string, signal?: AbortSignal) {
    return {
      timeoutMs: deadlineMs,
      headers: { authorization: token },
      signal:
        scenario === "expired"
          ? AbortSignal.abort(
              new ConnectError("expired", Code.DeadlineExceeded),
            )
          : signal,
      onHeader: (headers: Headers) => {
        result.initial = headers.get("x-start") === "accepted";
      },
      onTrailer: (trailers: Headers) => {
        result.trailers = trailers.get("x-end") === "complete";
      },
    };
  }
  return {
    reserve: (input, token) => client.reserve(input, options(token)),
    watch: (input, token, signal) =>
      client.watchStock(input, options(token, signal)),
    count: (lines, token) =>
      client.countStock(
        (async function* () {
          yield* lines;
        })(),
        { ...options(token), timeoutMs: 2000 },
      ),
    check: (input, token) => client.checkStock(input, options(token)),
    code(error) {
      if (!(error instanceof ConnectError)) throw error;
      result.trailers = error.metadata.get("x-end") === "complete";
      return error.code;
    },
    close: () => sessionManager.abort(),
  };
}

function begin(ctx: HandlerContext) {
  if (ctx.protocolName !== "grpc") throw new Error("expected native gRPC");
  open(ctx.requestHeader.get("authorization"));
  if (scenario !== "loss") ctx.responseHeader.set("x-start", "accepted");
  ctx.responseTrailer.set("x-end", "complete");
  return ctx.signal;
}
async function listen() {
  const handler = connectNodeAdapter({
    ...limits,
    grpc: true,
    connect: false,
    grpcWeb: false,
    // This public read option is consumed by Protobuf-ES when parsing.
    // The calibration must reach the handler after exactly one parser access.
    binaryOptions: {
      get readUnknownFields() {
        stats.decoded++;
        return true;
      },
    },
    routes(router) {
      router.service(Inventory, {
        async reserve(input, ctx) {
          const receipt = await service.reserve(input, begin(ctx));
          ctx.signal.throwIfAborted();
          // The shared binary options are also copied by the response writer.
          // The matrix therefore checks two accesses after both RPCs.
          if (scenario === "oversize") {
            stats.valid &&= stats.decoded === 1;
          }
          return receipt;
        },
        async *watchStock(input, ctx) {
          yield* service.watch(input, begin(ctx));
          ctx.signal.throwIfAborted();
          if (scenario === "partial" || scenario === "cancel-server")
            throw new ConnectError(
              "stopped",
              scenario === "partial" ? Code.PermissionDenied : Code.Canceled,
            );
        },
        countStock(input, ctx) {
          begin(ctx);
          return service.count(input);
        },
        checkStock(input, ctx) {
          begin(ctx);
          return service.check(input);
        },
      });
    },
  });
  const server = identity
    ? createSecureServer(identity, handler)
    : createServer(handler);
  // Observe HTTP/2 headers before routing, decoding or invoking the service.
  server.prependListener("stream", (_stream, headers) => {
    if ("authorization" in headers) stats.authHeaders++;
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const bound = server.address();
  if (!bound || typeof bound === "string") throw new Error("missing port");
  return {
    port: bound.port,
    stop: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
await run(create, listen);
