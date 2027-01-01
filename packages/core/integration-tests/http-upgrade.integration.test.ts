import { createConnection } from "node:net";
import { describe, expect, it, vi } from "vitest";
import {
  Application,
  ConfigService,
  Guard,
  type HttpContext,
  InMemoryLoggerAdapter,
  Middleware,
  type Next,
  Service,
  type TransportDefinition,
  type UpgradeAdapter,
} from "../index";
import {
  UpgradeConnections,
  type UpgradeSession,
} from "../application/upgrade";
import { upgradeAdapter } from "./fixtures/upgrade-adapter";

const hostname = "127.0.0.1";
const defaults = {
  config: new ConfigService({ HOST: hostname, METRICS_PORT: "0" }),
  logger: new InMemoryLoggerAdapter("error"),
};

class App extends Application {}

function listenSocket(port: number) {
  const socket = new WebSocket(`ws://${hostname}:${port}/chat`);
  const opened = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<number>();
  socket.onopen = () => opened.resolve();
  socket.onerror = () => opened.reject(new Error("WebSocket failed to open"));
  socket.onclose = ({ code }) => closed.resolve(code);
  return { socket, opened: opened.promise, closed: closed.promise };
}

function echo(socket: WebSocket, frame: string | Uint8Array<ArrayBuffer>) {
  const received = Promise.withResolvers<string>();
  socket.onmessage = ({ data }) => received.resolve(String(data));
  socket.send(frame);
  return received.promise;
}

