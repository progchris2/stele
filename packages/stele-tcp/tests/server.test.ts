import { expect, it, onTestFinished, vi } from "vitest";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  type OperationContext,
  type SessionGrant,
  type TransportDefinition,
} from "stele-core";
import { lengthPrefixed, tcp, type TcpOptions } from "stele-tcp";
import { createProtocol, type ResponseFrame } from "../src/protocol";
import { certificates } from "./certificates";

const hostname = "127.0.0.1";
const defaults: TcpOptions = {
  name: "test",
  port: 0,
  operations: [],
  authenticate: "public",
};
const principal = { tenant: "north", subject: "alice" };
const ready = { v: 1, type: "ready" };
const hello = (credential?: string) => encode({ type: "hello", credential });
const call = (id: string, extra = {}) =>
  encode({ type: "call", id, operation: "echo", input: id, ...extra });

function encode(frame: object) {
  return lengthPrefixed.encode(Buffer.from(JSON.stringify({ v: 1, ...frame })));
}

function result(id: string, value: unknown = id) {
  return { v: 1, type: "result", id, ok: true, value };
}

function pauseAndSendBatch(socket: Bun.Socket) {
  socket.pause();
  const batch = Buffer.concat(
    Array.from({ length: 256 }, (_, i) => call(String(i))),
  );
  expect(socket.write(batch)).toBe(batch.byteLength);
}

async function connect(port: number, tls?: Bun.TLSOptions) {
  const decoder = createProtocol().response.decoder();
  const messages: ResponseFrame[] = [];
  const opened = Promise.withResolvers<boolean>();
  const closed = Promise.withResolvers<void>();
  let reader: ((frame?: ResponseFrame) => void) | undefined;
  let done = false;
  const socket = await Bun.connect({
    hostname,
    port,
    ...(tls && { tls }),
    socket: {
      open() {
        opened.resolve(true);
      },
      data(_socket, bytes) {
        decoder.push(bytes, (frame) => {
          if (reader) {
            reader(frame);
            reader = undefined;
          } else messages.push(frame);
        });
      },
      close() {
        opened.resolve(false);
        done = true;
        reader?.();
        closed.resolve();
      },
      error(socket) {
        socket.terminate();
      },
    },
  });
  onTestFinished(() => socket.terminate());
  if (tls) expect(await opened.promise).toBe(true);
  function read() {
    if (messages.length || done) return Promise.resolve(messages.shift());
    return new Promise<ResponseFrame | undefined>((resolve) => {
      reader = resolve;
    });
  }
  return {
    socket,
    read,
    closed: closed.promise,
    async login(credential?: string) {
      socket.write(hello(credential));
      expect(await read()).toEqual(ready);
    },
  };
}

// An immediate reset can reach Bun before it resolves the connect promise.
async function refusedAtOpen(port: number, bytes?: Uint8Array) {
  const peer = await connect(port).catch((error: unknown) => {
    expect(error).toMatchObject({ code: "ECONNRESET" });
  });
  if (!peer) return;
  if (bytes) peer.socket.write(bytes);
  await peer.closed;
  expect(await peer.read()).toBeUndefined();
}

