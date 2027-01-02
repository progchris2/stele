import {
  connect,
  type ClientHttp2Session,
  type OutgoingHttpHeaders,
} from "node:http2";
import { expect, onTestFinished } from "vitest";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  OperationHandler,
  OperationPolicy,
  operation,
  type OperationContext,
} from "stele-core";
import { grpc, unary, type GrpcOptions } from "stele-grpc";
import { reserve, type Receipt, type Reservation } from "../examples/inventory";

export const hostname = "127.0.0.1";
export const defaults: GrpcOptions = {
  name: "test",
  port: 0,
  routes: [],
  authenticate: "public",
};
export const success = { confirmed: true, reservationId: "A" } as const;
export const request = Buffer.from([10, 1, 65, 16, 1]);
export const grant = (
  subject = "alice",
  expiresAtMs = Date.now() + 60_000,
) => ({
  principal: { tenant: "north", subject },
  expiresAtMs,
});

export function frame(bytes: Uint8Array) {
  const prefix = Buffer.alloc(5);
  prefix.writeUInt32BE(bytes.length, 1);
  return Buffer.concat([prefix, bytes]);
}

export function channel(port: number, ca?: Buffer) {
  const client = ca
    ? connect(`https://${hostname}:${port}`, { ca, servername: "localhost" })
    : connect(`http://${hostname}:${port}`);
  onTestFinished(() => client.destroy());
  return client;
}

// Read both response HEADERS blocks so a duplicate terminal status cannot pass.
export function rpc(
  client: ClientHttp2Session,
  headers: OutgoingHttpHeaders = {},
) {
  const stream = client.request({
    ":method": "POST",
    ":path": reserve.path,
    "content-type": "application/grpc",
    te: "trailers",
    ...headers,
  });
  const chunks: Buffer[] = [];
  const statuses: string[] = [];
  const messages: unknown[] = [];
  let http: number | undefined;
  let contentType: string | undefined;
  const done = Promise.withResolvers<void>();
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  for (const event of ["response", "trailers"] as const) {
    stream.on(event, (block, _flags, raw: string[]) => {
      if (event === "response") {
        http = Number(block[":status"]);
        contentType = block["content-type"];
      }
      for (let i = 0; i < raw.length; i += 2)
        if (raw[i] === "grpc-status") statuses.push(raw[i + 1]!);
      if (block["grpc-message"] !== undefined)
        messages.push(block["grpc-message"]);
    });
  }
  stream.on("error", done.reject);
  // Some tests intentionally disconnect before they await any response.
  void done.promise.catch(() => {});
  stream.on("end", () => done.resolve());
  return {
    stream,
    async result(code: number) {
      await done.promise;
      expect(http).toBe(200);
      expect(contentType).toBe("application/grpc");
      expect(statuses).toEqual([String(code)]);
      expect(messages).toEqual([]);
      const body = Buffer.concat(chunks);
      if (code !== 0) expect(body.length).toBe(0);
      return body;
    },
  };
}

export function send(
  client: ClientHttp2Session,
  code: number,
  headers: OutgoingHttpHeaders = {},
  body: Uint8Array = frame(request),
) {
  const call = rpc(client, headers);
  call.stream.end(body);
  return call.result(code);
}

export function fixture(
  options: Partial<GrpcOptions> & {
    shutdownTimeoutMs?: number;
    protect?: boolean;
    method?: typeof reserve;
  } = {},
  run: (
    input: Reservation,
    ctx: OperationContext,
  ) => Promise<Receipt> = async () => success,
) {
  const { shutdownTimeoutMs, protect, method = reserve, ...settings } = options;
  const ports: number[] = [];
  const calls: OperationContext[] = [];
  const inputs: Reservation[] = [];
  class Allowed extends OperationPolicy<Reservation> {
    async allows(input: Reservation, ctx: OperationContext) {
      return input.sku === "A" && ctx.principal?.tenant === "north";
    }
  }
  class Reserve extends OperationHandler<Reservation, Receipt> {
    async handle(input: Reservation, ctx: OperationContext) {
      calls.push(ctx);
      inputs.push(input);
      return run(input, ctx);
    }
  }
  const route = unary(
    method,
    operation({
      name: "allocate",
      parse: reserve.input.parse,
      handler: Reserve,
      access: protect ? Allowed : "public",
    }),
  );
  const definition = grpc({
    ...defaults,
    routes: [route],
    onBound: (port) => ports.push(port),
    ...settings,
  });
  class App extends Application {}
  const app = new App({
    config: new ConfigService({ HOST: hostname, METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    httpListen: false,
    ...(shutdownTimeoutMs !== undefined && { shutdownTimeoutMs }),
    transports: [definition],
  });
  onTestFinished(() => app.stop());
  return {
    app,
    ports,
    calls,
    inputs,
    route,
    async open(ca?: Buffer) {
      await app.listen();
      return channel(ports.at(-1)!, ca);
    },
    metric(name: string, value: number) {
      expect(app.metrics).toContain(
        `stele_transport_${name}{transport="test"} ${value}\n`,
      );
    },
  };
}