// Raw HTTP permits checking the refusal and omitting the native key. Browser
// WebSocket clients intentionally hide the response status from the caller.
function negotiate(port: number, path = "/chat", key = true) {
  const response = Promise.withResolvers<number>();
  const socket = createConnection(port, hostname, () =>
    socket.write(
      [
        `GET ${path} HTTP/1.1`,
        `Host: ${hostname}:${port}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        ...(key ? ["Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="] : []),
        "",
        "",
      ].join("\r\n"),
    ),
  );
  let raw = "";
  socket.on("data", (chunk) => {
    raw += chunk.toString();
    if (raw.includes("\r\n")) {
      response.resolve(Number(raw.split(" ")[1]));
      socket.destroy();
    }
  });
  socket.on("close", () => response.resolve(0));
  socket.on("error", response.reject);
  return { socket, status: response.promise };
}

async function checkReleased(port: number) {
  const server = Bun.serve({ port, hostname, fetch: () => new Response(null) });
  await server.stop(true);
}

describe("shared Bun HTTP upgrade", () => {
  it("only negotiates the exact declared upgrade path", async () => {
    const { definition, events } = upgradeAdapter("one/two");
    const app = new App({ ...defaults, transports: [definition] });
    await app.listen(0);
    try {
      for (const alias of ["/one/two/", "/one//two"])
        expect(await negotiate(app.port!, alias).status).toBe(426);
      expect(events.handshakes).toBe(0);
      expect(events.reserved).toBe(0);
      expect(await negotiate(app.port!, "/one/two?room=1").status).toBe(101);
      expect(events.opened).toBe(1);
    } finally {
      await app.stop();
    }
  });

  it("shares the HTTP listener without bypassing admission", async () => {
    const chat = upgradeAdapter("chat");
    const other = upgradeAdapter("other");
    const app = new App({
      ...defaults,
      transports: [chat.definition, other.definition],
    });
    await app.listen(0);
    const port = app.port!;
    const client = listenSocket(port);
    try {
      await client.opened;
      expect(chat.events.opened).toBe(1);
      expect(other.events.opened).toBe(0);
      expect(chat.events.stopped).toBe(1);
      expect(chat.events.grants[0]?.principal).toEqual({
        subject: "alice",
        tenant: "chat",
      });
      expect(app.metrics).toContain("stele_http_active 0\n");
      expect(app.metrics).toContain(
        'stele_http_duration_seconds_count{route="/chat",status="1xx",method="GET"} 1\n',
      );
      expect(await echo(client.socket, "hello")).toBe("hello");
      expect(await echo(client.socket, new Uint8Array([42]))).toBe("42");
      expect(
        (await fetch(`http://${hostname}:${port}/health/live`)).status,
      ).toBe(200);
      expect((await fetch(`http://${hostname}:${port}/chat`)).status).toBe(426);
      expect(await negotiate(port).status).toBe(503);
      expect(chat.events.released).toBe(0);
      client.socket.close(1000);
      await client.closed;
      await vi.waitFor(() => expect(chat.events.released).toBe(1));
      expect(chat.events.closed).toEqual([1000]);
    } finally {
      client.socket.close();
      await app.stop();
    }
    expect(chat.events.released).toBe(1);
    expect(other.events.reserved).toBe(0);
  });

  it("keeps guards, authentication, middleware and quota ahead of reservation", async () => {
    class Check extends Guard {
      allows(ctx: HttpContext) {
        return !ctx.query.has("deny");
      }
    }
    class Replace extends Middleware {
      async handle(ctx: HttpContext, next: Next) {
        const response = await next.run();
        return ctx.query.has("replace")
          ? new Response(null, { status: 403 })
          : response;
      }
    }
    class Protected extends Application {
      override readonly guards = [Check];
      override readonly middleware = [Replace];
    }
    const { definition, events } = upgradeAdapter("chat");
    const app = new Protected({
      ...defaults,
      transports: [definition],
      rateLimit: { limit: 3, windowMs: 60_000 },
    });
    await app.listen(0);
    try {
      expect(await negotiate(app.port!, "/chat?deny").status).toBe(403);
      expect(await negotiate(app.port!, "/chat?unauthorized").status).toBe(401);
      expect(await negotiate(app.port!, "/chat?replace").status).toBe(403);
      expect(await negotiate(app.port!).status).toBe(429);
      expect(events.handshakes).toBe(2);
      expect(events.reserved).toBe(0);
      expect(app.metrics).toContain("stele_quota_rejected_total 1");
    } finally {
      await app.stop();
    }
  });

  it("returns a failed native upgrade's reservation before another connection", async () => {
    const { definition, events } = upgradeAdapter("chat");
    const app = new App({ ...defaults, transports: [definition] });
    await app.listen(0);
    try {
      expect(await negotiate(app.port!, "/chat", false).status).toBe(400);
      expect(events).toMatchObject({
        reserved: 1,
        released: 1,
        opened: 0,
        closed: [],
      });
      const client = listenSocket(app.port!);
      await client.opened;
      expect(events.reserved).toBe(2);
      expect(events.released).toBe(1);
    } finally {
      await app.stop();
    }
    expect(events.released).toBe(2);
  });

  it("contains opening and closing failures even when logging throws after the 101", async () => {
    const fail = () => {
      throw new Error("adapter error");
    };
    const { definition, events } = upgradeAdapter("chat", {
      open: fail,
      close: fail,
    });
    class BrokenLog extends InMemoryLoggerAdapter {
      override error() {
        throw new Error("diagnostic failed");
      }
    }
    const app = new App({
      ...defaults,
      logger: new BrokenLog(),
      transports: [definition],
    });
    await app.listen(0);
    try {
      expect(await negotiate(app.port!).status).toBe(101);
      await vi.waitFor(() => expect(events.released).toBe(1));
      expect(events.closed).toHaveLength(1);
      expect(events.opened).toBe(1);
      expect(app.metrics).toContain("stele_http_active 0\n");
      expect(
        (await fetch(`http://${hostname}:${app.port}/health/live`)).status,
      ).toBe(200);
    } finally {
      await app.stop();
    }
    expect(events.released).toBe(1);
  });

  it.each(["open", "message", "drain", "close", "releaseReservation"])(
    "contains an accidental Promise rejection from %s on a real peer",
    async (phase) => {
      const entered = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const failure = new Error("adapter failed");
      const escaped: unknown[] = [];
      const observe = (reason: unknown) => {
        escaped.push(reason);
      };
      let reports = 0;
      const connections = new UpgradeConnections(
        () => true,
        () => {
          reports++;
          throw new Error("diagnostic failed");
        },
      );
      let released = 0;
      const closed: number[] = [];
      async function callback(name: string) {
        if (phase !== name) return;
        entered.resolve();
        await finish.promise;
        throw failure;
      }
      const adapter: UpgradeAdapter = {
        tryReserve: () => true,
        open: () => callback("open"),
        message: () => callback("message"),
        drain: () => callback("drain"),
        close(_peer, code) {
          closed.push(code);
          return callback("close");
        },
        releaseReservation() {
          released++;
          return callback("releaseReservation");
        },
      };
      const grant = {
        principal: { subject: "alice", tenant: "shop" },
        expiresAtMs: Date.now() + 60_000,
      };
      let native: Bun.ServerWebSocket<UpgradeSession> | undefined;
      const server = Bun.serve<UpgradeSession>({
        hostname,
        port: 0,
        fetch(request, server) {
          const status = connections.handoff(
            server,
            request,
            request.signal,
            adapter,
            grant,
            new Headers(),
          );
          if (status !== 101) return new Response(null, { status });
        },
        websocket: {
          ...connections.handler,
          open(socket) {
            native = socket;
            return connections.handler.open!(socket);
          },
        },
      });
      process.on("unhandledRejection", observe);
      const client = listenSocket(server.port!);
      const cleanup = phase === "close" || phase === "releaseReservation";
      try {
        await client.opened;
        if (phase === "message") client.socket.send("hello");
        // Trigger the native handler deterministically, without saturating TCP.
        if (phase === "drain") connections.handler.drain!(native!);
        if (cleanup) client.socket.close(1000);
        await entered.promise;
        finish.resolve();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(escaped).toEqual([]);
        expect(reports).toBe(1);
        expect(await client.closed).toBe(cleanup ? 1000 : 1011);
        expect(closed).toEqual([cleanup ? 1000 : 1011]);
        expect(released).toBe(1);
        expect(connections.size).toBe(0);
      } finally {
        finish.resolve();
        process.off("unhandledRejection", observe);
        client.socket.close();
        await server.stop(true);
      }
    },
  );

  it("rechecks expiration at the last handoff boundary", async () => {
    const now = Date.now();
    const { definition, events } = upgradeAdapter("chat", {
      reserve() {
        vi.setSystemTime(now + 120_000);
      },
    });
    const app = new App({ ...defaults, transports: [definition] });
    await app.listen(0);
    try {
      expect(await negotiate(app.port!).status).toBe(401);
      expect(events).toMatchObject({ reserved: 1, released: 1, opened: 0 });
    } finally {
      vi.useRealTimers();
      await app.stop();
    }
  });

  it("rechecks withdrawal after a successful reservation", async () => {
    let stopping: Promise<void> | undefined;
    const { definition, events } = upgradeAdapter("chat", {
      reserve() {
        stopping = app.stop();
      },
    });
    const app: App = new App({ ...defaults, transports: [definition] });
    await app.listen(0);
    try {
      expect(await negotiate(app.port!).status).toBe(503);
      await stopping;
      expect(events).toMatchObject({ reserved: 1, released: 1, opened: 0 });
    } finally {
      await app.stop();
    }
  });

  it.each(["string", "rejection"])(
    "denies a non-boolean capacity decision (%s)",
    async (kind) => {
      const { definition, events } = upgradeAdapter("chat");
      const app = new App({
        ...defaults,
        transports: [
          {
            ...definition,
            create(host) {
              const instance = definition.create(host);
              Object.assign(instance.upgrade!, {
                tryReserve: () =>
                  kind === "string"
                    ? "yes"
                    : Promise.reject(new Error("reserve failed")),
              });
              return instance;
            },
          },
        ],
      });
      await app.listen(0);
      try {
        expect(await negotiate(app.port!).status).toBe(503);
        expect(events).toMatchObject({ released: 0, opened: 0 });
      } finally {
        await app.stop();
      }
    },
  );

  it.each(["memory", "network"])(
    "rejects a missing adapter before %s activation",
    async (mode) => {
      const { definition } = upgradeAdapter("chat");
      const missing: TransportDefinition = {
        ...definition,
        create() {
          return {
            async open() {},
            withdraw() {},
            async close() {},
            hasPendingWork: () => false,
          };
        },
      };
      const app = new App({ ...defaults, transports: [missing] });
      try {
        await app.inspect();
        await expect(
          mode === "memory" ? app.start() : app.listen(0),
        ).rejects.toThrow(/upgrade adapter/i);
        expect(app.port).toBeUndefined();
        expect(app.hasPendingWork()).toBe(false);
      } finally {
        await app.stop();
      }
    },
  );

  it("refuses a cancelled handshake before consuming capacity", async () => {
    const entered = Promise.withResolvers<AbortSignal>();
    const finish = Promise.withResolvers<void>();
    const { definition, events } = upgradeAdapter("chat", {
      authenticate(ctx) {
        entered.resolve(ctx.signal);
        return finish.promise;
      },
    });
    const app = new App({ ...defaults, transports: [definition] });
    await app.listen(0);
    const { socket, status } = negotiate(app.port!);
    try {
      const signal = await entered.promise;
      socket.destroy();
      await status;
      await vi.waitFor(() => expect(signal.aborted).toBe(true));
      finish.resolve();
      await vi.waitFor(() =>
        expect(app.metrics).toContain("stele_http_active 0\n"),
      );
      expect(events).toMatchObject({ stopped: 1, reserved: 0, opened: 0 });
    } finally {
      finish.resolve();
      socket.destroy();
      await app.stop();
    }
  });

  it("waits for tracked negotiation work and refuses transfer on graceful withdrawal", async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    class Track extends Middleware {
      async handle(ctx: HttpContext, next: Next) {
        const response = await next.run();
        entered.resolve();
        return ctx.track(response, finish.promise);
      }
    }
    class Worker extends Application {
      override readonly middleware = [Track];
    }
    const { definition, events } = upgradeAdapter("chat");
    const app = new Worker({ ...defaults, transports: [definition] });
    await app.listen(0);
    const { socket, status } = negotiate(app.port!);
    try {
      await entered.promise;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(events).toMatchObject({ stopped: 0, reserved: 0 });
      expect(app.metrics).toContain("stele_http_active 1\n");
      const stopping = app.stop();
      finish.resolve();
      expect(await status).toBe(503);
      await stopping;
      expect(events).toMatchObject({ stopped: 1, reserved: 0, opened: 0 });
    } finally {
      finish.resolve();
      socket.destroy();
      await app.stop();
    }
  });

  it("drains across an in-flight handshake", async () => {
    const entered = Promise.withResolvers<AbortSignal>();
    const finish = Promise.withResolvers<void>();
    const { definition, events } = upgradeAdapter("chat", {
      authenticate(ctx) {
        entered.resolve(ctx.signal);
        return finish.promise;
      },
    });
    let stopped = 0;
    class Database extends Service {
      override async stop() {
        stopped++;
      }
    }
    class Worker extends Application {
      override readonly services = [Database];
    }
    const app = new Worker({
      ...defaults,
      transports: [definition],
      shutdownTimeoutMs: 75,
    });
    await app.listen(0);
    const port = app.port!;
    const { socket, status } = negotiate(port);
    try {
      const signal = await entered.promise;
      await expect(app.stop()).rejects.toThrow(/drain incomplete/);
      expect(signal.aborted).toBe(true);
      expect(stopped).toBe(0);
      expect(app.hasPendingWork()).toBe(true);
      await checkReleased(port);
      await expect(app.listen(0)).rejects.toThrow(/retry/);
      finish.resolve();
      expect(await status).not.toBe(101);
      await vi.waitFor(() => expect(events.stopped).toBe(1));
      await app.stop();
      expect(stopped).toBe(1);
      expect(events).toMatchObject({ reserved: 0, opened: 0, stopped: 1 });
      expect(app.hasPendingWork()).toBe(false);
    } finally {
      finish.resolve();
      socket.destroy();
      await app.stop();
    }
  });

  it("closes old peers before adapter cleanup, retains dependencies and restarts on the same port", async () => {
    const cleanup = Promise.withResolvers<void>();
    let stopped = 0;
    class Database extends Service {
      override async stop() {
        stopped++;
      }
    }
    class Worker extends Application {
      override readonly services = [Database];
    }
    const { definition, events } = upgradeAdapter("chat", {
      cleanup: () => cleanup.promise,
    });
    const app = new Worker({
      ...defaults,
      transports: [definition],
      shutdownTimeoutMs: 100,
    });
    await app.listen(0);
    const port = app.port!;
    const first = listenSocket(port);
    try {
      await first.opened;
      await expect(app.stop()).rejects.toThrow(/pending/);
      expect(await first.closed).toBe(1001);
      expect(stopped).toBe(0);
      expect(events).toMatchObject({ released: 1, closed: [1001] });
      await checkReleased(port);
      cleanup.resolve();
      await app.stop();
      expect(stopped).toBe(1);
      await app.listen(port);
      const second = listenSocket(port);
      await second.opened;
      events.peers[0]!.terminate();
      expect(await echo(second.socket, "again")).toBe("again");
      await app.stop();
      expect(await second.closed).toBe(1001);
      expect(events).toMatchObject({
        released: 2,
        reserved: 2,
        closed: [1001, 1001],
      });
    } finally {
      cleanup.resolve();
      first.socket.close();
      await app.stop();
    }
  });

  it("enforces the configured native payload ceiling before the adapter", async () => {
    const { definition, events } = upgradeAdapter("chat");
    const app = new App({
      ...defaults,
      transports: [definition],
      transport: { maxPayloadLength: 32, backpressureLimit: 256 },
    });
    await app.listen(0);
    const client = listenSocket(app.port!);
    try {
      await client.opened;
      expect(await echo(client.socket, "a".repeat(32))).toBe("a".repeat(32));
      client.socket.send("a".repeat(33));
      await client.closed;
      expect(events.frames).toBe(1);
      expect(events.released).toBe(1);
    } finally {
      client.socket.close();
      await app.stop();
    }
  });

  it.each(["maxPayloadLength", "backpressureLimit"])(
    "rejects an invalid %s before listening",
    async (key) => {
      const app = new App({
        ...defaults,
        transports: [upgradeAdapter("chat").definition],
        transport: { [key]: 0 },
      });
      try {
        await expect(app.listen(0)).rejects.toThrow(key);
      } finally {
        await app.stop();
      }
    },
  );
});
