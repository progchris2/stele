import { once } from "node:events";
import { createServer } from "node:http2";
import {
  Application,
  ConfigService,
  factory,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  Service,
  StreamHandler,
  streamOperation,
  Token,
  type Component,
  type OperationContext,
  type OperationStream,
  type Provider,
} from "stele-core";
import {
  bidi,
  clientStream,
  grpc,
  serverStream,
  unary,
  type GrpcRoute,
  type RpcMethod,
} from "stele-grpc";
import { tcp } from "stele-tcp";
import { connectTcp } from "stele-tcp/client";
import { udp } from "stele-udp";
import { openUdp } from "stele-udp/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { checkStock } from "../examples/check-stock";
import {
  countStock,
  type CountLine,
  type CountSummary,
} from "../examples/count-stock";
import { reserve, type Receipt, type Reservation } from "../examples/inventory";
import type { StockLevel, StockQuery } from "../examples/watch-stock";
import {
  channel,
  frame,
  hostname,
  level,
  rpc,
  send,
  success,
  watch,
} from "./fixture";

class Reserve extends OperationHandler<Reservation, Receipt> {
  async handle() {
    return success;
  }
}

function reservation(
  handler: Component<OperationHandler<Reservation, Receipt>>,
) {
  return unary(
    reserve,
    operation({
      name: "reserve",
      parse: reserve.input.parse,
      handler,
      access: "public",
    }),
  );
}

function stream<I, O>(
  method: RpcMethod<I, O, "server" | "client" | "bidi">,
  handler: Component<StreamHandler<I, O>>,
) {
  return streamOperation<I, O>({
    name: method.descriptor.localName,
    parse: method.input.parse,
    handler,
    access: "public",
  });
}

const echo = { name: "echo", parseInput: String, parseOutput: String };

