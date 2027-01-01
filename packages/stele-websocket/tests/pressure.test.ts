import { expect, it, onTestFinished } from "vitest";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  OperationPolicy,
  UpgradeHandshake,
  type OperationContext,
  type Peer,
} from "stele-core";
import {
  websocket,
  type GroupDecision,
  type LocalGroups,
} from "stele-websocket";
import { SendQueue } from "../src/send-queue";

function controlled(
  statuses: number[],
  maxQueuedMessages = 2,
  maxQueuedBytes = 8,
) {
  const sent: string[] = [];
  const closed: number[] = [];
  const peer: Peer = {
    send(frame) {
      sent.push(frame);
      return statuses.shift() ?? 1;
    },
    close(code) {
      closed.push(code);
    },
    terminate() {},
  };
  const queue = new SendQueue(peer, { maxQueuedMessages, maxQueuedBytes });
  return { sent, closed, queue };
}

it("does not resend a buffered frame", () => {
  const { sent, queue } = controlled([-1, 8]);
  queue.write("A");
  queue.write("B");
  expect(sent).toEqual(["A"]);
  queue.drain();
  queue.drain();
  expect(sent).toEqual(["A", "B"]);
});

it("respects renewed pressure while draining and discards a dropped frame", () => {
  const { sent, queue, closed } = controlled([-1, -1, 0]);
  for (const frame of ["A", "B", "C"]) queue.write(frame);
  queue.drain();
  expect(sent).toEqual(["A", "B"]);
  queue.drain();
  queue.write("D");
  queue.drain();
  expect(sent).toEqual(["A", "B", "C"]);
  expect(closed).toEqual([1011]);
});

it.each([
  [1, 8, "a"],
  [3, 2, "é"],
] as const)(
  "closes at a queue limit of %i messages or %i bytes",
  (messages, bytes, payload) => {
    const { sent, queue, closed } = controlled([-1], messages, bytes);
    queue.write("A");
    queue.write(payload);
    expect(closed).toEqual([]);
    queue.write("b");
    queue.drain();
    expect(sent).toEqual(["A"]);
    expect(closed).toEqual([1013]);
  },
);

class Authenticate extends UpgradeHandshake {
  async accept() {
    return {
      principal: { tenant: "north", subject: "alice" },
      expiresAtMs: Date.now() + 60_000,
    };
  }
}
const options = {
  name: "socket",
  path: "/ws",
  upgrade: { handshake: Authenticate, origins: [], allowMissingOrigin: true },
  operations: [],
};

it("accepts only positive integer group and queue limits", () => {
  for (const key of [
    "maxGroupsPerSession",
    "maxQueuedMessages",
    "maxQueuedBytes",
  ])
    for (const value of [0, -1, 1.1, Infinity, NaN])
      expect(() => websocket({ ...options, [key]: value })).toThrow(RangeError);
});