function fixture(
  settings: Partial<TcpOptions> & { shutdownTimeoutMs?: number } = {},
  run: (input: string, ctx: OperationContext) => Promise<unknown> = async (
    input,
  ) => input,
  extra: TransportDefinition[] = [],
) {
  const { shutdownTimeoutMs, ...options } = settings;
  const calls: OperationContext[] = [];
  const ports: number[] = [];
  class Echo extends OperationHandler<string, unknown> {
    async handle(input: string, ctx: OperationContext) {
      calls.push(ctx);
      return run(input, ctx);
    }
  }
  const definition = tcp({
    ...defaults,
    operations: [
      operation({
        name: "echo",
        parse: String,
        handler: Echo,
        access: "public",
      }),
    ],
    onBound: (port) => ports.push(port),
    ...options,
  });
  class App extends Application {}
  const app = new App({
    config: new ConfigService({ HOST: hostname, METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    httpListen: false,
    ...(shutdownTimeoutMs !== undefined && { shutdownTimeoutMs }),
    transports: [definition, ...extra],
  });
  onTestFinished(() => app.stop());
  return {
    app,
    ports,
    calls,
    connect: () => connect(ports.at(-1)!),
    metric: (name: string, value: number) =>
      expect(app.metrics).toContain(
        `stele_transport_${name}{transport="test"} ${value}\n`,
      ),
  };
}

function bind(port: number) {
  expect(port).toBeGreaterThan(0);
  return Bun.listen({ hostname, port, exclusive: true, socket: { data() {} } });
}

it("validates limits and requires TLS outside literal loopback", () => {
  expect(tcp(defaults).endpoint).toEqual({ kind: "listener", port: 0 });
  for (const key of [
    "maxConnections",
    "maxQueuedFrames",
    "maxQueuedBytes",
    "maxInFlight",
    "maxFrameBytes",
    "helloTimeoutMs",
    "authTimeoutMs",
    "frameTimeoutMs",
    "idleTimeoutMs",
    "timeoutMs",
  ])
    for (const value of [-1, 0, 0.5, Infinity, NaN])
      expect(() => tcp({ ...defaults, [key]: value })).toThrow(RangeError);
  expect(() => tcp({ ...defaults, authTimeoutMs: 2 ** 31 })).toThrow(
    RangeError,
  );
  for (const hostname of [
    "0.0.0.0",
    "localhost",
    "127.0.0.1.example.org",
    "::",
    "",
  ])
    expect(() => tcp({ ...defaults, hostname })).toThrow();
  for (const hostname of ["127.0.0.1", "127.0.0.7", "::1"])
    expect(() => tcp({ ...defaults, hostname })).not.toThrow();
  expect(() => tcp({ ...defaults, hostname: "::", tls: {} })).toThrow();
  expect(() =>
    tcp({
      ...defaults,
      tls: { key: "key", cert: "cert", rejectUnauthorized: false },
    }),
  ).toThrow();
});

it("refuses an incompatible network host before binding", async () => {
  const ports: number[] = [];
  const definition = tcp({ ...defaults, onBound: (port) => ports.push(port) });
  const signal = new AbortController().signal;
  const instance = definition.create({
    mode: "network",
    signal,
    draining: signal,
    async dispatch() {},
    fatal(error) {
      throw error;
    },
  });
  try {
    await expect(instance.open()).rejects.toThrow(/accepting/i);
    expect(ports).toEqual([]);
    expect(instance.hasPendingWork()).toBe(false);
  } finally {
    await instance.close();
  }
});

it("bounds TLS handshakes and authenticates only over an established TLS session", async () => {
  const { cert, key, ca } = certificates();
  let attempts = 0;
  const server = fixture({
    tls: { cert, key },
    maxConnections: 1,
    helloTimeoutMs: 300,
    async authenticate() {
      attempts++;
      return { principal, expiresAtMs: Date.now() + 60_000 };
    },
  });
  await server.app.listen();
  const silent = await server.connect();
  await refusedAtOpen(server.ports[0]!);
  server.metric("active_sessions", 1);
  await silent.closed;
  const cleartext = await server.connect();
  cleartext.socket.write(hello("test"));
  await cleartext.closed;
  expect(attempts).toBe(0);
  const secure = await connect(server.ports[0]!, {
    ca,
    serverName: "localhost",
    rejectUnauthorized: true,
  });
  await secure.login("test");
  secure.socket.write(call("secure"));
  expect(await secure.read()).toEqual(result("secure"));
  expect(attempts).toBe(1);
});

it("reserves no port in memory and releases each network execution", async () => {
  const { app, ports } = fixture();
  await app.inspect();
  await app.start();
  expect(ports).toEqual([]);
  await app.stop();
  for (let i = 0; i < 2; i++) {
    await app.listen();
    expect(ports).toHaveLength(i + 1);
    await Promise.all([app.stop(), app.stop()]);
    bind(ports[i]!).stop(true);
    expect(app.hasPendingWork()).toBe(false);
  }
});

it("rejects pre-activation traffic", async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let handlerCalls = 0;
  let authentications = 0;
  const server = fixture(
    {
      async authenticate() {
        authentications++;
        return { principal, expiresAtMs: Date.now() + 60_000 };
      },
    },
    async () => ++handlerCalls,
    [
      {
        ...tcp({ ...defaults, name: "barrier" }),
        create: () => ({
          async open() {
            entered.resolve();
            await finish.promise;
          },
          withdraw() {},
          async close() {},
          hasPendingWork: () => false,
        }),
      },
    ],
  );
  const start = server.app.listen();
  try {
    await entered.promise;
    await refusedAtOpen(
      server.ports[0]!,
      Buffer.concat([hello("key"), call("early")]),
    );
    expect(handlerCalls).toBe(0);
    expect(authentications).toBe(0);
    server.metric("rejected_total", 1);
  } finally {
    finish.resolve();
    await start;
  }
  const active = await server.connect();
  await active.login("key");
  active.socket.write(call("a"));
  expect(await active.read()).toEqual(result("a", 1));
});

it("rolls back a busy port", async () => {
  const owner = Bun.listen({
    hostname,
    port: 0,
    exclusive: true,
    socket: { data() {} },
  });
  try {
    const second = tcp({ ...defaults, name: "busy", port: owner.port });
    const { app, ports } = fixture({}, undefined, [second]);
    await expect(app.listen()).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(ports).toHaveLength(1);
    bind(ports[0]!).stop(true);
    expect(app.hasPendingWork()).toBe(false);
  } finally {
    owner.stop(true);
  }
});

it("rolls back if the binding callback fails", async () => {
  let bound = 0;
  const { app } = fixture({
    onBound(port) {
      bound = port;
      throw new Error("failed");
    },
  });
  await expect(app.listen()).rejects.toThrow("failed");
  bind(bound).stop(true);
  expect(app.hasPendingWork()).toBe(false);
});

it("expires grants and isolates sockets", async () => {
  let handlerCalls = 0;
  const identity = { ...principal };
  let expiresAtMs = 0;
  const server = fixture(
    {
      async authenticate(credential) {
        if (credential === "denied") throw new Error("private");
        if (credential === "expired")
          return { principal, expiresAtMs: Date.now() - 1 };
        if (credential === "short") {
          expiresAtMs = Date.now() + 150;
          return { principal, expiresAtMs };
        }
        return { principal: identity, expiresAtMs: Date.now() + 60_000 };
      },
    },
    async (input) => {
      handlerCalls++;
      return input;
    },
  );
  await server.app.listen();
  for (const key of [undefined, "denied", "expired", "é".repeat(513)]) {
    const rejected = await server.connect();
    rejected.socket.write(hello(key));
    await rejected.closed;
    expect(await rejected.read()).toBeUndefined();
  }
  const other = await server.connect();
  await other.login("é".repeat(512));
  identity.tenant = "forged";
  const expired = await server.connect();
  await expired.login("short");
  await expired.closed;
  expect(Date.now()).toBeGreaterThanOrEqual(expiresAtMs);
  expect(handlerCalls).toBe(0);
  other.socket.write(
    call("b", { commandId: "once", deadlineMs: Date.now() + 60_000 }),
  );
  expect(await other.read()).toEqual(result("b"));
  expect(server.calls[0]).toMatchObject({
    principal,
    commandId: "once",
    correlationId: "b",
  });
  expect(server.calls[0]!.deadlineMs).toBeLessThanOrEqual(Date.now() + 5_000);
  server.metric("active_sessions", 1);
});

it("strips public identity and command metadata, maps errors and permits reversed replies", async () => {
  const finish = Promise.withResolvers<void>();
  const server = fixture({}, async (input) => {
    if (input === "a") await finish.promise;
    if (input === "exception") throw new Error("private");
    if (input === "invalid") return new Set();
    if (input !== "void") return input;
  });
  await server.app.listen();
  const peer = await server.connect();
  await peer.login("unverified");
  try {
    peer.socket.write(
      Buffer.concat([call("a", { commandId: "forged" }), call("b")]),
    );
    expect(await peer.read()).toEqual(result("b"));
    expect(server.calls[0]).not.toHaveProperty("principal");
    expect(server.calls[0]).not.toHaveProperty("commandId");
  } finally {
    finish.resolve();
  }
  expect(await peer.read()).toEqual(result("a"));
  for (const id of ["exception", "invalid"]) {
    peer.socket.write(call(id));
    expect(await peer.read()).toEqual({
      v: 1,
      type: "result",
      id,
      ok: false,
      code: "internal",
    });
  }
  peer.socket.write(call("void"));
  expect(await peer.read()).toEqual(result("void", null));
});

it("closes only the peer sending invalid or premature frames", async () => {
  const server = fixture();
  await server.app.listen();
  const good = await server.connect();
  await good.login();
  for (const bad of [
    call("before"),
    Buffer.concat([hello(), call("early")]),
    Buffer.alloc(4, 255),
  ]) {
    const peer = await server.connect();
    peer.socket.write(bad);
    await peer.closed;
  }
  const twice = await server.connect();
  await twice.login();
  twice.socket.write(hello());
  await twice.closed;
  expect(server.calls).toEqual([]);
  good.socket.write(call("ok"));
  expect(await good.read()).toEqual(result("ok"));
  server.metric("errors_total", 4);
});

it("refuses duplicate active ids and cancels the original operation", async () => {
  const started = Promise.withResolvers<OperationContext>();
  const server = fixture({}, async (_, ctx) => {
    started.resolve(ctx);
    await new Promise<void>((resolve) =>
      ctx.signal.addEventListener("abort", () => resolve()),
    );
  });
  await server.app.listen();
  const peer = await server.connect();
  await peer.login();
  peer.socket.write(call("a"));
  const ctx = await started.promise;
  peer.socket.write(call("a"));
  await peer.closed;
  expect(ctx.signal.aborted).toBe(true);
  expect(server.calls).toHaveLength(1);
});

it.each(["cancel", "disconnect", "deadline", "grant"])(
  "aborts a call on %s",
  async (cause) => {
    const started = Promise.withResolvers<OperationContext>();
    const aborted = Promise.withResolvers<void>();
    let expiresAtMs = 0;
    const server = fixture(
      {
        timeoutMs: cause === "deadline" ? 100 : 5_000,
        async authenticate() {
          expiresAtMs = Date.now() + (cause === "grant" ? 150 : 60_000);
          return { principal, expiresAtMs };
        },
      },
      async (input, ctx) => {
        if (input === "a") {
          started.resolve(ctx);
          ctx.signal.addEventListener("abort", () => aborted.resolve(), {
            once: true,
          });
          await aborted.promise;
        }
        return input;
      },
    );
    await server.app.listen();
    const peer = await server.connect();
    await peer.login("token");
    peer.socket.write(call("a"));
    const ctx = await started.promise;
    if (cause === "cancel")
      peer.socket.write(encode({ type: "cancel", id: "a" }));
    if (cause === "disconnect") peer.socket.terminate();
    if (cause === "grant") expect(ctx.deadlineMs).toBe(expiresAtMs);
    await aborted.promise;
    expect(ctx.signal.aborted).toBe(true);
    if (cause === "grant" || cause === "disconnect") await peer.closed;
    else {
      expect(await peer.read()).toMatchObject({ id: "a", code: "cancelled" });
      peer.socket.write(call("b"));
      expect(await peer.read()).toEqual(result("b"));
    }
  },
);

it("bounds handshakes, idle sessions and incomplete tails", async () => {
  const server = fixture({
    maxConnections: 1,
    helloTimeoutMs: 150,
    idleTimeoutMs: 200,
    frameTimeoutMs: 50,
  });
  await server.app.listen();
  const silent = await server.connect();
  await refusedAtOpen(server.ports[0]!);
  server.metric("rejected_total", 1);
  await silent.closed;
  const idle = await server.connect();
  await idle.login();
  await idle.closed;
  const partial = await server.connect();
  await partial.login();
  partial.socket.write(
    Buffer.concat([call("ok"), call("tail").subarray(0, 2)]),
  );
  expect(await partial.read()).toEqual(result("ok"));
  await partial.closed;
  server.metric("active_sessions", 0);
  server.metric("errors_total", 1);
});

it("retains a timed-out authentication slot until the authenticator settles", async () => {
  const grant = Promise.withResolvers<SessionGrant>();
  const entered = Promise.withResolvers<AbortSignal>();
  let attempts = 0;
  const server = fixture({
    maxConnections: 1,
    authTimeoutMs: 100,
    authenticate(_credential, signal) {
      attempts++;
      entered.resolve(signal);
      return grant.promise;
    },
  });
  await server.app.listen();
  try {
    const peer = await server.connect();
    peer.socket.write(hello("held"));
    const signal = await entered.promise;
    await peer.closed;
    expect(signal.aborted).toBe(true);
    const retry = await server.connect();
    retry.socket.write(hello("again"));
    await retry.closed;
    expect(attempts).toBe(1);
  } finally {
    grant.resolve({ principal, expiresAtMs: Date.now() + 60_000 });
  }
  await server.app.stop();
  expect(server.app.hasPendingWork()).toBe(false);
});

it("never reactivates a suspended authenticator after withdrawal", async () => {
  let grantReads = 0;
  const entered = Promise.withResolvers<AbortSignal>();
  const grant = Promise.withResolvers<SessionGrant>();
  const server = fixture({
    authenticate(_credential, signal) {
      entered.resolve(signal);
      return grant.promise;
    },
  });
  await server.app.listen();
  const peer = await server.connect();
  peer.socket.write(hello("held"));
  const signal = await entered.promise;
  const stop = server.app.stop();
  try {
    await peer.closed;
    expect(signal.aborted).toBe(true);
    expect(server.app.hasPendingWork()).toBe(true);
    expect(await peer.read()).toBeUndefined();
    bind(server.ports[0]!).stop(true);
  } finally {
    grant.resolve({
      get principal() {
        grantReads++;
        return principal;
      },
      expiresAtMs: Date.now() + 60_000,
    });
    await stop;
  }
  expect(grantReads).toBe(0);
  expect(server.calls).toEqual([]);
  expect(server.app.hasPendingWork()).toBe(false);
});

it.each(["ready", "result"])(
  "checks grant expiry after encoding %s",
  async (type) => {
    const now = Date.now;
    let offset = 0;
    const clock = vi
      .spyOn(Date, "now")
      .mockImplementation(() => now() + offset);
    try {
      const server = fixture({
        async authenticate() {
          return { principal, expiresAtMs: Date.now() + 60_000 };
        },
        framing: {
          ...lengthPrefixed,
          encode(body) {
            const bytes = lengthPrefixed.encode(body);
            if (JSON.parse(Buffer.from(body).toString()).type === type)
              offset = 120_000;
            return bytes;
          },
        },
      });
      await server.app.listen();
      const peer = await server.connect();
      if (type === "ready") peer.socket.write(hello("token"));
      else {
        await peer.login("token");
        peer.socket.write(call("expired"));
      }
      expect(await peer.read()).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  },
);

it("drains accepted operations and refuses new work under pressure", async () => {
  const started = Promise.withResolvers<OperationContext>();
  const finish = Promise.withResolvers<void>();
  const server = fixture({ maxInFlight: 1 }, async (input, ctx) => {
    started.resolve(ctx);
    await finish.promise;
    return input;
  });
  await server.app.listen();
  const peer = await server.connect();
  await peer.login();
  peer.socket.write(Buffer.concat([call("a"), call("b"), call("c")]));
  const ctx = await started.promise;
  try {
    for (const id of ["b", "c"])
      expect(await peer.read()).toMatchObject({ id, code: "overloaded" });
    const drained = Promise.withResolvers<void>();
    ctx.draining.addEventListener("abort", () => drained.resolve());
    const stop = server.app.stop();
    await drained.promise;
    expect(ctx.signal.aborted).toBe(false);
    bind(server.ports[0]!).stop(true);
    peer.socket.write(call("late"));
    expect(await peer.read()).toMatchObject({
      id: "late",
      code: "unavailable",
    });
    finish.resolve();
    expect(await peer.read()).toEqual(result("a"));
    await stop;
    await peer.closed;
    expect(server.calls).toHaveLength(1);
    expect(server.app.hasPendingWork()).toBe(false);
  } finally {
    finish.resolve();
  }
});

it("releases idle and cancelled sessions while a handler outlives shutdown", async () => {
  const started = Promise.withResolvers<OperationContext>();
  const finish = Promise.withResolvers<void>();
  const server = fixture(
    { shutdownTimeoutMs: 40, idleTimeoutMs: 130 },
    async (_, ctx) => {
      started.resolve(ctx);
      await finish.promise;
    },
  );
  await server.app.listen();
  const idle = await server.connect();
  const busy = await server.connect();
  await Promise.all([idle.login(), busy.login()]);
  busy.socket.write(call("held"));
  const ctx = await started.promise;
  try {
    server.metric("active_sessions", 2);
    const stop = server.app.stop();
    server.metric("active_sessions", 1);
    await expect(stop).rejects.toThrow("still pending");
    expect(ctx.signal.aborted).toBe(true);
    expect(await busy.read()).toMatchObject({ id: "held", code: "cancelled" });
    await vi.waitFor(() => server.metric("active_sessions", 0));
    await Promise.all([idle.closed, busy.closed]);
    expect(server.app.hasPendingWork()).toBe(true);
  } finally {
    finish.resolve();
    await server.app.stop();
  }
  expect(server.app.hasPendingWork()).toBe(false);
});

it("honors cancellation of accepted work during withdrawal", async () => {
  const started = Promise.withResolvers<OperationContext>();
  const finish = Promise.withResolvers<void>();
  const server = fixture({}, async (_, ctx) => {
    started.resolve(ctx);
    ctx.signal.addEventListener("abort", () => finish.resolve());
    await finish.promise;
  });
  await server.app.listen();
  const peer = await server.connect();
  await peer.login();
  peer.socket.write(call("a"));
  const ctx = await started.promise;
  const drained = Promise.withResolvers<void>();
  ctx.draining.addEventListener("abort", () => drained.resolve());
  const stop = server.app.stop();
  try {
    await drained.promise;
    expect(ctx.signal.aborted).toBe(false);
    peer.socket.write(encode({ type: "cancel", id: "a" }));
    await vi.waitFor(() => expect(ctx.signal.aborted).toBe(true));
    expect(await peer.read()).toMatchObject({ id: "a", code: "cancelled" });
  } finally {
    finish.resolve();
    await stop;
  }
});

it.each(["resumes", "stalls"])(
  "bounds queued replies on withdrawal when the reader %s",
  async (reader) => {
    let port = 0;
    let calls = 0;
    const body = "x".repeat(60_000);
    const metrics = {
      activeSessions: 0,
      queuedMessages: 0,
      queuedBytes: 0,
      rejected: 0,
      slowClosures: 0,
      errors: 0,
    };
    const signal = new AbortController().signal;
    const instance = tcp({
      ...defaults,
      maxInFlight: 256,
      maxQueuedFrames: 256,
      maxQueuedBytes: 16_777_216,
      idleTimeoutMs: reader === "resumes" ? 2_000 : 500,
      onBound: (bound) => (port = bound),
    }).create({
      mode: "network",
      signal,
      draining: signal,
      accepting: () => true,
      sessionMetrics: metrics,
      async dispatch() {
        calls++;
        return body;
      },
      fatal(error) {
        throw error;
      },
    });
    try {
      await instance.open();
      const peer = await connect(port);
      await peer.login();
      pauseAndSendBatch(peer.socket);
      await vi.waitFor(() => expect(calls).toBe(256));
      expect(metrics.queuedBytes).toBeGreaterThan(0);
      instance.withdraw();
      instance.withdraw();
      expect(metrics.activeSessions).toBe(1);
      peer.socket.write(call("late"));
      if (reader === "resumes") peer.socket.resume();
      await vi.waitFor(() => expect(metrics.activeSessions).toBe(0), {
        timeout: 1_500,
      });
      expect(metrics.queuedBytes).toBe(0);
      expect(metrics.queuedMessages).toBe(0);
      expect(metrics.rejected).toBe(0);
      expect(metrics.slowClosures).toBe(reader === "resumes" ? 0 : 1);
      if (reader === "resumes") {
        await peer.closed;
        const ids = new Set<string>();
        for (let frame = await peer.read(); frame; frame = await peer.read())
          if (frame.type === "result" && frame.ok) ids.add(frame.id);
        expect(ids.size).toBe(256);
      }
      expect(instance.hasPendingWork()).toBe(false);
    } finally {
      await instance.close();
    }
  },
);

it("disconnects a slow reader while another real socket continues", async () => {
  const body = "x".repeat(60_000);
  const server = fixture(
    { maxQueuedBytes: 1, maxInFlight: 256 },
    async (input) => (input === "good" ? input : body),
  );
  await server.app.listen();
  const good = await server.connect();
  await good.login();
  const slow = await server.connect();
  await slow.login();
  pauseAndSendBatch(slow.socket);
  await vi.waitFor(() => server.metric("slow_closures_total", 1), {
    timeout: 3_000,
  });
  server.metric("queued_messages", 0);
  server.metric("queued_bytes", 0);
  good.socket.write(call("good"));
  expect(await good.read()).toEqual(result("good"));
});
