import { expect, it } from "vitest";
import {
  ConfigService,
  factory,
  HttpContext,
  Metrics,
  operation,
  OperationError,
  OperationHandler,
  OperationPolicy,
  Service,
  StreamHandler,
  streamOperation,
  Token,
  type OperationBinding,
  type OperationContext,
  type OperationStream,
} from "../index";
import { Injection } from "../application/injection";
import { OperationDispatcher } from "../application/operation-dispatch";
import { compileTransports } from "../application/transport-registry";
import { Router } from "../router/router";

const principal = { tenant: "north", subject: "user" };
const local = new Token<Service>("local");
class Read extends OperationHandler<number, number> {
  async handle(n: number) {
    return n;
  }
}
const read = operation({
  name: "read",
  handler: Read,
  parse: Number,
  access: "public",
});

function compile(...operations: OperationBinding[]) {
  const { definitions } = compileTransports(
    [
      {
        name: "test",
        manifest: { name: "test", version: "1.0.0", coreRange: "*" },
        endpoint: { kind: "local" },
        maxInFlight: 1,
        operations,
        create() {
          throw new Error("unexpected adapter");
        },
      },
    ],
    new Router(),
  );
  class Local extends Service {}
  const graph = new Injection(
    new ConfigService(),
    [],
    [factory(local, () => new Local()).request()],
  );
  const metrics = new Metrics();
  const dispatcher = new OperationDispatcher(definitions[0]!, graph, metrics);
  return { dispatcher, metrics };
}

async function* values(...items: unknown[]) {
  yield* items;
}

it("keeps scope through the last write", async () => {
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const outputs: unknown[] = [];
  const events: string[] = [];
  class Watch extends StreamHandler<number, number> {
    static inject = [local] as const;
    override async start() {
      events.push("start");
    }
    async handle(call: OperationStream<number, number>) {
      for await (const n of call.input) {
        if (n === 1) await call.send(n);
        else void call.send(n); // Even a detached last write still owns the scope.
      }
    }
    override async stop() {
      events.push("stop");
    }
  }
  const { dispatcher } = compile(
    read,
    streamOperation({
      name: "watch",
      handler: Watch,
      parse: Number,
      access: "public",
    }),
  );
  const work = dispatcher.dispatchStream("watch", {
    input: values("1", "2"),
    async send(n) {
      outputs.push(n);
      if (n === 2) {
        writing.resolve();
        await release.promise;
        events.push("written");
      }
    },
  });
  await writing.promise;
  await expect(dispatcher.dispatch("read", 1)).rejects.toMatchObject({
    code: "overloaded",
  });
  expect(events).toEqual(["start"]);
  release.resolve();
  await work;
  expect(outputs).toEqual([1, 2]);
  expect(events).toEqual(["start", "written", "stop"]);
  await expect(dispatcher.dispatch("read", 3)).resolves.toBe(3);
});

it("retains a cancelled stream until cleanup", async () => {
  const writing = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  const cleaning = Promise.withResolvers<void>();
  const cleaned = Promise.withResolvers<void>();
  const aborted = new AbortController();
  let stops = 0;
  let call!: OperationStream<number, number>;
  class Watch extends StreamHandler<number, number> {
    static inject = [local] as const;
    async handle(io: OperationStream<number, number>) {
      call = io;
      for await (const n of io.input) await io.send(n);
    }
    override async stop() {
      stops++;
      cleaning.resolve();
      await cleaned.promise;
    }
  }
  const { dispatcher, metrics } = compile(
    read,
    streamOperation({
      name: "watch",
      handler: Watch,
      parse: Number,
      access: "public",
    }),
  );
  const work = dispatcher.dispatchStream(
    "watch",
    {
      input: values(1),
      async send() {
        writing.resolve();
        await written.promise;
      },
    },
    { signal: aborted.signal },
  );
  await writing.promise;
  aborted.abort(new Error("secret"));
  await expect(work).rejects.toMatchObject({ code: "cancelled" });
  expect(stops).toBe(0);
  await expect(dispatcher.dispatch("read", 1)).rejects.toMatchObject({
    code: "overloaded",
  });
  written.resolve();
  await cleaning.promise;
  await expect(dispatcher.dispatch("read", 1)).rejects.toMatchObject({
    code: "overloaded",
  });
  expect(metrics.render()).toContain(
    'stele_operation_active{transport="test"} 1',
  );
  cleaned.resolve();
  await dispatcher.settled();
  expect(stops).toBe(1);
  expect(dispatcher.hasPendingWork()).toBe(false);
  expect(metrics.render()).toContain(
    'stele_operation_duration_seconds_count{transport="test",outcome="cancelled"} 1',
  );
  await expect(call.send(3)).rejects.toMatchObject({ code: "cancelled" });
});

