import { describe, expect, it, vi } from "vitest";
import {
  Application,
  ConfigService,
  HttpContext,
  InMemoryLoggerAdapter,
  Logger,
  Service,
  operation,
  OperationHandler,
  type TransportDefinition,
  type TransportHost,
} from "../index";
import { HttpTransport } from "../transport";
import { createHttpContainer } from "../DI/http-container";
import { Router } from "../router/router";

class App extends Application {}

function fixture(
  endpoint: TransportDefinition["endpoint"] = { kind: "listener", port: 0 },
  opening?: (host: TransportHost) => Promise<void>,
  hasPendingWork = () => false,
  closing?: () => void,
) {
  const events: string[] = [];
  const hosts: TransportHost[] = [];
  const stopped = Promise.withResolvers<void>();
  class Store extends Service {
    started = false;
    override async start() {
      this.started = true;
      events.push("start");
    }
    override async stop() {
      events.push("stop");
      stopped.resolve();
    }
  }
  class Echo extends OperationHandler<string, string> {
    static readonly inject = [Store];
    constructor(private store: Store) {
      super();
    }
    async handle(input: string) {
      if (!this.store.started) throw new Error("Store not started");
      return input;
    }
  }
  const definition: TransportDefinition = {
    name: "echo",
    manifest: { name: "test", version: "1.0.0", coreRange: "*" },
    endpoint,
    operations: [
      operation({
        name: "read",
        handler: Echo,
        parse: String,
        access: "public",
      }),
    ],
    create(host) {
      hosts.push(host);
      return {
        async open() {
          events.push(host.mode);
          await opening?.(host);
        },
        withdraw() {
          events.push("withdraw");
        },
        async close() {
          events.push("close");
          closing?.();
        },
        hasPendingWork,
      };
    },
  };
  return { definition, events, hosts, stopped: stopped.promise };
}

const ready = () => new Request("http://localhost/health/ready");
const config = new ConfigService({ HOST: "127.0.0.1", PORT: "0" });

