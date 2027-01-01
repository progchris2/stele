import { createConnection } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  Application,
  ConfigService,
  factory,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  OperationPolicy,
  Service,
  Token,
  UpgradeHandshake,
  type OperationContext,
  type Peer,
  type TransportDefinition,
  type TransportHost,
} from "stele-core";
import { decodeCall, websocket, type SocketOptions } from "stele-websocket";

const principal = { tenant: "north", subject: "alice" };
class Authenticate extends UpgradeHandshake {
  async accept() {
    return { principal, expiresAtMs: Date.now() + 60_000 };
  }
}

const options = {
  name: "socket",
  path: "/ws",
  upgrade: { handshake: Authenticate, origins: [], allowMissingOrigin: true },
  operations: [],
};

const sample = { v: 1, type: "call", id: "a", operation: "act", input: "ok" };
const call = (id: string, input = "ok") =>
  JSON.stringify({ ...sample, id, input });

it("validates the entire call envelope and counts UTF-8 bytes", () => {
  const valid = { ...sample, id: "é".repeat(64), commandId: "c", input: null };
  expect(decodeCall(JSON.stringify(valid))).toEqual(valid);
  for (const change of [
    { v: "1" },
    { v: 2 },
    { type: "result" },
    { id: 1 },
    { id: " " },
    { operation: "" },
    { commandId: null },
    { commandId: "" },
    { id: "\ud800" },
    { input: undefined },
    { principal },
    { __extra: true },
    ...["commandId", "operation", "id"].map((key) => ({
      [key]: "é".repeat(64) + "x",
    })),
  ]) {
    expect(() =>
      decodeCall(JSON.stringify({ ...sample, ...change })),
    ).toThrow();
  }
  for (const text of ["{", "null", "[]", "true", '"hello"'])
    expect(() => decodeCall(text)).toThrow();
});

it("rejects invalid limits and unreachable operation names at declaration", () => {
  for (const key of [
    "maxSessions",
    "maxCallsPerSession",
    "maxInFlight",
    "maxResponseBytes",
  ])
    for (const limit of [0, -1, 0.5, Infinity, NaN])
      expect(() => websocket({ ...options, [key]: limit })).toThrow(RangeError);
  class Echo extends OperationHandler<string, string> {
    async handle(input: string) {
      return input;
    }
  }
  const long = operation({
    name: "€".repeat(43),
    parse: String,
    handler: Echo,
    access: "public",
  });
  expect(() => websocket({ ...options, operations: [long] })).toThrow();
});

const hostname = "127.0.0.1";

async function connect(port: number) {
  const socket = new WebSocket(`ws://${hostname}:${port}/ws`);
  const opened = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<number>();
  const messages: unknown[] = [];
  let reader: ((data: unknown) => void) | undefined;
  socket.onmessage = ({ data }) => {
    const value: unknown = JSON.parse(String(data));
    if (reader) {
      reader(value);
      reader = undefined;
    } else messages.push(value);
  };
  socket.onopen = () => opened.resolve();
  socket.onerror = () => opened.reject(new Error("Cannot open WebSocket"));
  socket.onclose = ({ code }) => closed.resolve(code);
  await opened.promise;
  return {
    socket,
    closed: closed.promise,
    messages,
    read() {
      if (messages.length) return Promise.resolve(messages.shift());
      return new Promise<unknown>((resolve) => {
        reader = resolve;
      });
    },
  };
}

