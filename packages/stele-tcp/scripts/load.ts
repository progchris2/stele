import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
} from "stele-core";
import { tcp } from "stele-tcp";
import { connectTcp, type TcpClient } from "stele-tcp/client";
import { createProtocol } from "../src/protocol";

const clients = 9;
const rounds = 100;
const burst = 16;
const fastCalls = clients * rounds;
const largeReply = "x".repeat(60_000);
const seen = new Set<string>();
let replays = 0;
let slowCalls = 0;
let port = 0;

function text(raw: unknown) {
  if (typeof raw !== "string") throw new TypeError("Expected text");
  return raw;
}
const echo = { name: "echo", parseInput: text, parseOutput: text };

class Echo extends OperationHandler<string, string> {
  async handle(id: string) {
    if (seen.has(id)) replays++;
    seen.add(id);
    if (!id.startsWith("slow-")) return id;
    slowCalls++;
    return largeReply;
  }
}

class App extends Application {}
const app = new App({
  config: new ConfigService({ METRICS_PORT: "0" }),
  logger: new InMemoryLoggerAdapter("error"),
  httpListen: false,
  transports: [
    tcp({
      name: "load",
      port: 0,
      onBound: (bound) => (port = bound),
      authenticate: "public",
      operations: [
        operation({
          name: echo.name,
          parse: text,
          handler: Echo,
          access: "public",
        }),
      ],
      maxConnections: clients + 1,
      maxInFlight: 32,
      maxQueuedFrames: 2,
      maxQueuedBytes: 4_096,
    }),
  ],
});

function metric(name: string) {
  const match = app.metrics.match(
    new RegExp(`^stele_${name}{transport="load"} (\\d+)$`, "m"),
  );
  assert.ok(match, "Missing metric " + name);
  return Number(match[1]);
}

const protocol = createProtocol();
async function blockedReader() {
  const ready = Promise.withResolvers<void>();
  const decoder = protocol.response.decoder();
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      data(peer, bytes) {
        decoder.push(bytes, (frame) => {
          assert.equal(frame.type, "ready");
          peer.pause();
          ready.resolve();
        });
      },
      error(peer) {
        peer.terminate();
      },
      close() {
        ready.reject(new Error("Reader closed before ready"));
      },
    },
  });
  const timer = setTimeout(
    () => ready.reject(new Error("Reader handshake timed out")),
    5_000,
  );
  try {
    const hello = protocol.request.encode({ v: 1, type: "hello" });
    assert.equal(socket.write(hello), hello.byteLength);
    await ready.promise;
    return socket;
  } catch (error) {
    socket.terminate();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

let sent = 0;
async function pressure(peer: Bun.Socket) {
  if (metric("transport_slow_closures_total")) return;
  // A single burst plus the nine fast calls always fits the 32 dispatch slots.
  const bytes = Buffer.concat(
    Array.from({ length: burst }, () => {
      const id = "slow-" + ++sent;
      return protocol.request.encode({
        v: 1,
        type: "call",
        id,
        operation: echo.name,
        input: id,
      });
    }),
  );
  assert.equal(peer.write(bytes), bytes.byteLength);
  const deadline = AbortSignal.timeout(5_000);
  // Wait for this burst to drain or for the peer to hit its own writer limit.
  while (
    !metric("transport_slow_closures_total") &&
    (slowCalls < sent || metric("operation_active"))
  ) {
    deadline.throwIfAborted();
    await setImmediate();
  }
}

const fast: TcpClient[] = [];
const replies = new Set<string>();
const times: number[] = [];
let slow: Bun.Socket | undefined;
try {
  await app.listen();
  for (let i = 0; i < clients; i++)
    fast.push(await connectTcp({ port, maxPending: 1 }));
  slow = await blockedReader();
  assert.equal(metric("transport_active_sessions"), clients + 1);
  for (let round = 0; round < rounds; round++) {
    await Promise.all([
      pressure(slow),
      ...fast.map(async (client, index) => {
        const id = `fast-${index}-${round}`;
        const start = performance.now();
        const reply = await client.call(echo, id);
        times.push(performance.now() - start);
        assert.equal(reply, id);
        replies.add(reply);
      }),
    ]);
  }
  assert.equal(metric("transport_active_sessions"), clients);
} finally {
  slow?.terminate();
  await Promise.all(fast.map((client) => client.close())).finally(() =>
    app.stop(),
  );
}

times.sort((a, b) => a - b);
const report = {
  clients,
  fastCalls,
  distinctReplies: replies.size,
  lost: fastCalls - replies.size,
  slowCalls,
  replays,
  p95Ms: times[Math.ceil(times.length * 0.95) - 1],
  rssBytes: process.memoryUsage().rss,
  rejected: metric("transport_rejected_total"),
  slowClosures: metric("transport_slow_closures_total"),
  errors: metric("transport_errors_total"),
  activeSessions: metric("transport_active_sessions"),
  activeOperations: metric("operation_active"),
  queuedMessages: metric("transport_queued_messages"),
  queuedBytes: metric("transport_queued_bytes"),
};
console.log(JSON.stringify(report));
assert.equal(report.distinctReplies, fastCalls);
assert.equal(seen.size, fastCalls + slowCalls);
assert.equal(replays, 0);
assert.equal(report.slowClosures, 1);
assert.equal(report.rejected, 0);
assert.equal(report.errors, 0);
assert.equal(report.activeSessions + report.activeOperations, 0);
assert.equal(report.queuedMessages + report.queuedBytes, 0);
assert.equal(app.hasPendingWork(), false);
