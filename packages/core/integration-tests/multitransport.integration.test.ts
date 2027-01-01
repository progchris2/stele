import { describe, expect, it, vi } from "vitest";
import {
  Application,
  ConfigService,
  Controller,
  type HttpContext,
  InMemoryLoggerAdapter,
  operation,
  type OperationContext,
  OperationHandler,
  Probe,
  RouteGroup,
  type Router,
  Service,
  type TransportHost,
} from "../index";
import { hostname, listener } from "./fixtures/transport-listener";

class App extends Application {}

const options = {
  config: new ConfigService({ HOST: hostname, PORT: "0" }),
  logger: new InMemoryLoggerAdapter(),
  httpListen: false,
};

const url = (port: number, input = "") => `http://${hostname}:${port}/${input}`;

async function checkReleased(port: number) {
  const probe = Bun.serve({
    hostname,
    port,
    fetch: () => new Response(null),
  });
  await probe.stop(true);
}

function delayedAdapter(failure?: "open" | "close") {
  const entered = Promise.withResolvers<TransportHost>();
  const finish = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const error = new DOMException("adapter failure", "AbortError");
  const adapter = listener("delayed", {
    async beforeOpen(host) {
      entered.resolve(host);
      await finish.promise;
      if (failure === "open") throw error;
    },
    afterClose() {
      closed.resolve();
      if (failure === "close") throw error;
    },
  });
  return {
    ...adapter,
    entered: entered.promise,
    finish: finish.resolve,
    closed: closed.promise,
    error,
  };
}

function workload(shutdownTimeoutMs = 2_000) {
  const started = Promise.withResolvers<OperationContext>();
  const finish = Promise.withResolvers<void>();
  const producer = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const stops: string[] = [];
  let healthy = true;

  class Store extends Service {
    read(value: string) {
      return value;
    }
    override async stop() {
      stops.push("store");
      stopped.resolve();
    }
  }

  class Read extends OperationHandler<string, string> {
    static readonly inject = [Store];
    constructor(private readonly store: Store) {
      super();
    }
    async handle(input: string, context: OperationContext) {
      if (input === "hold") {
        started.resolve(context);
        await finish.promise;
      }
      return this.store.read(input);
    }
    override async stop() {
      stops.push("read");
    }
  }

  class Stream extends Controller {
    static readonly inject = [Store];
    constructor(private readonly store: Store) {
      super();
    }
    stream(ctx: HttpContext) {
      return ctx.track(new Response(this.store.read("body")), producer.promise);
    }
  }
  class Routes extends RouteGroup {
    register(router: Router) {
      router.get("/", Stream, "stream");
    }
  }
  class Health extends Probe {
    check() {
      return healthy;
    }
  }
  class Worker extends Application {
    override readonly groups = [Routes];
    override readonly probes = [Health];
  }

  const binding = operation({
    name: "read",
    handler: Read,
    parse: String,
    access: "public",
  });
  const first = listener("first", { operations: [binding] });
  const second = listener("second", { operations: [binding] });
  const app = new Worker({
    ...options,
    httpListen: true,
    probeCacheMs: 0,
    shutdownTimeoutMs,
    transports: [first.definition, second.definition],
  });
  const ports: number[] = [];
  async function listen() {
    await app.listen(0);
    ports.push(app.port!);
  }
  async function cleanup() {
    finish.resolve();
    producer.resolve();
    const runs = [...first.runs, ...second.runs];
    try {
      await app.stop();
      for (const port of [...ports, ...runs.map((run) => run.port)])
        await checkReleased(port);
    } finally {
      await Promise.all(runs.map((run) => run.close()));
    }
  }
  return {
    app,
    listen,
    cleanup,
    first,
    second,
    stops,
    stopped: stopped.promise,
    started: started.promise,
    finish: finish.resolve,
    producer: producer.resolve,
    health(value: boolean) {
      healthy = value;
    },
  };
}