async function serve(
  config: Partial<SocketOptions> = {},
  run: (input: string, ctx: OperationContext) => Promise<unknown> = async (
    input,
  ) => input,
  maxPayloadLength?: number,
) {
  const scopes = new Set<number>();
  const singletons = new Set<Service>();
  const effects: OperationContext[] = [];
  const scope = new Token<number>("scope");
  let next = 0;
  let allowed = true;
  class Shared extends Service {}
  class Policy extends OperationPolicy<string> {
    async allows(_input: string, ctx: OperationContext) {
      return (
        allowed &&
        ctx.principal?.tenant === "north" &&
        ctx.principal.subject === "alice"
      );
    }
  }
  class Act extends OperationHandler<string, unknown> {
    static readonly inject = [Shared, scope] as const;
    constructor(
      private shared: Shared,
      private serial: number,
    ) {
      super();
    }
    async handle(input: string, ctx: OperationContext) {
      scopes.add(this.serial);
      singletons.add(this.shared);
      effects.push(ctx);
      return run(input, ctx);
    }
  }
  const act = operation({
    name: "act",
    parse(raw: unknown) {
      if (typeof raw !== "string") throw new Error("private validation detail");
      return raw;
    },
    access: Policy,
    handler: Act,
  });
  const definition = websocket({ ...options, operations: [act], ...config });
  let frames = 0;
  // Observe the public callback boundary to distinguish Bun rejection from a parser error.
  const observed: TransportDefinition = {
    ...definition,
    create(host) {
      const instance = definition.create(host);
      const adapter = instance.upgrade!;
      const message = adapter.message.bind(adapter);
      adapter.message = (peer, frame) => {
        frames++;
        message(peer, frame);
      };
      return instance;
    },
  };
  class App extends Application {
    override readonly providers = [factory(scope, () => ++next).request()];
  }
  const app = new App({
    config: new ConfigService({ HOST: hostname, METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    transports: [observed],
    ...(maxPayloadLength !== undefined && { transport: { maxPayloadLength } }),
  });
  await app.listen(0);
  onTestFinished(() => app.stop());
  const port = app.port!;
  return {
    app,
    port,
    scopes,
    singletons,
    effects,
    frames: () => frames,
    revoke() {
      allowed = false;
    },
    connect: () => connect(port),
  };
}

it("checks permissions on every frame", async () => {
  const server = await serve();
  const client = await server.connect();
  client.socket.send(JSON.stringify({ ...sample, commandId: "cmd" }));
  expect(await client.read()).toEqual({
    v: 1,
    type: "result",
    id: "a",
    ok: true,
    value: "ok",
  });
  expect(server.effects[0]).toMatchObject({
    principal,
    correlationId: "a",
    commandId: "cmd",
    operation: "act",
    transport: "socket",
    deadlineMs: expect.any(Number),
  });
  server.revoke();
  client.socket.send(call("b"));
  expect(await client.read()).toEqual({
    v: 1,
    type: "result",
    id: "b",
    ok: false,
    code: "denied",
  });
  expect(server.effects).toHaveLength(1);
});

it("isolates simultaneous actions on one socket", async () => {
  const blocked = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const { connect, scopes, singletons, effects } = await serve(
    {},
    async (input) => {
      if (input === "slow") {
        entered.resolve();
        await blocked.promise;
      }
      return input;
    },
  );
  const client = await connect();
  try {
    client.socket.send(call("a", "slow"));
    await entered.promise;
    client.socket.send(call("b", "fast"));
    expect(await client.read()).toMatchObject({ id: "b", value: "fast" });
    expect(scopes.size).toBe(2);
    expect(singletons.size).toBe(1);
    expect(effects[0]?.id).not.toBe(effects[1]?.id);
  } finally {
    blocked.resolve();
  }
  expect(await client.read()).toMatchObject({ id: "a", value: "slow" });
});

it("keeps malformed and binary messages local to one connection", async () => {
  const server = await serve();
  const healthy = await server.connect();
  for (const frame of [
    "{",
    JSON.stringify({ ...sample, principal }),
    JSON.stringify({ ...sample, v: 2 }),
    new TextEncoder().encode(call("a")),
  ]) {
    const client = await server.connect();
    client.socket.send(frame);
    expect(await client.closed).toBe(typeof frame === "string" ? 1007 : 1003);
    expect(client.messages).toEqual([]);
  }
  expect(server.effects).toHaveLength(0);
  healthy.socket.send(call("a"));
  expect(await healthy.read()).toMatchObject({ ok: true });
});

it("returns closed error codes for unknown operations, invalid input and handler failures", async () => {
  const server = await serve({}, async () => {
    throw new Error("secret");
  });
  const client = await server.connect();
  for (const [extra, code] of [
    [{ operation: "undeclared" }, "invalid"],
    [{ input: 5 }, "invalid"],
    [{}, "internal"],
  ] as const) {
    client.socket.send(JSON.stringify({ ...sample, ...extra }));
    expect(await client.read()).toEqual({
      v: 1,
      type: "result",
      id: "a",
      ok: false,
      code,
    });
  }
  expect(server.effects).toHaveLength(1);
  expect(server.app.metrics).toContain(
    'stele_transport_errors_total{transport="socket"} 1\n',
  );
  expect(server.app.metrics).toContain(
    'stele_transport_rejected_total{transport="socket"} 2\n',
  );
});

it("refuses a duplicate active ID without sending an ambiguous result", async () => {
  const entered = Promise.withResolvers<void>();
  const server = await serve({}, async (_, ctx) => {
    entered.resolve();
    await new Promise((resolve) =>
      ctx.signal.addEventListener("abort", resolve, { once: true }),
    );
    return "stale";
  });
  const client = await server.connect();
  client.socket.send(call("same"));
  await entered.promise;
  client.socket.send(call("same"));
  expect(await client.closed).toBe(1008);
  expect(server.effects).toHaveLength(1);
  expect(server.effects[0]?.signal.aborted).toBe(true);
  expect(client.messages).toEqual([]);
});

it("does not enqueue excess work on one socket or across the adapter", async () => {
  const blocked = Promise.withResolvers<void>();
  const server = await serve(
    { maxCallsPerSession: 1, maxInFlight: 2 },
    async () => {
      await blocked.promise;
      return "done";
    },
  );
  const a = await server.connect();
  const b = await server.connect();
  const c = await server.connect();
  try {
    for (const client of [a, b]) {
      client.socket.send(call("same"));
      client.socket.send(call("local"));
      expect(await client.read()).toMatchObject({
        id: "local",
        code: "overloaded",
      });
    }
    c.socket.send(call("global"));
    expect(await c.read()).toMatchObject({ id: "global", code: "overloaded" });
    expect(server.effects).toHaveLength(2);
  } finally {
    blocked.resolve();
  }
  for (const client of [a, b])
    expect(await client.read()).toMatchObject({ id: "same", ok: true });
  c.socket.send(call("retry"));
  expect(await c.read()).toMatchObject({ id: "retry", ok: true });
  expect(server.effects).toHaveLength(3);
});

it.each([undefined, 256])(
  "rejects an oversized frame before decoding at native limit %s",
  async (limit) => {
    const server = await serve({}, undefined, limit);
    const client = await server.connect();
    const exact = call("a", "").padEnd(limit ?? 65_536);
    client.socket.send(exact);
    expect(await client.read()).toMatchObject({ ok: true });
    client.socket.send(exact + " ");
    expect(await client.closed).not.toBe(1000);
    expect(server.frames()).toBe(1);
    expect(server.effects).toHaveLength(1);
  },
);

it.each(["ok", "invalid return", "handler error"])(
  "counts just one error when even the fallback for %s cannot fit",
  async (input) => {
    const server = await serve({ maxResponseBytes: 1 }, async (value) => {
      if (value === "handler error") throw new Error("private");
      if (value === "invalid return") return undefined;
      return value;
    });
    const client = await server.connect();
    client.socket.send(call("a", input));
    expect(await client.closed).toBe(1009);
    expect(client.messages).toEqual([]);
    expect(server.effects).toHaveLength(1);
    expect(server.app.metrics).toContain(
      'stele_transport_errors_total{transport="socket"} 1\n',
    );
  },
);

it("bounds encoded responses in bytes and masks serialization failures", async () => {
  const server = await serve({ maxResponseBytes: 128 }, async (input) => {
    if (input === "large") return "é".repeat(60);
    if (input === "bigint") return 2n;
    if (input === "missing") return undefined;
    if (input === "nan") return { amount: NaN };
    return input;
  });
  const client = await server.connect();
  for (const name of ["large", "bigint", "missing", "nan"]) {
    client.socket.send(call("a", name));
    expect(await client.read()).toEqual({
      v: 1,
      type: "result",
      id: "a",
      ok: false,
      code: "internal",
    });
  }
  client.socket.send(call("a"));
  expect(await client.read()).toMatchObject({ ok: true, value: "ok" });
  expect(server.effects).toHaveLength(5);
  expect(server.app.metrics).toContain(
    'stele_transport_errors_total{transport="socket"} 4\n',
  );
});

function negotiate(port: number, withKey: boolean) {
  const result = Promise.withResolvers<number>();
  const socket = createConnection(port, hostname, () =>
    socket.write(
      [
        "GET /ws HTTP/1.1",
        `Host: ${hostname}:${port}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        ...(withKey ? ["Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="] : []),
        "",
        "",
      ].join("\r\n"),
    ),
  );
  socket.on("error", result.reject);
  socket.once("data", (chunk) => {
    result.resolve(Number(chunk.toString().split(" ")[1]));
    socket.destroy();
  });
  return result.promise;
}

it("reserves before upgrade and releases on failed negotiation and disconnect", async () => {
  const server = await serve({ maxSessions: 1 });
  expect(await negotiate(server.port, false)).toBe(400);
  const client = await server.connect();
  expect(await negotiate(server.port, true)).toBe(503);
  client.socket.close();
  await client.closed;
  const next = await server.connect();
  next.socket.send(call("a"));
  expect(await next.read()).toMatchObject({ ok: true });
});

it("expires silent sessions at the grant deadline", async () => {
  const server = await serve();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    const silent = await server.connect();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(server.app.metrics).toContain(
      'stele_transport_active_sessions{transport="socket"} 1\n',
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(await silent.closed).toBe(1008);
    expect(server.effects).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels operations on disconnect and shutdown", async () => {
  const started = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ];
  const server = await serve({}, async (input, ctx) => {
    started[Number(input)]!.resolve();
    await new Promise((resolve) =>
      ctx.signal.addEventListener("abort", resolve, { once: true }),
    );
    return "stale";
  });
  for (const i of [0, 1]) {
    const client = await server.connect();
    client.socket.send(call("a", String(i)));
    await started[i]!.promise;
    if (i === 0) client.socket.close();
    else await server.app.stop();
    await client.closed;
    await vi.waitFor(() =>
      expect(server.effects[i]?.signal.aborted).toBe(true),
    );
    expect(client.messages).toEqual([]);
  }
});

async function controlled(dispatch: TransportHost["dispatch"]) {
  const signal = new AbortController().signal;
  const instance = websocket(options).create({
    mode: "network",
    signal,
    draining: signal,
    dispatch,
    fatal(error) {
      throw error;
    },
  });
  await instance.open();
  const adapter = instance.upgrade!;
  const grant = {
    principal: { ...principal },
    expiresAtMs: Date.now() + 60_000,
  };
  onTestFinished(async () => {
    instance.withdraw();
    await instance.close();
  });
  return { instance, adapter, grant };
}

it("rechecks expiry before dispatch even when the timer has not run", async () => {
  let effects = 0;
  const { instance, adapter, grant } = await controlled(async () => ++effects);
  const codes: number[] = [];
  const peer: Peer = {
    send: () => 1,
    close(code) {
      codes.push(code);
    },
    terminate() {},
  };
  adapter.open(peer, grant);
  const clock = vi.spyOn(Date, "now").mockReturnValue(grant.expiresAtMs);
  try {
    adapter.message(peer, call("late"));
    expect(codes).toEqual([1008]);
    await instance.close();
    expect(effects).toBe(0);
  } finally {
    clock.mockRestore();
  }
});

it("ignores late replies after replacement and waits for pending deliveries", async () => {
  const response = Promise.withResolvers<unknown>();
  const entered = Promise.withResolvers<void>();
  const { instance, adapter, grant } = await controlled(async (_, input) => {
    if (input === "new") return "new";
    entered.resolve();
    return response.promise;
  });
  const replies: unknown[] = [];
  const received = Promise.withResolvers<void>();
  const peer: Peer = {
    send(frame) {
      replies.push(JSON.parse(frame));
      received.resolve();
      return 1;
    },
    close() {},
    terminate() {},
  };
  adapter.open(peer, grant);
  adapter.message(peer, call("a"));
  await entered.promise;
  adapter.close(peer, 1000);
  expect(instance.hasPendingWork()).toBe(true);
  adapter.open(peer, grant);
  response.resolve("old");
  adapter.message(peer, call("a", "new"));
  await received.promise;
  await instance.close();
  expect(instance.hasPendingWork()).toBe(false);
  expect(replies).toEqual([
    { v: 1, type: "result", id: "a", ok: true, value: "new" },
  ]);
});

it.each(["throw", "drop"])(
  "does not repeat an effect or an attempted send on %s",
  async (failure) => {
    let effects = 0;
    const sends: unknown[] = [];
    const { adapter, grant } = await controlled(async (_, __, meta) => {
      effects++;
      return meta?.principal;
    });
    const closed = Promise.withResolvers<number>();
    const peer: Peer = {
      send(frame) {
        sends.push(JSON.parse(frame));
        if (failure === "throw") throw new Error("lost");
        return 0;
      },
      close(code) {
        adapter.close(peer, code);
        closed.resolve(code);
      },
      terminate() {},
    };
    adapter.open(peer, grant);
    grant.principal.subject = "mallory";
    adapter.message(peer, call("a"));
    expect(await closed.promise).toBe(1011);
    expect(effects).toBe(1);
    expect(sends).toEqual([
      { v: 1, type: "result", id: "a", ok: true, value: principal },
    ]);
  },
);