it("interrupts a blocked read, closes its source once and keeps the slot until both settle", async () => {
  const reading = Promise.withResolvers<void>();
  const next = Promise.withResolvers<IteratorResult<number>>();
  const returning = Promise.withResolvers<void>();
  const returned = Promise.withResolvers<void>();
  const left = Promise.withResolvers<void>();
  const abort = new AbortController();
  const events: string[] = [];
  class Watch extends StreamHandler<number, number> {
    static inject = [local] as const;
    async handle(call: OperationStream<number, number>) {
      try {
        for await (const n of call.input) await call.send(n);
      } finally {
        left.resolve();
      }
    }
    override async stop() {
      events.push("stop");
    }
  }
  const { dispatcher } = compile(
    read,
    streamOperation({
      name: "watch",
      handler: Watch,
      parse: Number,
      access: "public",
    }),
  );
  const work = dispatcher.dispatchStream(
    "watch",
    {
      input: {
        [Symbol.asyncIterator]() {
          return {
            next() {
              reading.resolve();
              return next.promise;
            },
            async return() {
              events.push("return");
              returning.resolve();
              await returned.promise;
              return { done: true, value: undefined };
            },
          };
        },
      },
      async send() {
        events.push("write");
      },
    },
    { signal: abort.signal },
  );
  await reading.promise;
  abort.abort();
  await expect(work).rejects.toMatchObject({ code: "cancelled" });
  await Promise.all([returning.promise, left.promise]);
  expect(events).toEqual(["return"]);
  returned.resolve();
  await expect(dispatcher.dispatch("read", 1)).rejects.toMatchObject({
    code: "overloaded",
  });
  next.resolve({ done: false, value: 42 });
  await dispatcher.settled();
  expect(events).toEqual(["return", "stop"]);
});

it("keeps a non-cooperative handler and a closing producer scoped through shutdown", async () => {
  const started = Promise.withResolvers<OperationContext>();
  const release = Promise.withResolvers<void>();
  const closing = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const events: string[] = [];
  async function* input() {
    try {
      yield 1;
    } finally {
      closing.resolve();
      await closed.promise;
      events.push("closed");
    }
  }
  class Watch extends StreamHandler<number, number> {
    static inject = [local] as const;
    async handle(call: OperationStream<number, number>, ctx: OperationContext) {
      await call.input[Symbol.asyncIterator]().next();
      started.resolve(ctx);
      await release.promise;
      events.push("done");
    }
    override async stop() {
      events.push("stop");
    }
  }
  const { dispatcher } = compile(
    streamOperation({
      name: "watch",
      handler: Watch,
      parse: Number,
      access: "public",
    }),
  );
  const work = dispatcher.dispatchStream("watch", {
    input: input(),
    async send() {},
  });
  const ctx = await started.promise;
  dispatcher.withdraw();
  expect(ctx.draining.aborted).toBe(true);
  await expect(
    dispatcher.dispatchStream("watch", { input: values(), async send() {} }),
  ).rejects.toMatchObject({ code: "unavailable" });
  dispatcher.abort(new Error("shutdown"));
  await expect(work).rejects.toMatchObject({ code: "cancelled" });
  await closing.promise;
  expect(dispatcher.hasPendingWork()).toBe(true);
  closed.resolve();
  await closed.promise;
  expect(events).toEqual(["closed"]);
  expect(dispatcher.hasPendingWork()).toBe(true);
  release.resolve();
  await dispatcher.settled();
  expect(events).toEqual(["closed", "done", "stop"]);
});