describe("application transports", () => {
  it("preserves HTTP defaults and separates memory from network", async () => {
    const logger = new InMemoryLoggerAdapter();
    const http = new App({ config, logger });
    const routes = (await http.inspect()).routes;
    await http.listen(0);
    try {
      expect(http.port).toBeGreaterThan(0);
      expect(
        (await fetch(`http://127.0.0.1:${http.port}/health/ready`)).status,
      ).toBe(200);
    } finally {
      await http.stop();
    }

    for (const httpListen of [true, false]) {
      const { definition, events, hosts } = fixture();
      const app = new App({
        config,
        logger,
        httpListen,
        transports: [definition],
      });
      expect((await app.inspect()).routes).toEqual(routes);
      expect(hosts).toHaveLength(0);
      expect(events).toEqual([]);
      for (const mode of ["memory", "network"]) {
        await (mode === "memory"
          ? app.start()
          : app.listen(httpListen ? 0 : undefined));
        try {
          expect(events).toEqual(["start", mode]);
          expect(await app.ready()).toBe(true);
          expect((await app.fetch(ready())).status).toBe(200);
          await expect(hosts.at(-1)!.dispatch("read", "hello")).resolves.toBe(
            "hello",
          );
          if (mode === "network" && httpListen) {
            expect(app.port).toBeGreaterThan(0);
            expect(
              (await fetch(`http://127.0.0.1:${app.port}/health/ready`)).status,
            ).toBe(200);
          } else expect(app.port).toBeUndefined();
        } finally {
          await app.stop();
        }
        expect(events.splice(0)).toEqual([
          "start",
          mode,
          "withdraw",
          "close",
          "stop",
        ]);
      }
      expect(hosts).toHaveLength(2);
      expect(hosts[0]).not.toBe(hosts[1]);
    }
  });

  it("validates reservations and operation graphs during inspection", async () => {
    const { definition, hosts } = fixture({
      kind: "http",
      path: "/health/live",
    });
    await expect(
      new App({ transports: [definition] }).inspect(),
    ).rejects.toThrow(/path/);
    class Invalid extends OperationHandler<string, string> {
      static readonly inject = [HttpContext];
      constructor(readonly ctx: HttpContext) {
        super();
      }
      async handle(input: string) {
        return input;
      }
    }
    const invalid = operation({
      name: "bad",
      handler: Invalid,
      parse: String,
      access: "public",
    });
    const { definition: listener } = fixture();
    await expect(
      new App({
        transports: [{ ...listener, operations: [invalid] }],
      }).inspect(),
    ).rejects.toThrow(/HttpContext/);
    expect(hosts).toHaveLength(0);
  });

  it.each([
    [false, 0, { kind: "listener", port: 0 }],
    [false, undefined, { kind: "local" }],
    [false, undefined, { kind: "http", path: "/stream" }],
    [true, 0, { kind: "http", path: "/stream" }],
    [true, 40321, { kind: "listener", port: 40321 }],
    [true, undefined, { kind: "listener", port: 40322 }],
    [true, 0, { kind: "listener", port: 40323 }],
    [true, 40323, { kind: "listener", port: 0 }],
  ] as const)(
    "rejects inconsistent listeners before acquisition (%s, %s, %j)",
    async (httpListen, port, endpoint) => {
      const { definition, events, hosts } = fixture(endpoint);
      const app = new App({
        config: new ConfigService({ PORT: "40322", METRICS_PORT: "40323" }),
        logger: new InMemoryLoggerAdapter(),
        httpListen,
        transports: [definition],
      });
      try {
        await expect(app.listen(port)).rejects.toThrow(/HTTP|listener|port/i);
        expect(events).toEqual([]);
        expect(hosts).toHaveLength(0);
        expect(app.port).toBeUndefined();
      } finally {
        await app.stop();
      }
    },
  );

  it("ignores inactive HTTP and metrics reservations in standalone mode", async () => {
    const { definition } = fixture({ kind: "listener", port: 40321 });
    const app = new App({
      config: new ConfigService({ PORT: "40321", METRICS_PORT: "40321" }),
      logger: new InMemoryLoggerAdapter(),
      httpListen: false,
      transports: [definition],
    });
    try {
      await app.listen();
      expect(app.port).toBeUndefined();
      expect(await app.ready()).toBe(true);
    } finally {
      await app.stop();
    }
  });

  it("gates socket admission before dispatch independent of socket lifetime", async () => {
    let calls = 0;
    let admit = false;
    const container = createHttpContainer({
      configService: config,
      logger: new Logger(new InMemoryLoggerAdapter()),
    });
    container.register(
      "router",
      () =>
        new Router([
          {
            method: "GET",
            path: "/",
            handle: () => new Response(String(++calls)),
          },
        ]),
    );
    const server = new HttpTransport(
      { port: 0 },
      () => container,
      () => admit,
    );
    try {
      await server.start();
      const request = () => fetch(`http://127.0.0.1:${server.port}/`);
      expect((await request()).status).toBe(503);
      admit = true;
      expect(await (await request()).text()).toBe("1");
      admit = false;
      expect((await request()).status).toBe(503);
      expect(calls).toBe(1);
    } finally {
      await server.stop();
      await container.dispose();
    }
  });

  it("keeps all admissions closed until the last adapter is ready", async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const first = fixture();
    const last = fixture(undefined, async () => {
      entered.resolve();
      await gate.promise;
    });
    const app = new App({
      config,
      logger: new InMemoryLoggerAdapter(),
      transports: [first.definition, { ...last.definition, name: "last" }],
    });
    const started = app.listen(0);
    try {
      await Promise.race([entered.promise, started]);
      expect(await app.ready()).toBe(false);
      expect(app.port).toBeUndefined();
      await expect(first.hosts[0]!.dispatch("read", "x")).rejects.toMatchObject(
        { code: "unavailable" },
      );
      gate.resolve();
      await started;
      expect(await app.ready()).toBe(true);
    } finally {
      gate.resolve();
      await app.stop();
    }
  });

  it("rejects startup with a fatal cause while the adapter still owns work", async () => {
    const gate = Promise.withResolvers<void>();
    const failure = new Error("listener failed");
    const { definition, hosts, events } = fixture(undefined, async (host) => {
      host.fatal(failure);
      await gate.promise;
    });
    const app = new App({
      config,
      startupTimeoutMs: 500,
      transports: [definition],
    });
    try {
      await expect(app.start()).rejects.toBe(failure);
      expect(hosts[0]!.signal.aborted).toBe(true);
      expect(app.hasPendingWork()).toBe(true);
      expect(events).toEqual(["start", "memory", "withdraw"]);
    } finally {
      gate.resolve();
      await app.stop();
    }
    expect(events.slice(-2)).toEqual(["close", "stop"]);
  });

  it.each(["fatal", "timeout"])(
    "reports late rollback once at stop after a startup %s",
    async (trigger) => {
      const entered = Promise.withResolvers<TransportHost>();
      const gate = Promise.withResolvers<void>();
      const fatal = new Error("listener failed");
      const rollback = new Error("late close");
      let firstClose = true;
      const { definition, events } = fixture(
        undefined,
        async (host) => {
          entered.resolve(host);
          await gate.promise;
        },
        () => false,
        () => {
          if (!firstClose) return;
          firstClose = false;
          throw rollback;
        },
      );
      const app = new App({
        config,
        startupTimeoutMs: 100,
        transports: [definition],
      });
      try {
        const startup = app.start();
        const host = await entered.promise;
        if (trigger === "fatal") {
          host.fatal(fatal);
          await expect(startup).rejects.toBe(fatal);
        } else {
          await expect(startup).rejects.toThrow(/startup deadline/);
          gate.resolve();
          await vi.waitFor(() => expect(app.hasPendingWork()).toBe(false));
        }
        const stopping = app.stop();
        expect(app.stop()).toBe(stopping);
        gate.resolve();
        await expect(stopping).rejects.toMatchObject({
          errors: [host.signal.reason, rollback],
        });
        expect(events).toEqual(["start", "memory", "withdraw", "close", "stop"]);
        expect(app.hasPendingWork()).toBe(false);
        await app.stop();
        await app.start();
        expect(await app.ready()).toBe(true);
      } finally {
        gate.resolve();
        await app.stop();
      }
    },
  );

  it("preserves both late rollback and retry failures while releasing services", async () => {
    const fatal = new Error("fatal");
    const rollback = new Error("rollback");
    const retry = new Error("retry");
    const gate = Promise.withResolvers<void>();
    let attempts = 0;
    const { definition, events } = fixture(
      undefined,
      async (host) => {
        host.fatal(fatal);
        await gate.promise;
      },
      () => attempts === 1,
      () => {
        throw ++attempts === 1 ? rollback : retry;
      },
    );
    const app = new App({ config, transports: [definition] });
    try {
      await expect(app.start()).rejects.toBe(fatal);
      gate.resolve();
      await expect(app.stop()).rejects.toMatchObject({
        errors: [
          expect.objectContaining({ errors: [fatal, rollback] }),
          expect.objectContaining({ errors: [retry] }),
        ],
      });
      expect(events.slice(-3)).toEqual(["close", "close", "stop"]);
      expect(app.hasPendingWork()).toBe(false);
    } finally {
      gate.resolve();
      await app.stop();
    }
  });

  it("retains services when rollback leaves an adapter pending until stop", async () => {
    let pending = true;
    const failure = new Error("open failed");
    const { definition, events } = fixture(
      undefined,
      async () => {
        throw failure;
      },
      () => pending,
    );
    const app = new App({ config, transports: [definition] });
    try {
      await expect(app.start()).rejects.toMatchObject({ cause: failure });
      expect(app.hasPendingWork()).toBe(true);
      expect(events).toEqual(["start", "memory", "withdraw", "close"]);
      await expect(app.start()).rejects.toThrow(/retry/);
    } finally {
      pending = false;
      await app.stop();
    }
    expect(events.slice(-2)).toEqual(["close", "stop"]);
    expect(app.hasPendingWork()).toBe(false);
  });

  it("withdraws the whole application and logs only one sanitized fatal event", async () => {
    const logger = new InMemoryLoggerAdapter();
    const { definition, hosts, events, stopped } = fixture();
    const app = new App({ config, logger, transports: [definition] });
    await app.start();
    const host = hosts[0]!;
    host.fatal(new Error("private payload"));
    host.fatal(new Error("second failure"));
    expect(host.signal.aborted).toBe(true);
    expect(await app.ready()).toBe(false);
    await expect(app.fetch(ready())).rejects.toThrow(/running/);
    await stopped;
    await app.stop();
    expect(events).toEqual(["start", "memory", "withdraw", "close", "stop"]);
    expect(
      logger.entries.filter((entry) => entry.level === "error"),
    ).toHaveLength(1);
    expect(JSON.stringify(logger.entries)).not.toContain("private payload");
  });
});