function mixed({
  routes = [reservation(Reserve)],
  grpcPort = 0,
  providers = [],
}: { routes?: GrpcRoute[]; grpcPort?: number; providers?: Provider[] } = {}) {
  const ports = { tcp: 0, udp: 0, grpc: 0 };
  const received = Promise.withResolvers<string>();
  class Echo extends OperationHandler<string, string> {
    async handle(input: string) {
      return input;
    }
  }
  class Record extends OperationHandler<string, void> {
    async handle(input: string) {
      received.resolve(input);
    }
  }
  class App extends Application {
    override readonly providers = providers;
  }
  const app = new App({
    config: new ConfigService({ HOST: hostname, METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    shutdownTimeoutMs: 500,
    transports: [
      tcp({
        name: "tcp",
        port: 0,
        onBound: (bound) => (ports.tcp = bound),
        authenticate: "public",
        operations: [
          operation({
            name: echo.name,
            parse: String,
            handler: Echo,
            access: "public",
          }),
        ],
      }),
      udp({
        name: "udp",
        port: 0,
        onBound: (bound) => (ports.udp = bound),
        authenticate: "public",
        operations: [
          operation({
            name: echo.name,
            parse: String,
            handler: Record,
            access: "public",
          }),
        ],
      }),
      grpc({
        name: "grpc",
        port: grpcPort,
        onBound: (bound) => (ports.grpc = bound),
        authenticate: "public",
        routes,
      }),
    ],
  });
  onTestFinished(() => app.stop());
  return { app, ports, received: received.promise };
}

function bind(port: number) {
  return Bun.listen({ hostname, port, exclusive: true, socket: { data() {} } });
}

async function released(udpPort: number, ...tcpPorts: number[]) {
  for (const port of tcpPorts) {
    expect(port).toBeGreaterThan(0);
    bind(port).stop(true);
  }
  expect(udpPort).toBeGreaterThan(0);
  (await Bun.udpSocket({ hostname, port: udpPort })).close();
}

it("rolls back HTTP TCP UDP and gRPC", async () => {
  const owner = bind(0);
  const httpPort = owner.port;
  const { app, ports } = mixed();
  try {
    // The HTTP kernel opens last, after all three managed listeners.
    await expect(app.listen(httpPort)).rejects.toMatchObject({
      code: "EADDRINUSE",
    });
    expect(await app.ready()).toBe(false);
    expect(app.hasPendingWork()).toBe(false);
    await released(ports.udp, ports.tcp, ports.grpc);
  } finally {
    owner.stop(true);
  }
  await app.listen(httpPort);
  expect(await app.ready()).toBe(true);
  await app.stop();
  await released(ports.udp, ports.tcp, ports.grpc, httpPort);
});

it("releases TCP and UDP after a failed gRPC bind and retries the same port", async () => {
  const owner = bind(0);
  const grpcPort = owner.port;
  const { app, ports } = mixed({ grpcPort });
  try {
    await expect(app.listen(0)).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(await app.ready()).toBe(false);
    expect(app.hasPendingWork()).toBe(false);
    expect(ports.grpc).toBe(0);
    await released(ports.udp, ports.tcp);
  } finally {
    owner.stop(true);
  }
  await app.listen(0);
  expect(ports.grpc).toBe(grpcPort);
  await send(channel(grpcPort), 0);
});

it("withdraws all listeners on live gRPC loss and ignores retired callbacks after restart", async () => {
  const { app, ports, received } = mixed();
  class HttpOnly extends Application {}
  expect((await app.inspect()).routes).toEqual(
    (await new HttpOnly().inspect()).routes,
  );
  await app.start();
  expect(ports).toEqual({ tcp: 0, udp: 0, grpc: 0 });
  await app.stop();

  // Capture Bun's real HTTP/2 server, leaving bind and all callbacks intact.
  const listen = vi.spyOn(Object.getPrototypeOf(createServer()), "listen");
  let listener: ReturnType<typeof createServer>;
  try {
    await app.listen(0);
    listener = listen.mock.instances[0] as ReturnType<typeof createServer>;
  } finally {
    listen.mockRestore();
  }
  const httpPort = app.port!;
  expect(await app.ready()).toBe(true);
  listener.close();
  await vi.waitFor(async () => {
    expect(await app.ready()).toBe(false);
    expect(app.hasPendingWork()).toBe(false);
  });
  await released(ports.udp, ports.tcp, ports.grpc, httpPort);

  await app.listen(0);
  listener.emit("error", new Error("late listener failure"));
  expect(await app.ready()).toBe(true);
  const response = await fetch(`http://${hostname}:${app.port}/health/ready`, {
    signal: AbortSignal.timeout(2000),
  });
  expect(response.status).toBe(200);
  await response.text();
  const sender = await openUdp({ port: ports.udp });
  onTestFinished(() => sender.close());
  await sender.send(echo, "udp");
  expect(await received).toBe("udp");
  const client = await connectTcp({ port: ports.tcp });
  onTestFinished(() => client.close());
  expect(await client.call(echo, "tcp")).toBe("tcp");
  await send(channel(ports.grpc), 0);
});

function metric(app: Application, name: string, value: number) {
  expect(app.metrics).toContain(`stele_${name}{transport="grpc"} ${value}\n`);
}

it("drains all four RPC modes", async () => {
  const entered = Promise.withResolvers<OperationContext>();
  const finish = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<OperationContext>();
  const writing = Promise.withResolvers<OperationContext>();
  const exchanging = Promise.withResolvers<OperationContext>();
  let reservations = 0;
  let produced = 0;
  class Allocate extends OperationHandler<Reservation, Receipt> {
    async handle(_: Reservation, ctx: OperationContext) {
      reservations++;
      entered.resolve(ctx);
      await finish.promise;
      return success;
    }
  }
  class Watch extends StreamHandler<StockQuery, StockLevel> {
    async handle(
      call: OperationStream<StockQuery, StockLevel>,
      ctx: OperationContext,
    ) {
      for await (const _ of call.input) {
        writing.resolve(ctx);
        const large = { ...level, sku: "A".repeat(32_768) };
        while (produced < 1000) {
          produced++;
          await call.send(large);
        }
      }
    }
  }
  class Count extends StreamHandler<CountLine, CountSummary> {
    async handle(
      call: OperationStream<CountLine, CountSummary>,
      ctx: OperationContext,
    ) {
      let total = 0n;
      for await (const line of call.input) {
        total += BigInt(line.quantity);
        reading.resolve(ctx);
      }
      await call.send({ total });
    }
  }
  class Check extends StreamHandler<StockQuery, StockLevel> {
    async handle(
      call: OperationStream<StockQuery, StockLevel>,
      ctx: OperationContext,
    ) {
      for await (const _ of call.input) {
        await call.send(level);
        exchanging.resolve(ctx);
      }
    }
  }
  const { app, ports } = mixed({
    routes: [
      reservation(Allocate),
      serverStream(watch, stream(watch, Watch)),
      clientStream(countStock, stream(countStock, Count)),
      bidi(checkStock, stream(checkStock, Check)),
    ],
  });
  onTestFinished(() => finish.resolve());
  await app.listen(0);
  const httpPort = app.port!;
  const client = channel(ports.grpc);
  const goaway = once(client, "goaway");
  const result = send(client, 0);
  const count = rpc(client, { ":path": countStock.path });
  // Both writers stay open, with the handlers waiting for the next message.
  count.stream.write(frame(countStock.input.encode({ sku: "A", quantity: 1 })));
  const query = frame(checkStock.input.encode({ sku: "A" }));
  const duplex = rpc(client, { ":path": checkStock.path });
  const chunks: Buffer[] = [];
  duplex.stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  const first = once(duplex.stream, "data");
  const terminal = once(duplex.stream, "trailers");
  duplex.stream.write(query);
  await first;

  const slow = rpc(client, { ":path": watch.path });
  slow.stream.pause();
  slow.stream.end(query);
  const [unaryCtx, countCtx, watchCtx, checkCtx] = await Promise.all([
    entered.promise,
    reading.promise,
    writing.promise,
    exchanging.promise,
  ]);
  await vi.waitFor(() => metric(app, "transport_queued_messages", 1));
  metric(app, "operation_active", 4);
  expect(produced).toBeLessThan(1000);
  const stopping = app.stop();
  expect(app.stop()).toBe(stopping);
  expect(await app.ready()).toBe(false);
  expect((await goaway)[0]).toBe(0);
  expect(() => rpc(client)).toThrow(/GOAWAY/);
  expect(unaryCtx.draining.aborted).toBe(true);
  expect(unaryCtx.signal.aborted).toBe(false);
  for (const ctx of [countCtx, watchCtx, checkCtx]) {
    expect(ctx.draining.aborted).toBe(true);
    expect(ctx.signal.aborted).toBe(true);
  }
  finish.resolve();
  await stopping;
  expect(await result).toEqual(frame(reserve.output.encode(success)));
  await count.result(14);
  expect((await terminal)[0]["grpc-status"]).toBe("14");
  expect(Buffer.concat(chunks)).toEqual(frame(checkStock.output.encode(level)));
  expect(reservations).toBe(1);
  expect(app.hasPendingWork()).toBe(false);
  metric(app, "transport_slow_closures_total", 1);
  metric(app, "transport_queued_messages", 0);
  metric(app, "transport_queued_bytes", 0);
  metric(app, "transport_active_sessions", 0);
  metric(app, "operation_active", 0);
  await released(ports.udp, ports.tcp, ports.grpc, httpPort);
});

it("retains each noncooperative handler's dependency through cancellation and a stop retry", async () => {
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<OperationContext>();
  const reading = Promise.withResolvers<OperationContext>();
  const leases: Lease[] = [];
  class Lease extends Service {
    stops = 0;
    usedAfterCancellation = false;
    async hold(ctx: OperationContext) {
      leases.push(this);
      // Simulate an external operation that ignores the cancellation signal.
      await release.promise;
      this.usedAfterCancellation = ctx.signal.aborted && this.stops === 0;
    }
    override async stop() {
      this.stops++;
    }
  }
  const lease = new Token<Lease>("lease");
  class Allocate extends OperationHandler<Reservation, Receipt> {
    static readonly inject = [lease] as const;
    constructor(private readonly resource: Lease) {
      super();
    }
    async handle(_: Reservation, ctx: OperationContext) {
      entered.resolve(ctx);
      await this.resource.hold(ctx);
      return success;
    }
  }
  class Check extends StreamHandler<StockQuery, StockLevel> {
    static readonly inject = [lease] as const;
    constructor(private readonly resource: Lease) {
      super();
    }
    async handle(
      call: OperationStream<StockQuery, StockLevel>,
      ctx: OperationContext,
    ) {
      for await (const _ of call.input) {
        reading.resolve(ctx);
        await this.resource.hold(ctx);
      }
    }
  }
  const { app, ports } = mixed({
    providers: [factory(lease, () => new Lease()).request()],
    routes: [
      reservation(Allocate),
      bidi(checkStock, stream(checkStock, Check)),
    ],
  });
  onTestFinished(() => release.resolve());
  await app.listen(0);
  const httpPort = app.port!;
  const client = channel(ports.grpc);
  const result = send(client, 1);
  const duplex = rpc(client, { ":path": checkStock.path });
  duplex.stream.write(frame(checkStock.input.encode({ sku: "A" })));
  const [unaryCtx, duplexCtx] = await Promise.all([
    entered.promise,
    reading.promise,
  ]);
  expect(new Set(leases).size).toBe(2);
  const stopping = app.stop();
  expect(unaryCtx.draining.aborted).toBe(true);
  expect(unaryCtx.signal.aborted).toBe(false);
  expect(duplexCtx.signal.aborted).toBe(true);
  await expect(stopping).rejects.toThrow("still pending");
  expect(unaryCtx.signal.aborted).toBe(true);
  await Promise.all([result, duplex.result(14)]);
  expect(await app.ready()).toBe(false);
  expect(app.hasPendingWork()).toBe(true);
  metric(app, "operation_active", 2);
  expect(leases.map((resource) => resource.stops)).toEqual([0, 0]);
  await expect(app.listen(0)).rejects.toThrow("stop retry");

  const retry = app.stop();
  release.resolve();
  await retry;
  expect(leases.map((resource) => resource.usedAfterCancellation)).toEqual([
    true,
    true,
  ]);
  expect(leases.map((resource) => resource.stops)).toEqual([1, 1]);
  metric(app, "operation_active", 0);
  expect(app.hasPendingWork()).toBe(false);
  await released(ports.udp, ports.tcp, ports.grpc, httpPort);
});