it("rejects both dispatch mismatches before parsing, inspecting IO or running user code", async () => {
  let effects = 0;
  class Watch extends StreamHandler<number, number> {
    async handle() {
      effects++;
    }
  }
  class Action extends OperationHandler<number, number> {
    async handle() {
      return ++effects;
    }
  }
  const parse = () => ++effects;
  const watch = streamOperation({
    name: "watch",
    parse,
    handler: Watch,
    access: "public",
  });
  const unary = operation({
    name: "action",
    parse,
    handler: Action,
    access: "public",
  });
  const { dispatcher } = compile(unary, watch);
  const io = {
    get input() {
      effects++;
      return values(1);
    },
    async send() {
      effects++;
    },
  };
  await expect(dispatcher.dispatch("watch", 1)).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(dispatcher.dispatchStream("action", io)).rejects.toMatchObject({
    code: "invalid",
  });
  expect(effects).toBe(0);
  expect(dispatcher.hasPendingWork()).toBe(false);
  expect(watch.stream).toBe(true);
  expect(() => compile({ ...watch })).toThrow();
  expect(() =>
    compile(
      watch,
      operation({ name: "watch", parse, handler: Action, access: "public" }),
    ),
  ).toThrow(/Duplicate/);
});

it("requires both policies, validates handler kinds and rejects HTTP-only dependencies", () => {
  class Watch extends StreamHandler<number, number> {
    async handle() {}
  }
  class Open extends OperationPolicy<void> {
    async allows() {
      return true;
    }
  }
  class Message extends OperationPolicy<number> {
    static inject = [HttpContext] as const;
    async allows() {
      return true;
    }
  }
  const spec = { name: "watch", parse: Number, handler: Watch };
  for (const access of [
    undefined,
    Open,
    {},
    { open: Open },
    { message: Message },
    { open: Watch, message: Message },
  ])
    expect(() =>
      compile(streamOperation({ ...spec, access: access as never })),
    ).toThrow(/access/);
  expect(() =>
    compile(
      streamOperation({ ...spec, access: { open: Open, message: Message } }),
    ),
  ).toThrow(/HttpContext/);
  expect(() =>
    compile(
      streamOperation({ ...spec, handler: Read as never, access: "public" }),
    ),
  ).toThrow(/handler/);
  expect(() =>
    compile(operation({ ...spec, handler: Watch as never, access: "public" })),
  ).toThrow(/handler/);
});

it.each(["denied", "invalid"] as const)(
  "closes the producer on %s and rejects further writes even if the handler catches the error",
  async (code) => {
    const events: string[] = [];
    async function* input() {
      try {
        yield "1";
        yield code === "denied" ? "2" : "bad";
        yield "3";
      } finally {
        events.push("closed");
      }
    }
    class Open extends OperationPolicy<void> {
      async allows(value: void) {
        events.push("open:" + String(value));
        return true;
      }
    }
    class Message extends OperationPolicy<number> {
      async allows(value: number) {
        events.push("check:" + value);
        if (value === 2) throw new Error("secret");
        return true;
      }
    }
    class Watch extends StreamHandler<number, number> {
      async handle(call: OperationStream<number, number>) {
        events.push("handle");
        try {
          for await (const n of call.input) await call.send(n);
        } catch (error) {
          if (error instanceof OperationError)
            Object.assign(error, { code: "secret" });
          await call.send(9).catch(() => {});
        }
      }
    }
    const { dispatcher } = compile(
      streamOperation({
        name: "watch",
        handler: Watch,
        parse(raw) {
          if (raw === "bad") throw new Error("secret");
          return Number(raw);
        },
        access: { open: Open, message: Message },
      }),
    );
    const io = {
      input: input(),
      async send(n: unknown) {
        events.push("write:" + n);
      },
    };
    await expect(
      dispatcher.dispatchStream("watch", io, { principal }),
    ).rejects.toMatchObject({ code });
    expect(events).toEqual([
      "open:undefined",
      "handle",
      "check:1",
      "write:1",
      ...(code === "denied" ? ["check:2"] : []),
      "closed",
    ]);
  },
);

