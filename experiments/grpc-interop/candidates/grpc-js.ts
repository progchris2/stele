import { once } from "node:events";
import {
  type Call,
  credentials,
  Metadata,
  Server,
  ServerCredentials,
  ServerInterceptingCall,
  type ServerUnaryCall,
  type ServerWritableStream,
  status,
  type StatusObject,
} from "@grpc/grpc-js";
import {
  InventoryClient,
  type InventoryServer,
  InventoryService,
} from "../gen/grpc/stele/inventory/v1/inventory.ts";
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
  type Level,
} from "./probe.ts";

const limits = {
  "grpc.max_receive_message_length": 65536,
  "grpc.max_send_message_length": maxSend,
  "grpc.max_metadata_size": 8192,
};
function metadata(key: string, value: string) {
  const values = new Metadata();
  values.set(key, value);
  return values;
}
function observe<T extends Call>(call: T) {
  call.on("metadata", (md: Metadata) => {
    result.initial = md.get("x-start")[0] === "accepted";
  });
  call.on("status", (end: StatusObject) => {
    result.trailers = end.metadata.get("x-end")[0] === "complete";
  });
  return call;
}

function create(): Client {
  const channel = new InventoryClient(
    address,
    root ? credentials.createSsl(root) : credentials.createInsecure(),
    {
      ...limits,
      "grpc.enable_retries": 0,
      // Dial only the IPv4 listener. Keep localhost as the verified TLS name
      // so an unused ::1 endpoint cannot hide the certificate error.
      ...(root && { "grpc.ssl_target_name_override": "localhost" }),
    },
  );
  const options = () => ({
    deadline: Date.now() + (scenario === "expired" ? -1000 : deadlineMs),
  });
  const headers = (token: string) => metadata("authorization", token);
  return {
    reserve: (input, token) =>
      new Promise((resolve, reject) => {
        observe(
          channel.reserve(input, headers(token), options(), (error, receipt) =>
            error ? reject(error) : resolve(receipt),
          ),
        );
      }),
    watch(input, token, signal) {
      const call = observe(
        channel.watchStock(input, headers(token), options()),
      );
      signal.addEventListener("abort", () => call.cancel(), { once: true });
      return call;
    },
    count: (lines, token) =>
      new Promise((resolve, reject) => {
        const call = observe(
          channel.countStock(
            headers(token),
            { deadline: Date.now() + 2000 },
            (error, total) => (error ? reject(error) : resolve(total)),
          ),
        );
        for (const line of lines) call.write(line);
        call.end();
      }),
    async *check(input, token) {
      const call = observe(channel.checkStock(headers(token), options()));
      const writing = (async () => {
        for await (const item of input)
          if (!call.write(item)) await once(call, "drain");
        call.end();
      })();
      yield* call;
      await writing;
    },
    code(error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        typeof error.code !== "number"
      )
        throw error;
      return error.code;
    },
    close: () => channel.close(),
  };
}

function begin(
  call: Pick<ServerUnaryCall<unknown, unknown>, "metadata" | "sendMetadata"> & {
    once: (name: "cancelled", listener: () => void) => void;
  },
) {
  const controller = new AbortController();
  call.once("cancelled", () => controller.abort());
  const tokens = call.metadata.get("authorization");
  open(tokens.length === 1 ? tokens[0].toString() : null);
  if (scenario !== "loss") call.sendMetadata(metadata("x-start", "accepted"));
  return controller.signal;
}
function trailers() {
  return metadata("x-end", "complete");
}
async function write(
  call: ServerWritableStream<unknown, Level>,
  items: AsyncIterable<Level>,
) {
  for await (const item of items) {
    await new Promise<void>((resolve, reject) =>
      call.write(item, (error?: Error | null) =>
        error ? reject(error) : resolve(),
      ),
    );
  }
  if (scenario === "partial" || scenario === "cancel-server") {
    call.emit("error", {
      code:
        scenario === "partial" ? status.PERMISSION_DENIED : status.CANCELLED,
      details: "stopped",
      metadata: trailers(),
    });
  } else call.end(trailers());
}

async function listen() {
  const server = new Server({
    ...limits,
    interceptors: [
      (_method, call) =>
        new ServerInterceptingCall(call, {
          start(next) {
            next({
              onReceiveMetadata(metadata, forward) {
                if (metadata.get("authorization").length) stats.authHeaders++;
                forward(metadata);
              },
            });
          },
        }),
    ],
  });
  const routes: InventoryServer = {
    async reserve(call, done) {
      const response = await service.reserve(call.request, begin(call));
      if (!call.cancelled) done(null, response, trailers());
    },
    watchStock(call) {
      return write(call, service.watch(call.request, begin(call)));
    },
    async countStock(call, done) {
      begin(call);
      done(null, await service.count(call), trailers());
    },
    checkStock(call) {
      begin(call);
      let received = 0;
      call.on("data", (item) => {
        if (item.sku !== "A" || ++received > 2)
          throw new Error("unexpected duplex request");
        if (received === 1)
          call.write({
            sku: "A",
            available: 1,
            revision: 9_007_199_254_740_993n,
          });
      });
      call.on("end", () => {
        if (received !== 2) throw new Error("missing duplex request");
        call.write({
          sku: "A",
          available: 1,
          revision: 9_007_199_254_740_993n,
        });
        call.end(trailers());
      });
    },
  };
  const reserve = InventoryService.reserve;
  server.addService(
    {
      ...InventoryService,
      reserve: {
        ...reserve,
        requestDeserialize(bytes: Buffer) {
          stats.decoded++;
          return reserve.requestDeserialize(bytes);
        },
      },
    },
    routes,
  );
  const security = identity
    ? ServerCredentials.createSsl(null, [
        { private_key: identity.key, cert_chain: identity.cert },
      ])
    : ServerCredentials.createInsecure();
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync(address, security, (error, port) =>
      error ? reject(error) : resolve(port),
    ),
  );
  return {
    port,
    stop: () =>
      new Promise<void>((resolve, reject) =>
        server.tryShutdown((error) => (error ? reject(error) : resolve())),
      ),
  };
}
await run(create, listen);
