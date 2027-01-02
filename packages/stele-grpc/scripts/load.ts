import assert from "node:assert/strict";
import { connect, constants } from "node:http2";
import { Code } from "@connectrpc/connect";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  OperationHandler,
  StreamHandler,
  operation,
  streamOperation,
  type OperationContext,
  type OperationStream,
  type TransportDefinition,
} from "stele-core";
import { bidi, clientStream, grpc, serverStream, unary } from "stele-grpc";
import { connectGrpc, GrpcError, type GrpcClient } from "stele-grpc/client";
import { reserve, type Receipt, type Reservation } from "../examples/inventory";
import type { StockLevel, StockQuery } from "../examples/watch-stock";
import { largeSku, largeStock } from "./large-stock";
import {
  countStock,
  type CountLine,
  type CountSummary,
} from "stele-grpc/examples/count-stock";
import { checkStock } from "stele-grpc/examples/check-stock";

const clients = 10;
const rounds = 100;
const streamLength = 128;
class App extends Application {}

async function until(ready: () => boolean, condition: string) {
  const limit = performance.now() + 3000;
  while (!ready()) {
    assert.ok(performance.now() < limit, condition);
    await Bun.sleep(10);
  }
}

async function qualify(trial: number) {
  const full = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const draining = Promise.withResolvers<void>();
  const seen = new Set<string>();
  let replays = 0;
  let entered = 0;
  let port = 0;
  let activeSubscriptions = 0;
  const subscriptions = new Set<string>();
  let peakSubscriptions = 0;
  let stalledAfterMessages = 0;
  let healthyCancelled = false;
  let slowCancelled = false;
  let countLines = 0;
  let duplexReplies = 0;
  let inboundCalls = 0;
  let duplexCalls = 0;

  class Count extends StreamHandler<CountLine, CountSummary> {
    async handle(call: OperationStream<CountLine, CountSummary>) {
      if (++inboundCalls > 1) replays++;
      let total = 0n;
      for await (const line of call.input) {
        assert.equal(line.quantity, ++countLines);
        total += BigInt(line.quantity);
      }
      await call.send({ total });
    }
  }

  class Check extends StreamHandler<StockQuery, StockLevel> {
    async handle(call: OperationStream<StockQuery, StockLevel>) {
      if (++duplexCalls > 1) replays++;
      let revision = 0n;
      for await (const { sku } of call.input)
        await call.send({ sku, available: 1, revision: revision++ });
    }
  }

  class Watch extends StreamHandler<StockQuery, StockLevel> {
    async handle(
      call: OperationStream<StockQuery, StockLevel>,
      ctx: OperationContext,
    ) {
      for await (const { sku } of call.input) {
        if (subscriptions.has(sku)) replays++;
        subscriptions.add(sku);
        peakSubscriptions = Math.max(peakSubscriptions, ++activeSubscriptions);
        const slow = sku === "SLOW";
        try {
          for (let i = 0; i < 512; i++) {
            if (slow) stalledAfterMessages++;
            await call.send({
              sku: largeSku,
              available: 1,
              revision: BigInt(i),
            });
            if (!slow) {
              const signal = AbortSignal.any([ctx.signal, ctx.draining]);
              if (!signal.aborted)
                await new Promise<void>((done) =>
                  signal.addEventListener("abort", () => done(), {
                    once: true,
                  }),
                );
              return;
            }
          }
          throw new Error("Unbounded production for a paused reader");
        } finally {
          activeSubscriptions--;
          if (slow) slowCancelled = ctx.signal.aborted;
          else healthyCancelled = ctx.signal.aborted;
        }
      }
    }
  }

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
    routes: [
      unary(reserve, binding),
      clientStream(
        countStock,
        streamOperation({
          name: "count",
          handler: Count,
          parse: countStock.input.parse,
          access: "public",
        }),
      ),
      bidi(
        checkStock,
        streamOperation({
          name: "check",
          handler: Check,
          parse: checkStock.input.parse,
          access: "public",
        }),
      ),
      serverStream(
        largeStock,
        streamOperation({
          name: "watch",
          handler: Watch,
          parse: largeStock.input.parse,
          access: "public",
        }),
      ),
    ],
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
  async function count(client: GrpcClient) {
    async function* lines() {
      for (let quantity = 1; quantity <= streamLength; quantity++)
        yield { sku: "A", quantity };
    }
    const result = await client.clientStream(countStock, lines(), {
      timeoutMs: 5000,
    });
    assert.equal(result.total, BigInt((streamLength * (streamLength + 1)) / 2));
  }
  async function exchange(client: GrpcClient) {
    const rpc = client.bidi(checkStock, { timeoutMs: 5000 });
    async function write() {
      for (let i = 0; i < streamLength; i++) await rpc.send({ sku: "S-" + i });
      await rpc.end();
    }
    async function read() {
      for await (const item of rpc.responses) {
        assert.deepEqual(item, {
          sku: "S-" + duplexReplies,
          available: 1,
          revision: BigInt(duplexReplies),
        });
        duplexReplies++;
      }
    }
    try {
      await Promise.all([write(), read()]);
    } finally {
      rpc.cancel();
    }
  }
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

    // Deliberately leave a real HTTP/2 stream unread. Production must stop
    // before exhausting the fixture, without holding up any of the four RPC modes.
    const paused = connect("http://127.0.0.1:" + port);
    try {
      const request = paused.request({
        ":method": "POST",
        ":path": largeStock.path,
        "content-type": "application/grpc",
        te: "trailers",
      });
      request.pause();
      const payload = largeStock.input.encode({ sku: "SLOW" });
      const header = Buffer.alloc(5);
      header.writeUInt32BE(payload.byteLength, 1);
      request.end(Buffer.concat([header, payload]));
      let previous = 0;
      let changed = performance.now();
      await until(() => {
        if (previous !== stalledAfterMessages) {
          previous = stalledAfterMessages;
          changed = performance.now();
        }
        return (
          previous > 0 &&
          performance.now() - changed >= 50 &&
          metric("transport_queued_bytes") > 0
        );
      }, "No backpressure on paused reader");
      assert.ok(previous < 512);
      assert.ok(metric("transport_queued_messages") <= 32);
      assert.ok(metric("transport_queued_bytes") <= 256 * 1024);
      // Multiplex all three healthy calls on one channel while the other
      // peer remains paused. Each response must match its own input stream.
      const healthy = channels[0]!;
      await Promise.all([
        call(healthy, "BESIDE-STREAM"),
        count(healthy),
        exchange(healthy),
      ]);
      assert.equal(countLines, streamLength);
      assert.equal(duplexReplies, streamLength);
      let received = 0;
      for await (const event of channels[0]!.serverStream(
        largeStock,
        { sku: "HEALTHY" },
        { timeoutMs: 2000 },
      )) {
        assert.deepEqual(event, { sku: largeSku, available: 1, revision: 0n });
        received++;
        break;
      }
      assert.equal(received, 1);
      await until(() => healthyCancelled, "Missing early-exit cancellation");
      assert.equal(activeSubscriptions, 1);
      assert.equal(stalledAfterMessages, previous);
      request.close(constants.NGHTTP2_CANCEL);
      await until(
        () =>
          slowCancelled &&
          metric("operation_active") === 0 &&
          metric("transport_queued_bytes") === 0,
        "Paused reader did not release its subscription",
      );
    } finally {
      paused.destroy();
    }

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
    pressureSuccesses = held.length + 2;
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
    stalledAfterMessages,
    countLines,
    duplexReplies,
    subscriptions: subscriptions.size,
    peakSubscriptions,
    activeSubscriptions,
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
  assert.equal(peakSubscriptions, 2);
  assert.equal(subscriptions.size, 2);
  assert.equal(activeSubscriptions, 0);
  assert.equal(app.hasPendingWork(), false);
}

for (let trial = 1; trial <= 3; trial++) await qualify(trial);