it("opens only with a valid principal and a successful open policy, then gates writes on resource access", async () => {
  const events: string[] = [];
  class Open extends OperationPolicy<void> {
    async allows(_: void, ctx: OperationContext) {
      events.push("open");
      return ctx.principal?.tenant === "north";
    }
  }
  class Message extends OperationPolicy<number> {
    async allows() {
      events.push("check");
      return false;
    }
  }
  class Watch extends StreamHandler<number, number> {
    async handle(call: OperationStream<number, number>) {
      events.push("handle");
      await call.send(42);
    }
  }
  const { dispatcher } = compile(
    streamOperation({
      name: "watch",
      handler: Watch,
      parse: Number,
      access: { open: Open, message: Message },
    }),
  );
  const io = {
    input: values(1),
    async send() {
      events.push("write");
    },
  };
  await expect(dispatcher.dispatchStream("watch", io)).rejects.toMatchObject({
    code: "denied",
  });
  await expect(
    dispatcher.dispatchStream("watch", io, {
      principal: { ...principal, tenant: "south" },
    }),
  ).rejects.toMatchObject({ code: "denied" });
  await expect(
    dispatcher.dispatchStream("watch", io, { principal }),
  ).rejects.toMatchObject({ code: "denied" });
  expect(events).toEqual(["open", "open", "handle"]);
});

it("copies each business value, closes on break and disables escaped calls", async () => {
  const raw = { bytes: new Uint8Array(new SharedArrayBuffer(1)) };
  let escaped!: OperationStream<typeof raw, typeof raw>;
  let closed = 0;
  async function* input() {
    try {
      yield raw;
    } finally {
      closed++;
    }
  }
  class Watch extends StreamHandler<typeof raw, typeof raw> {
    async handle(call: OperationStream<typeof raw, typeof raw>) {
      escaped = call;
      for await (const item of call.input) {
        item.bytes[0] = 1;
        await call.send(item);
        item.bytes[0] = 2;
        break;
      }
    }
  }
  const { dispatcher } = compile(
    streamOperation({
      name: "watch",
      handler: Watch,
      parse: (x) => x as typeof raw,
      access: "public",
    }),
  );
  const outputs: unknown[] = [];
  await dispatcher.dispatchStream("watch", {
    input: input(),
    async send(n) {
      outputs.push(n);
    },
  });
  await expect(escaped.send(raw)).rejects.toMatchObject({ code: "cancelled" });
  expect(closed).toBe(1);
  expect(outputs).toEqual([{ bytes: new Uint8Array([1]) }]);
  expect(raw.bytes[0]).toBe(0);
});

it.each(["overloaded", "internal"] as const)(
  "preserves only public handler error codes after partial output (%s)",
  async (code) => {
    class Watch extends StreamHandler<number, number> {
      async handle(call: OperationStream<number, number>) {
        for await (const n of call.input) {
          await call.send(n);
          const error = new OperationError(
            code === "overloaded" ? code : ("secret" as never),
          );
          throw Object.assign(error, { cause: new Error("secret") });
        }
      }
    }
    const { dispatcher } = compile(
      streamOperation({
        name: "watch",
        handler: Watch,
        parse: Number,
        access: "public",
      }),
    );
    const outputs: unknown[] = [];
    const error = await dispatcher
      .dispatchStream("watch", {
        input: values("1", "2"),
        async send(n) {
          outputs.push(n);
        },
      })
      .catch((e: unknown) => e);
    expect(outputs).toEqual([1]);
    expect(error).toBeInstanceOf(OperationError);
    expect(error).toMatchObject({ code });
    expect(error).not.toHaveProperty("cause");
    expect(JSON.stringify(error)).not.toContain("secret");
  },
);

