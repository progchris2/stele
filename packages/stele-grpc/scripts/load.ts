import assert from "node:assert/strict";
import { Code } from "@connectrpc/connect";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  OperationHandler,
  operation,
  type OperationContext,
  type TransportDefinition,
} from "stele-core";
import { grpc, unary } from "stele-grpc";
import { connectGrpc, GrpcError, type GrpcClient } from "stele-grpc/client";
import { reserve, type Receipt, type Reservation } from "../examples/inventory";

const clients = 10;
const rounds = 100;
class App extends Application {}

async function qualify(trial: number) {
  const full = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const draining = Promise.withResolvers<void>();
  const seen = new Set<string>();
  let replays = 0;
  let entered = 0;
  let port = 0;

  class Reserve extends OperationHandler<Reservation, Receipt> {
    async handle(
      { sku }: Reservation,
      ctx: OperationContext,
    ): Promise<Receipt> {
      if (seen.has(sku)) replays++;
      seen.add(sku);
      if (sku.startsWith("HOLD-")) {
        if (++entered === clients) full.resolve();
        if (sku === "HOLD-0") {
          ctx.draining.addEventListener("abort", () => draining.resolve(), {
            once: true,
          });
          await draining.promise;
          ctx.signal.throwIfAborted();
        } else await release.promise;
      }
      return { confirmed: true, reservationId: sku };
    }
  }

  const binding = operation({
    name: "reserve",
    handler: Reserve,
    parse: reserve.input.parse,
    access: "public",
  });
  const listener = grpc({
    name: "load",
    port: 0,
    onBound: (bound) => (port = bound),
    maxInFlight: clients,
    authenticate: "public",
    routes: [unary(reserve, binding)],
  });

  // Sampling between calls would miss short-lived frames. Observe each write
  // to the public session gauges and forward it to Core unchanged.
  let peakQueuedMessages = 0;
  let peakQueuedBytes = 0;
  const measured: TransportDefinition = {
    ...listener,
    create(host) {
      assert.ok(host.sessionMetrics);
      const sessionMetrics = new Proxy(host.sessionMetrics, {
        set(target, key, value) {
          if (key === "queuedMessages")
            peakQueuedMessages = Math.max(peakQueuedMessages, value);
          if (key === "queuedBytes")
            peakQueuedBytes = Math.max(peakQueuedBytes, value);
          return Reflect.set(target, key, value);
        },
      });
      return listener.create({ ...host, sessionMetrics });
    },
  };
  const app = new App({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    httpListen: false,
    transports: [measured],
  });
  function metric(name: string) {
    const row = app.metrics.match(
      new RegExp(`^stele_${name}{transport="load"} (\\d+)$`, "m"),
    );
    assert.ok(row, "Missing metric " + name);
    return Number(row[1]);
  }

  const channels: GrpcClient[] = [];
  const times: number[] = [];
  let pressureSuccesses = 0;
  let stopMs = 0;
  async function call(client: GrpcClient, sku: string) {
    const result = await client.unary(reserve, { sku, quantity: 1 });
    assert.equal(result.confirmed, true);
    assert.equal(result.reservationId, sku);
  }

  try {
    await app.listen();
    for (let i = 0; i < clients; i++)
      channels.push(await connectGrpc({ port }));
    for (let round = 0; round < rounds; round++) {
      await Promise.all(
        channels.map(async (client, i) => {
          const start = performance.now();
          await call(client, `UNIT-${round}-${i}`);
          times.push(performance.now() - start);
        }),
      );
    }
    assert.equal(metric("transport_active_sessions"), clients);

    // Fill every slot. Only the slow call stays blocked after the refusal.
    const held = channels.map((client, i) => call(client, "HOLD-" + i));
    const completed = Promise.all(held);
    await Promise.race([full.promise, completed]);
    assert.equal(metric("operation_active"), clients);
    await assert.rejects(
      call(channels[1]!, "EXCESS"),
      (error) =>
        error instanceof GrpcError && error.status === Code.ResourceExhausted,
    );
    assert.equal(seen.has("EXCESS"), false);
    release.resolve();
    await Promise.all(held.slice(1));
    assert.equal(metric("operation_active"), 1);
    await call(channels[1]!, "HEALTHY");
    assert.equal(metric("operation_active"), 1);

    // The slow handler can only finish once it sees the shutdown signal.
    const start = performance.now();
    await Promise.all([app.stop(), completed]);
    stopMs = performance.now() - start;
    pressureSuccesses = held.length + 1;
  } finally {
    release.resolve();
    draining.resolve();
    await Promise.all(channels.map((client) => client.close())).finally(() =>
      app.stop(),
    );
  }
  times.sort((a, b) => a - b);
  const report = {
    trial,
    clients,
    calls: clients * rounds,
    successes: times.length,
    pressureSuccesses,
    rejected: metric("transport_rejected_total"),
    replays,
    errors: metric("transport_errors_total"),
    p95Ms: times[Math.ceil(times.length * 0.95) - 1],
    rssBytes: process.memoryUsage().rss,
    peakQueuedMessages,
    peakQueuedBytes,
    stopMs,
    activeSessions: metric("transport_active_sessions"),
    activeOperations: metric("operation_active"),
    queuedMessages: metric("transport_queued_messages"),
    queuedBytes: metric("transport_queued_bytes"),
  };
  console.log(JSON.stringify(report));
  assert.equal(report.successes, report.calls);
  assert.equal(seen.size, report.calls + pressureSuccesses);
  assert.equal(replays, 0);
  assert.equal(report.rejected, 1);
  assert.equal(report.errors, 0);
  assert.ok(peakQueuedMessages > 0 && peakQueuedMessages <= clients);
  assert.ok(peakQueuedBytes > 0 && peakQueuedBytes <= clients * (65_536 + 5));
  assert.equal(report.activeSessions + report.activeOperations, 0);
  assert.equal(report.queuedMessages + report.queuedBytes, 0);
  assert.equal(app.hasPendingWork(), false);
}

for (let trial = 1; trial <= 3; trial++) await qualify(trial);
