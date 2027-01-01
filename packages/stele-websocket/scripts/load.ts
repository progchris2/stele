import assert from "node:assert/strict";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  OperationPolicy,
  UpgradeHandshake,
  type OperationContext,
} from "stele-core";
import {
  websocket,
  type GroupDecision,
  type LocalGroups,
} from "stele-websocket";
import { connect, type SocketClient } from "stele-websocket/client";

const fastCount = 9;
const calls = 100;
const group = "pressure";
const payload = "x".repeat(60_000);

function text(value: unknown) {
  if (typeof value !== "string") throw new TypeError("Expected a string");
  return value;
}

const echo = { name: "echo", parseInput: text, parseOutput: text };

export async function bounded<T>(label: string, work: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + " timed out")), 15_000);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

class Authenticate extends UpgradeHandshake {
  async accept() {
    return {
      principal: { subject: "reader", tenant: "local" },
      expiresAtMs: Date.now() + 60_000,
    };
  }
}

class Read extends OperationPolicy<GroupDecision> {
  async allows(input: GroupDecision, ctx: OperationContext) {
    return input.group === group && ctx.principal?.tenant === "local";
  }
}

// Browser qualification also uses this isolated loopback fixture. The
// reservation example keeps its own authentication and stock untouched.
export async function fixture(origin?: string) {
  let groups!: LocalGroups<string>;
  const handled: string[] = [];
  const stopping = Promise.withResolvers<void>();
  let waiting = 0;
  let cancelled = 0;
  class Echo extends OperationHandler<string, string> {
    async handle(input: string, ctx: OperationContext) {
      if (input === "hold") {
        if (++waiting === fastCount) stopping.resolve();
        await new Promise<void>((resolve) =>
          ctx.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        cancelled++;
      } else {
        handled.push(input);
        assert.equal(ctx.commandId, "cmd-" + input);
      }
      return input;
    }
  }
  class App extends Application {}
  const app = new App({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    security: { allowedOrigins: origin ? [origin] : [] },
    logger: new InMemoryLoggerAdapter("error"),
    transports: [
      websocket<string>({
        name: "load",
        path: "/ws",
        upgrade: {
          handshake: Authenticate,
          origins: origin ? [origin] : [],
          allowMissingOrigin: !origin,
        },
        maxQueuedMessages: 2,
        groups: {
          access: Read,
          onOpen(active) {
            groups = active;
          },
        },
        operations: [
          operation({
            name: echo.name,
            parse: text,
            access: "public",
            handler: Echo,
          }),
        ],
      }),
    ],
  });
  await app.listen(0);
  function metric(name: string) {
    const prefix = "stele_transport_" + name + '{transport="load"} ';
    const line = app.metrics
      .split("\n")
      .find((item) => item.startsWith(prefix));
    assert.ok(line, "Missing " + name);
    return Number(line.slice(prefix.length));
  }
  function idle(active: number) {
    assert.equal(metric("active_sessions"), active);
    assert.equal(metric("queued_messages"), 0);
    assert.equal(metric("queued_bytes"), 0);
  }
  return {
    app,
    handled,
    idle,
    metric,
    url: new URL("ws://127.0.0.1:" + app.port + "/ws"),
    stopping: stopping.promise,
    cancelled: () => cancelled,
    publish: (message: string) => groups.publish("local", group, message),
    async pressure(count: number, monitor: (event: string) => Promise<void>) {
      idle(count);
      let maxQueuedMessages = 0;
      let maxQueuedBytes = 0;
      let frames = 0;
      while (metric("active_sessions") === count && frames < 512) {
        const event = ++frames + payload;
        await groups.publish("local", group, event);
        await monitor(event);
        maxQueuedMessages = Math.max(
          maxQueuedMessages,
          metric("queued_messages"),
        );
        maxQueuedBytes = Math.max(maxQueuedBytes, metric("queued_bytes"));
      }
      assert.equal(maxQueuedMessages, 2);
      assert.ok(maxQueuedBytes > 120_000 && maxQueuedBytes <= 262_144);
      assert.equal(metric("slow_closures_total"), 1);
      idle(count - 1);
      return { frames, maxQueuedMessages, maxQueuedBytes };
    },
  };
}

async function load() {
  const rssStartBytes = process.memoryUsage().rss;
  const server = await fixture();
  const clients: SocketClient[] = [];
  const sockets: WebSocket[] = [];
  const rejoined = Promise.withResolvers<void>();
  const received: string[] = [];
  const wire: string[] = [];
  const correlations = new Set<string>();
  const times: number[] = [];
  const events: string[] = [];
  let attempts = 0;
  let duplicateIds = 0;
  let next = Promise.withResolvers<void>();
  let slow!: WebSocket & Pick<Bun.WebSocket, "pause" | "terminate">;
  try {
    clients.push(
      await connect(server.url, {
        createSocket(url) {
          slow = new WebSocket(url) as typeof slow;
          return slow;
        },
      }),
    );
    await clients[0]!.subscribe(group, text, () => {});
    assert.equal(slow.pause(), true);
    for (let peer = 0; peer < fastCount; peer++) {
      const client = await connect(server.url, {
        ...(peer === 0 && { reconnect: { maxAttempts: 1, delayMs: 1 } }),
        createSocket(url) {
          const reconnecting = !!sockets[peer];
          const ws = new WebSocket(url);
          sockets[peer] = ws;
          attempts++;
          // The client deliberately ignores unknown or late IDs. Count frames
          // below that boundary, too, so a duplicate on drain cannot hide.
          ws.addEventListener("message", ({ data }) => {
            const result = JSON.parse(String(data));
            if (result.type !== "result") return;
            if (result.ok && result.value === null) {
              if (reconnecting) rejoined.resolve();
              return;
            }
            const pair = peer + ":" + result.id;
            if (correlations.has(pair)) duplicateIds++;
            correlations.add(pair);
            wire.push(result.value);
          });
          return ws;
        },
      });
      clients.push(client);
    }
    const fast = clients.slice(1);
    await fast[0]!.subscribe(group, text, (event) => {
      events.push(event);
      next.resolve();
    });
    async function round(from: number, until: number) {
      await Promise.all(
        fast.map(async (client, peer) => {
          for (let i = from; i < until; i++) {
            const id = peer + "-" + i;
            const start = performance.now();
            const result = await client.call(echo, id, {
              commandId: "cmd-" + id,
            });
            times.push(performance.now() - start);
            assert.equal(result, id);
            received.push(result);
          }
        }),
      );
    }
    const [queues] = await bounded(
      "Reader pressure",
      Promise.all([
        server.pressure(10, async (event) => {
          await next.promise;
          assert.deepEqual(events.splice(0), [event]);
          next = Promise.withResolvers<void>();
        }),
        round(0, calls / 2),
      ]),
    );
    slow.terminate();
    sockets[0]!.close();
    await bounded("Group rejoin", rejoined.promise);
    assert.equal(attempts, fastCount + 1);
    server.idle(fastCount);
    assert.equal(await server.publish("resumed"), 1);
    await bounded("First event after rejoin", next.promise);
    assert.deepEqual(events.splice(0), ["resumed"]);
    await round(calls / 2, calls);

    // Keep distinct control requests in flight until every handler has
    // started. These cancellations are separate from the measured calls.
    const drained = Promise.allSettled(
      fast.map((client) => client.call(echo, "hold")),
    );
    await bounded("Shutdown barrier", server.stopping);
    const stopped = server.app.stop();
    const late = assert.rejects(
      fast[0]!.call(echo, "late", { commandId: "cmd-late" }),
      {
        code: /^(disconnected|indeterminate)$/,
      },
    );
    await Promise.all([stopped, late]);
    for (const result of await drained) {
      assert.equal(result.status, "rejected");
      assert.equal(result.reason.code, "disconnected");
    }
    assert.equal(server.cancelled(), fastCount);
    server.idle(0);
    assert.equal(server.app.hasPendingWork(), false);
    for (const ws of sockets) assert.equal(ws.readyState, WebSocket.CLOSED);
    const expected = fastCount * calls;
    const errors = server.metric("errors_total");
    const losses = expected - new Set(received).size;
    times.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        connections: fastCount + 1,
        reconnections: attempts - fastCount,
        results: received.length,
        errors,
        losses,
        duplicateIds,
        p95Ms: times[Math.ceil(times.length * 0.95) - 1],
        rssStartBytes,
        rssEndBytes: process.memoryUsage().rss,
        ...queues,
        slowClosures: server.metric("slow_closures_total"),
        shutdownCancellations: server.cancelled(),
        sessions: server.metric("active_sessions"),
        queuedMessages: server.metric("queued_messages"),
        queuedBytes: server.metric("queued_bytes"),
      }),
    );
    assert.equal(received.length, 900);
    assert.equal(errors + losses + duplicateIds, 0);
    assert.equal(server.metric("rejected_total"), 0);
    assert.deepEqual(wire.sort(), received.sort());
    assert.deepEqual(server.handled.sort(), received);
    assert.equal(correlations.size, expected);
    assert.deepEqual(events, []);
  } finally {
    slow?.terminate();
    await Promise.all(clients.map((client) => client.close()));
    await server.app.stop();
  }
}

if (import.meta.main) await load();