it("keeps the message policy and the handler in one scope and rechecks cancellation before delivery", async () => {
  const authorizing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<boolean>();
  const controller = new AbortController();
  const services = new Set<Service>();
  let delivered = false;
  class Open extends OperationPolicy<void> {
    static inject = [local] as const;
    constructor(service: Service) {
      super();
      services.add(service);
    }
    async allows() {
      return true;
    }
  }
  class Message extends OperationPolicy<number> {
    static inject = [local] as const;
    constructor(service: Service) {
      super();
      services.add(service);
    }
    async allows() {
      authorizing.resolve();
      return release.promise;
    }
  }
  class Watch extends StreamHandler<number, number> {
    static inject = [local] as const;
    constructor(service: Service) {
      super();
      services.add(service);
    }
    async handle(call: OperationStream<number, number>) {
      for await (const n of call.input) {
        delivered = true;
        await call.send(n);
      }
    }
  }
  const access = { open: Open, message: Message };
  const watch = streamOperation({
    name: "watch",
    handler: Watch,
    parse: Number,
    access,
  });
  access.message = undefined!;
  const { dispatcher } = compile(read, watch);
  const work = dispatcher.dispatchStream(
    "watch",
    { input: values(1), async send() {} },
    { principal, signal: controller.signal },
  );
  await authorizing.promise;
  controller.abort();
  await expect(work).rejects.toMatchObject({ code: "cancelled" });
  await expect(dispatcher.dispatch("read", 1)).rejects.toMatchObject({
    code: "overloaded",
  });
  release.resolve(true);
  await dispatcher.settled();
  expect(services.size).toBe(1);
  expect(delivered).toBe(false);
});

it("shares admission with a running unary operation and rejects invalid metadata before opening input", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  class Busy extends OperationHandler<number, void> {
    async handle() {
      entered.resolve();
      await release.promise;
    }
  }
  class Watch extends StreamHandler<number, number> {
    async handle() {
      events.push("handle");
    }
  }
  const { dispatcher } = compile(
    operation({ name: "busy", handler: Busy, parse: Number, access: "public" }),
    streamOperation({
      name: "watch",
      handler: Watch,
      parse: Number,
      access: "public",
    }),
  );
  const io = {
    get input() {
      events.push("input");
      return values(1);
    },
    async send() {},
  };
  const work = dispatcher.dispatch("busy", 1);
  await entered.promise;
  await expect(dispatcher.dispatchStream("watch", io)).rejects.toMatchObject({
    code: "overloaded",
  });
  release.resolve();
  await work;
  await expect(
    dispatcher.dispatchStream("watch", io, { deadlineMs: Date.now() - 1 }),
  ).rejects.toMatchObject({ code: "cancelled" });
  await expect(
    dispatcher.dispatchStream("watch", io, { commandId: "id" }),
  ).rejects.toMatchObject({ code: "denied" });
  await expect(
    dispatcher.dispatchStream("watch", io, { correlationId: "" }),
  ).rejects.toMatchObject({ code: "invalid" });
  expect(events).toEqual([]);
});

it("interrupts a break on cancellation while the producer still owns the scope", async () => {
  const closing = Promise.withResolvers<void>();
  const handlerLeft = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const abort = new AbortController();
  const events: string[] = [];
  async function* input() {
    try {
      yield 1;
    } finally {
      closing.resolve();
      await handlerLeft.promise;
      await release.promise;
      events.push("producer");
    }
  }
  class Watch extends StreamHandler<number, number> {
    static inject = [local] as const;
    async handle(call: OperationStream<number, number>) {
      try {
        for await (const n of call.input) {
          await call.send(n);
          break;
        }
      } finally {
        events.push("handler");
        handlerLeft.resolve();
      }
    }
    override async stop() {
      events.push("stop");
    }
  }
  const { dispatcher } = compile(
    read,
    streamOperation({
      name: "watch",
      handler: Watch,
      parse: Number,
      access: "public",
    }),
  );
  const work = dispatcher.dispatchStream(
    "watch",
    {
      input: input(),
      async send() {},
    },
    { signal: abort.signal },
  );
  try {
    await closing.promise;
    abort.abort();
    await expect(work).rejects.toMatchObject({ code: "cancelled" });
    await expect.poll(() => [...events]).toEqual(["handler"]);
    await expect(dispatcher.dispatch("read", 1)).rejects.toMatchObject({
      code: "overloaded",
    });
  } finally {
    handlerLeft.resolve();
    release.resolve();
    await dispatcher.settled();
  }
  expect(events).toEqual(["handler", "producer", "stop"]);
  await expect(dispatcher.dispatch("read", 1)).resolves.toBe(1);
});
