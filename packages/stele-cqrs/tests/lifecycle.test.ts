import { expect, it } from "vitest";
import {
  Application,
  HttpContext,
  InMemoryLoggerAdapter,
  OperationHandler,
  Service,
  Token,
  factory,
  type OperationContext,
  type TransportDefinition,
  type TransportInstance,
} from "stele-core";
import { command, cqrs, query } from "stele-cqrs";

class App extends Application {}
class Echo extends OperationHandler<string, string> {
  async handle(input: string) {
    return input;
  }
}
const spec = {
  name: "echo",
  parseInput: String,
  parseOutput: String,
  handler: Echo,
  access: "public" as const,
};
const read = query(spec);
function application(...transports: TransportDefinition[]) {
  return new App({ transports, logger: new InMemoryLoggerAdapter() });
}

it("retains a cancelled handler until cleanup", async () => {
  const started = Promise.withResolvers<OperationContext>();
  const resume = Promise.withResolvers<void>();
  const cleaning = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let released = 0;
  const stores = new Set<Store>();
  class Store extends Service {
    stops = 0;
    override async stop() {
      this.stops++;
    }
  }
  const scope = new Token<object>("scope");
  class Slow extends OperationHandler<string, string> {
    static inject = [Store, scope] as const;
    constructor(
      readonly store: Store,
      readonly request: object,
    ) {
      super();
    }
    async handle(input: string, ctx: OperationContext) {
      stores.add(this.store);
      started.resolve(ctx);
      await resume.promise;
      return input;
    }
    override async stop() {
      cleaning.resolve();
      await finish.promise;
      released++;
    }
  }
  const write = command({ ...spec, handler: Slow });
  const { bus, transport } = cqrs({ messages: [write], maxInFlight: 1 });
  class Shop extends App {
    override readonly providers = [factory(scope, () => ({})).request()];
  }
  const app = new Shop({
    transports: [transport],
    logger: new InMemoryLoggerAdapter(),
    shutdownTimeoutMs: 40,
  });
  const other = new Shop({
    transports: [transport],
    logger: new InMemoryLoggerAdapter(),
  });
  const controller = new AbortController();
  const run = () => bus.execute(write, "next");
  const unavailable = { code: "unavailable" };
  await expect(run()).rejects.toMatchObject(unavailable);
  await app.start();
  try {
    const work = bus.execute(write, "first", { signal: controller.signal });
    const ctx = await started.promise;
    controller.abort();
    await expect(work).rejects.toMatchObject({ code: "cancelled" });
    expect(ctx.signal.aborted).toBe(true);
    await expect(run()).rejects.toMatchObject({ code: "overloaded" });
    resume.resolve();
    await cleaning.promise;
    await expect(run()).rejects.toMatchObject({ code: "overloaded" });
    expect(app.metrics).toContain('stele_operation_active{transport="cqrs"} 1');
    const stopping = app.stop();
    await expect(run()).rejects.toMatchObject(unavailable);
    expect(ctx.draining.aborted).toBe(true);
    await expect(stopping).rejects.toThrow(/pending/);
    await expect(other.start()).rejects.toThrow(/already in use/);
    expect(released).toBe(0);
    expect([...stores].map((s) => s.stops)).toEqual([0]);
    finish.resolve();
    await app.stop();
    expect(released).toBe(1);
    expect([...stores].map((s) => s.stops)).toEqual([1]);
    expect(app.hasPendingWork()).toBe(false);
    expect(app.metrics).toContain('stele_operation_active{transport="cqrs"} 0');
    await expect(run()).rejects.toMatchObject(unavailable);
    await app.start();
    expect(await run()).toBe("next");
  } finally {
    resume.resolve();
    finish.resolve();
    await app.stop();
    await other.stop();
  }
  expect(released).toBe(2);
  expect([...stores].map((s) => s.stops)).toEqual([1, 1]);
});

it("isolates applications and rejects sharing an active definition", async () => {
  const one = cqrs({ messages: [read] });
  const two = cqrs({ messages: [read] });
  const first = application(one.transport);
  const second = application(two.transport);
  const competing = application(one.transport);
  await first.start();
  try {
    await second.start();
    await expect(competing.start()).rejects.toThrow(/already in use/);
    expect(await one.bus.ask(read, "first")).toBe("first");
    await first.stop();
    await expect(one.bus.ask(read, "x")).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(await two.bus.ask(read, "second")).toBe("second");
    await competing.start();
    expect(await one.bus.ask(read, "new owner")).toBe("new owner");
  } finally {
    await Promise.all([first.stop(), second.stop(), competing.stop()]);
  }
});

it("checks admission before resolving sessions and rolls back a failed opening", async () => {
  let resolutions = 0;
  const { bus, transport } = cqrs({
    messages: [read],
    resolveSession() {
      resolutions++;
      return undefined;
    },
  });
  const run = () => bus.ask(read, "x", { credential: "token" });
  const failure: TransportDefinition = {
    ...transport,
    name: "later",
    operations: [],
    create() {
      return {
        async open() {
          await expect(run()).rejects.toMatchObject({ code: "unavailable" });
          throw new Error("later failed");
        },
        withdraw() {},
        async close() {},
        hasPendingWork: () => false,
      };
    },
  };
  const failed = application(transport, failure);
  await expect(failed.start()).rejects.toThrow("later failed");
  await failed.stop();
  await expect(run()).rejects.toMatchObject({ code: "unavailable" });
  expect(resolutions).toBe(0);
  const next = application(transport);
  await next.start();
  try {
    await expect(run()).rejects.toMatchObject({ code: "denied" });
    expect(resolutions).toBe(1);
  } finally {
    await next.stop();
  }
});

it("ignores stale withdrawal and close after restart", async () => {
  const { bus, transport } = cqrs({ messages: [read] });
  let previous: TransportInstance | undefined;
  const app = application({
    ...transport,
    create(host) {
      const instance = transport.create(host);
      previous ??= instance;
      return instance;
    },
  });
  await app.start();
  await app.stop();
  await app.start();
  try {
    previous!.withdraw();
    await previous!.close();
    expect(await bus.ask(read, "new")).toBe("new");
  } finally {
    await app.stop();
  }
});

it("preserves HTTP routes and rejects duplicate catalogues or HTTP dependencies", async () => {
  const { transport } = cqrs({ messages: [read] });
  const routes = (await application().inspect()).routes;
  const app = application(transport);
  expect((await app.inspect()).routes).toEqual(routes);
  await app.start();
  try {
    expect(app.port).toBeUndefined();
  } finally {
    await app.stop();
  }
  const second = cqrs({ messages: [read] });
  await expect(
    application(transport, second.transport).inspect(),
  ).rejects.toThrow(/Duplicate transport/);
  class Invalid extends Echo {
    static inject = [HttpContext] as const;
    constructor(readonly ctx: HttpContext) {
      super();
    }
  }
  const invalid = cqrs({ messages: [query({ ...spec, handler: Invalid })] });
  await expect(application(invalid.transport).inspect()).rejects.toThrow(
    /HttpContext/,
  );
});