async function connected(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`) as WebSocket &
    Pick<Bun.WebSocket, "pause" | "terminate">;
  onTestFinished(() => socket.terminate());
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("Cannot connect"));
  });
  return socket;
}

function read(socket: WebSocket) {
  return new Promise<unknown>((resolve, reject) => {
    socket.onmessage = ({ data }) => resolve(JSON.parse(String(data)));
    socket.onclose = () => reject(new Error("Unexpected close"));
  });
}

it("isolates a paused loopback reader and releases transport gauges on withdrawal", async () => {
  let groups!: LocalGroups<string>;
  let allowed = true;
  class Access extends OperationPolicy<GroupDecision> {
    async allows({ group, action }: GroupDecision, ctx: OperationContext) {
      return (
        allowed &&
        ctx.principal?.tenant === "north" &&
        ctx.principal.subject === "alice" &&
        group === "private-stock" &&
        (action === "join" || action === "receive")
      );
    }
  }
  const definition = websocket<string>({
    ...options,
    groups: {
      access: Access,
      onOpen(active) {
        groups = active;
      },
    },
    maxQueuedMessages: 2,
    maxSessions: 2,
  });
  class App extends Application {}
  const app = new App({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    transports: [definition],
  });
  await app.listen(0);
  onTestFinished(() => app.stop());
  const slow = await connected(app.port!);
  const fast = await connected(app.port!);
  const metric = (name: string) =>
    Number(
      app.metrics
        .split("\n")
        .find((line) =>
          line.startsWith(`stele_transport_${name}{transport="socket"} `),
        )
        ?.split(" ")[1],
    );
  expect(metric("active_sessions")).toBe(2);
  for (const socket of [slow, fast]) {
    socket.send(
      JSON.stringify({
        v: 1,
        type: "join",
        id: "join-id",
        group: "private-stock",
      }),
    );
    expect(await read(socket)).toEqual({
      v: 1,
      type: "result",
      id: "join-id",
      ok: true,
      value: null,
    });
  }
  expect(slow.pause()).toBe(true);
  const payload = "x".repeat(60_000);
  let queued = false;
  for (let i = 0; i < 512 && metric("active_sessions") === 2; i++) {
    const next = read(fast);
    const data = i + payload;
    await groups.publish("north", "private-stock", data);
    expect(await next).toEqual({
      v: 1,
      type: "event",
      group: "private-stock",
      data,
    });
    if (metric("queued_messages") > 0) {
      queued = true;
      expect(metric("queued_bytes")).toBeGreaterThan(60_000);
      expect(metric("queued_messages")).toBeLessThanOrEqual(2);
    }
  }
  expect(queued).toBe(true);
  expect(metric("active_sessions")).toBe(1);
  expect(metric("slow_closures_total")).toBe(1);
  expect(metric("queued_messages")).toBe(0);
  expect(metric("queued_bytes")).toBe(0);
  allowed = false;
  expect(await groups.publish("north", "private-stock", "blocked")).toBe(0);
  expect(metric("rejected_total")).toBeGreaterThan(0);
  expect(app.metrics).not.toMatch(/private-stock|join-id|alice|north|blocked/);
  fast.send("{");
  await new Promise<void>((resolve) => {
    fast.onclose = () => resolve();
  });
  expect(metric("errors_total")).toBeGreaterThan(0);
  slow.terminate();
  await app.stop();
  expect(metric("active_sessions")).toBe(0);
  expect(metric("queued_bytes")).toBe(0);
}, 15_000);

it("publishes only from an authorized operation in the current run", async () => {
  const runs: { groups: LocalGroups<string>; signal: AbortSignal }[] = [];
  let mayPublish = false;
  class WriteStock extends OperationPolicy<string> {
    async allows(_input: string, ctx: OperationContext) {
      return mayPublish && ctx.principal?.subject === "alice";
    }
  }
  class ReadStock extends OperationPolicy<GroupDecision> {
    async allows(input: GroupDecision) {
      return input.group === "stock";
    }
  }
  class ChangeStock extends OperationHandler<string, number> {
    async handle(input: string, ctx: OperationContext) {
      return runs.at(-1)!.groups.publish(ctx.principal!.tenant, "stock", input);
    }
  }
  const definition = websocket<string>({
    ...options,
    groups: {
      access: ReadStock,
      onOpen(groups, signal) {
        runs.push({ groups, signal });
      },
    },
    operations: [
      operation({
        name: "change",
        access: WriteStock,
        handler: ChangeStock,
        parse: String,
      }),
    ],
  });
  class App extends Application {}
  const app = new App({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    transports: [definition],
  });
  onTestFinished(() => app.stop());
  await app.start();
  await app.stop();
  expect(runs[0]?.signal.aborted).toBe(true);
  await app.listen(0);
  const publisher = await connected(app.port!);
  const listener = await connected(app.port!);
  listener.send(
    JSON.stringify({ v: 1, type: "join", id: "j", group: "stock" }),
  );
  expect(await read(listener)).toMatchObject({ ok: true, id: "j" });
  const event = read(listener);
  expect(await runs[0]!.groups.publish("north", "stock", "stale")).toBe(0);
  const change = (id: string) =>
    JSON.stringify({ v: 1, type: "call", id, operation: "change", input: id });
  publisher.send(change("denied"));
  expect(await read(publisher)).toMatchObject({
    id: "denied",
    ok: false,
    code: "denied",
  });
  mayPublish = true;
  publisher.send(change("allowed"));
  expect(await read(publisher)).toMatchObject({
    id: "allowed",
    ok: true,
    value: 1,
  });
  expect(await event).toEqual({
    v: 1,
    type: "event",
    group: "stock",
    data: "allowed",
  });
  await app.stop();
  expect(runs[1]?.signal.aborted).toBe(true);
  expect(app.metrics).toContain(
    'stele_transport_active_sessions{transport="socket"} 0',
  );
});
