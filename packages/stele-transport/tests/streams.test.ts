import { expect, it } from "vitest";
import {
  Application,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  OperationPolicy,
  StreamHandler,
  streamOperation,
  type OperationContext,
  type OperationStream,
  type TransportHost,
} from "stele-core";
import { streamHarness, unaryHarness } from "../src/testing";

class App extends Application {}
const principal = { tenant: "shop", subject: "user" };

async function* numbers() {
  yield 1;
  yield 2;
}

it("runs one protected stream through the application with a trusted identity", async () => {
  const seen: string[] = [];
  class Open extends OperationPolicy<void> {
    async allows(_: void, ctx: OperationContext) {
      seen.push(ctx.id);
      return ctx.principal?.subject === "user";
    }
  }
  class Allowed extends OperationPolicy<number> {
    async allows(n: number, ctx: OperationContext) {
      seen.push(ctx.id);
      return n !== 2;
    }
  }
  class Watch extends StreamHandler<number, number> {
    async handle(call: OperationStream<number, number>, ctx: OperationContext) {
      seen.push(ctx.id);
      for await (const n of call.input) await call.send(n);
    }
  }
  const binding = streamOperation({
    name: "watch",
    parse: Number,
    handler: Watch,
    access: { open: Open, message: Allowed },
  });
  const options = { operation: binding, parseResponse: Number };
  const authorized = streamHarness({ ...options, name: "shop", principal });
  const guest = streamHarness({ ...options, name: "guest" });
  const app = new App({
    logger: new InMemoryLoggerAdapter(),
    transports: [authorized.definition, guest.definition],
  });
  const sent: number[] = [];
  const io = {
    input: numbers(),
    async send(n: number) {
      sent.push(n);
    },
  };
  await expect(authorized.client.call(io)).rejects.toMatchObject({
    code: "unavailable",
  });
  await app.start();
  try {
    await expect(
      guest.client.call(io, { principal } as never),
    ).rejects.toMatchObject({ code: "denied" });
    expect(seen).toEqual([]);
    await expect(authorized.client.call(io)).rejects.toMatchObject({
      code: "denied",
    });
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(1);
    expect(sent).toEqual([1]);
  } finally {
    await app.stop();
  }
  await expect(authorized.client.call(io)).rejects.toMatchObject({
    code: "unavailable",
  });
});

it("keeps unary clients working on legacy hosts and rejects streams during open", async () => {
  class Read extends OperationHandler<number, number> {
    async handle(n: number) {
      return n;
    }
  }
  class Watch extends StreamHandler<number, number> {
    async handle() {}
  }
  const opts = { name: "local", parseResponse: Number };
  const unary = unaryHarness({
    ...opts,
    operation: operation({
      name: "read",
      handler: Read,
      parse: Number,
      access: "public",
    }),
  });
  const stream = streamHarness({
    ...opts,
    operation: streamOperation({
      name: "watch",
      handler: Watch,
      parse: Number,
      access: "public",
    }),
  });
  const host: TransportHost = {
    mode: "memory",
    signal: new AbortController().signal,
    draining: new AbortController().signal,
    async dispatch(_, n) {
      return n;
    },
    fatal() {},
  };
  const instance = unary.definition.create(host);
  await instance.open();
  try {
    await expect(unary.client.call(3)).resolves.toBe(3);
    await expect(stream.definition.create(host).open()).rejects.toThrow(
      /dispatchStream/,
    );
  } finally {
    await instance.close();
  }
});

it("refuses a stream accidentally registered as a unary harness before dispatch", async () => {
  class Watch extends StreamHandler<number, number> {
    async handle() {}
  }
  const operation = streamOperation({
    name: "watch",
    handler: Watch,
    parse: Number,
    access: "public",
  });
  const unary = unaryHarness({
    name: "test",
    operation,
    parseResponse: Number,
  });
  const app = new App({
    logger: new InMemoryLoggerAdapter(),
    transports: [unary.definition],
  });
  try {
    await expect(app.start()).rejects.toThrow(/stream/i);
  } finally {
    await app.stop();
  }
});

it("checks each output before delivery and stops the input producer on an invalid reply", async () => {
  const events: string[] = [];
  class Watch extends StreamHandler<number, number> {
    async handle(call: OperationStream<number, number>) {
      for await (const n of call.input) await call.send(n);
    }
  }
  async function* input() {
    try {
      yield 1;
      yield 2;
      yield 3;
    } finally {
      events.push("closed");
    }
  }
  const stream = streamHarness({
    name: "test",
    operation: streamOperation({
      name: "watch",
      handler: Watch,
      parse: Number,
      access: "public",
    }),
    parseResponse(raw) {
      events.push("parse:" + raw);
      if (raw !== 1) throw new Error("secret");
      return raw;
    },
  });
  const app = new App({
    logger: new InMemoryLoggerAdapter(),
    transports: [stream.definition],
  });
  await app.start();
  try {
    await expect(
      stream.client.call({
        input: input(),
        async send(n) {
          events.push("send:" + n);
        },
      }),
    ).rejects.toMatchObject({ code: "internal" });
    expect(events).toEqual(["parse:1", "send:1", "parse:2", "closed"]);
  } finally {
    await app.stop();
  }
});

it("drains yields from the producer's finally without delivering them or releasing admission", async () => {
  const cleaning = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  async function* input() {
    try {
      yield 1;
    } finally {
      yield 2;
      yield 3;
      cleaning.resolve();
      await release.promise;
      events.push("closed");
    }
  }
  class Watch extends StreamHandler<number, number> {
    async handle(call: OperationStream<number, number>) {
      for await (const n of call.input) {
        await call.send(n);
        break;
      }
    }
  }
  const stream = streamHarness({
    name: "test",
    operation: streamOperation({
      name: "watch",
      handler: Watch,
      parse(value) {
        events.push("parse:" + value);
        return Number(value);
      },
      access: "public",
    }),
    parseResponse: Number,
  });
  const app = new App({
    logger: new InMemoryLoggerAdapter(),
    transports: [{ ...stream.definition, maxInFlight: 1 }],
  });
  await app.start();
  try {
    const io = {
      input: input(),
      async send(n: number) {
        events.push("send:" + n);
      },
    };
    const work = stream.client.call(io);
    try {
      expect(
        await Promise.race([
          work.then(() => "finished"),
          cleaning.promise.then(() => "cleaning"),
        ]),
      ).toBe("cleaning");
      expect(app.hasPendingWork()).toBe(true);
      await expect(
        stream.client.call({ ...io, input: numbers() }),
      ).rejects.toMatchObject({ code: "overloaded" });
      expect(events).toEqual(["parse:1", "send:1"]);
    } finally {
      release.resolve();
      await work;
    }
    expect(events).toEqual(["parse:1", "send:1", "closed"]);
    expect(app.hasPendingWork()).toBe(false);
  } finally {
    await app.stop();
  }
});