describe("multitransport lifecycle", () => {
  it("releases the first listener when the second port is occupied", async () => {
    const owner = Bun.serve({
      hostname,
      port: 0,
      fetch: () => new Response("owner"),
    });
    const port = owner.port!;
    const first = listener("first");
    const second = listener("second", { port });
    const app = new App({
      ...options,
      transports: [first.definition, second.definition],
    });
    try {
      await expect(app.listen()).rejects.toMatchObject({ code: "EADDRINUSE" });
      expect(first.runs).toHaveLength(1);
      await checkReleased(first.runs[0]!.port);
      expect(await (await fetch(url(port))).text()).toBe("owner");
      expect(app.hasPendingWork()).toBe(false);
    } finally {
      try {
        await app.stop();
      } finally {
        await Promise.all([
          owner.stop(true),
          ...[...first.runs, ...second.runs].map((run) => run.close()),
        ]);
        await checkReleased(port);
      }
    }
  });

  it("resolves startup when stop withdraws a starting service", async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    class Slow extends Service {
      override start() {
        entered.resolve();
        return finish.promise;
      }
    }
    class Worker extends Application {
      override readonly services = [Slow];
    }
    const app = new Worker(options);
    const started = app.start();
    try {
      await entered.promise;
      const stopping = app.stop();
      finish.resolve();
      await Promise.all([started, stopping]);
      expect(await app.ready()).toBe(false);
      expect(app.hasPendingWork()).toBe(false);
    } finally {
      finish.resolve();
      await app.stop();
    }
  });

  it("resolves startup when stop withdraws an opening adapter", async () => {
    const adapter = delayedAdapter();
    const app = new App({ ...options, transports: [adapter.definition] });
    const started = app.start();
    try {
      const host = await adapter.entered;
      const stopping = app.stop();
      expect(host.signal.aborted).toBe(true);
      adapter.finish();
      await Promise.all([started, stopping, adapter.closed]);
      expect(await app.ready()).toBe(false);
      expect(app.hasPendingWork()).toBe(false);
    } finally {
      adapter.finish();
      await app.stop();
    }
  });

  it.each(["open", "close"] as const)(
    "preserves real %s failures during startup withdrawal",
    async (stage) => {
      const adapter = delayedAdapter(stage);
      const app = new App({ ...options, transports: [adapter.definition] });
      const started = app.start();
      try {
        await adapter.entered;
        const stopping = app.stop();
        adapter.finish();
        if (stage === "open") await expect(started).rejects.toBe(adapter.error);
        else
          await expect(started).rejects.toMatchObject({
            errors: expect.arrayContaining([adapter.error]),
          });
        await stopping;
      } finally {
        adapter.finish();
        await app.stop();
      }
    },
  );

  it("withdraws globally on fatal listener loss", async () => {
    const work = workload();
    const { app, first, second } = work;
    try {
      await work.listen();
      const lost = first.runs[0]!;
      const other = second.runs[0]!;
      const pending = other.host.dispatch("read", "hold");
      const context = await work.started;
      await lost.close();
      lost.host.fatal(new Error("lost listener"));
      expect(await app.ready()).toBe(false);
      expect(context.draining.aborted).toBe(true);
      await expect(app.fetch(new Request("http://localhost/"))).rejects.toThrow(
        /running/,
      );
      await expect(other.host.dispatch("read", "new")).rejects.toMatchObject({
        code: "unavailable",
      });
      expect((await fetch(url(other.port, "new"))).status).toBe(503);
      expect(work.stops).toEqual([]);
      work.finish();
      await expect(pending).resolves.toBe("hold");
      await work.stopped;
      await app.stop();
      expect(work.stops).toEqual(["read", "store"]);
    } finally {
      await work.cleanup();
    }
  });

  it("ignores stale fatal callbacks", async () => {
    const work = workload();
    try {
      await work.listen();
      const previous = work.first.runs[0]!;
      await work.app.stop();
      await work.listen();
      previous.host.fatal(new Error("stale"));
      expect(await work.app.ready()).toBe(true);
      const current = work.first.runs[1]!;
      expect(await (await fetch(url(current.port, "ok"))).text()).toBe("ok");
      expect(work.stops).toEqual(["read", "store"]);
    } finally {
      await work.cleanup();
    }
  });

  it("survives a client disconnect and a transient probe failure", async () => {
    const work = workload();
    try {
      await work.listen();
      const { port } = work.first.runs[0]!;
      const client = new AbortController();
      const disconnected = fetch(url(port, "hold"), { signal: client.signal });
      const context = await work.started;
      const aborted = Promise.withResolvers<void>();
      context.signal.addEventListener("abort", () => aborted.resolve(), {
        once: true,
      });
      client.abort();
      await expect(disconnected).rejects.toMatchObject({ name: "AbortError" });
      await aborted.promise;
      expect(context.draining.aborted).toBe(false);
      work.finish();
      work.health(false);
      expect(await work.app.ready()).toBe(false);
      work.health(true);
      expect(await work.app.ready()).toBe(true);
      expect(await (await fetch(url(port, "again"))).text()).toBe("again");
      expect(work.stops).toEqual([]);
    } finally {
      await work.cleanup();
    }
  });

  it.each(["operation", "HTTP"])(
    "retains dependencies until a second stop (%s settles first)",
    async (firstToSettle) => {
      const work = workload(50);
      const { app } = work;
      try {
        await work.listen();
        const listener = work.first.runs[0]!;
        const pending = listener.host.dispatch("read", "hold");
        const context = await work.started;
        expect(await (await fetch(url(app.port!))).text()).toBe("body");
        const cancelled = expect(pending).rejects.toMatchObject({
          code: "cancelled",
        });
        const first = app.stop();
        const concurrent = app.stop();
        await Promise.all([
          cancelled,
          expect(first).rejects.toThrow(/drain/),
          expect(concurrent).rejects.toThrow(/drain/),
        ]);
        expect(context.signal.aborted).toBe(true);
        expect(app.hasPendingWork()).toBe(true);
        await expect(app.listen(0)).rejects.toThrow(/retry/);
        expect(work.stops).toEqual([]);

        if (firstToSettle === "operation") {
          work.finish();
          await listener.closed;
          expect(app.metrics).toContain("stele_http_active 1");
        } else {
          work.producer();
          await vi.waitFor(() =>
            expect(app.metrics).toContain("stele_http_active 0"),
          );
        }
        expect(app.hasPendingWork()).toBe(true);
        expect(work.stops).toEqual([]);
        work.finish();
        work.producer();
        await vi.waitFor(() => expect(app.hasPendingWork()).toBe(false));
        await Promise.all([app.stop(), app.stop()]);
        expect(work.stops).toEqual(["read", "store"]);
        expect(app.hasPendingWork()).toBe(false);
      } finally {
        await work.cleanup();
      }
    },
  );

  it("rolls back a late acquisition after the startup deadline without admitting traffic", async () => {
    const first = listener("first");
    const entered = Promise.withResolvers<TransportHost>();
    const acquire = Promise.withResolvers<void>();
    const bound = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let calls = 0;
    class Read extends OperationHandler<string, string> {
      async handle(input: string) {
        calls++;
        return input;
      }
    }
    const adapter = listener("late", {
      operations: [
        operation({
          name: "read",
          handler: Read,
          parse: String,
          access: "public",
        }),
      ],
      async beforeOpen(host) {
        entered.resolve(host);
        await acquire.promise;
      },
      async afterBind() {
        bound.resolve();
        await finish.promise;
      },
    });
    const app = new App({
      ...options,
      transports: [first.definition, adapter.definition],
      startupTimeoutMs: 50,
    });
    try {
      const startup = app.listen();
      const host = await entered.promise;
      await expect(startup).rejects.toThrow(/startup deadline/);
      expect(app.hasPendingWork()).toBe(true);
      expect(await app.ready()).toBe(false);
      expect(host.signal.aborted).toBe(true);
      const run = first.runs[0]!;
      expect((await fetch(url(run.port))).status).toBe(503);
      acquire.resolve();
      await Promise.race([bound.promise, run.closed]);
      expect(adapter.runs).toHaveLength(1);
      const late = adapter.runs[0]!;
      expect((await fetch(url(late.port, "late"))).status).toBe(503);
      expect(calls).toBe(0);
      finish.resolve();
      await late.closed;
      await checkReleased(late.port);
      await run.closed;
      await expect(host.dispatch("read", "late")).rejects.toMatchObject({
        code: "unavailable",
      });
      await checkReleased(run.port);
      await app.stop();
      expect(app.hasPendingWork()).toBe(false);
    } finally {
      acquire.resolve();
      finish.resolve();
      try {
        await app.stop();
      } finally {
        await Promise.all(
          [...first.runs, ...adapter.runs].map((run) => run.close()),
        );
      }
    }
  });
});
