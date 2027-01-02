import { expect, it } from "vitest";
import {
  Application,
  InMemoryLoggerAdapter,
  OperationError,
  OperationHandler,
  OperationPolicy,
  Token,
  factory,
  type OperationContext,
  type OperationErrorCode,
  type SessionGrant,
} from "stele-core";
import { command, cqrs, query, type ReadOptions } from "stele-cqrs";

class App extends Application {}
class Echo extends OperationHandler<string, string> {
  async handle(input: string) {
    return input;
  }
}
function text(raw: unknown) {
  if (typeof raw !== "string") throw new Error("private input");
  return raw;
}
const spec = {
  name: "stock.read",
  parseInput: text,
  parseOutput: text,
  handler: Echo,
  access: "public" as const,
};
const principal = { tenant: "north-private", subject: "user-private" };
const credential = "opaque-private";
function grant(): SessionGrant {
  return { principal, expiresAtMs: Date.now() + 60_000 };
}

async function refused(call: Promise<unknown>, code: OperationErrorCode) {
  await expect(call).rejects.toBeInstanceOf(OperationError);
  const error = await call.catch((e: unknown) => e);
  expect(error).toMatchObject({ code, message: `Operation ${code}` });
  expect(error).not.toHaveProperty("cause");
  expect(JSON.stringify(error)).not.toContain("private");
}

it("dispatches exactly once through the registered policy", async () => {
  const scope = new Token<object>("scope");
  const checked = new Map<string, object>();
  const handled = new Map<string, object>();
  const contexts: OperationContext[] = [];
  let parses = 0,
    checks = 0,
    writes = 0;
  class Access extends OperationPolicy<string> {
    static inject = [scope] as const;
    constructor(private readonly request: object) {
      super();
    }
    async allows(input: string, ctx: OperationContext) {
      checks++;
      checked.set(ctx.id, this.request);
      return input === "parsed" && ctx.principal?.tenant === principal.tenant;
    }
  }
  class Reserve extends OperationHandler<string, string> {
    static inject = [scope] as const;
    constructor(private readonly request: object) {
      super();
    }
    async handle(input: string, ctx: OperationContext) {
      writes++;
      handled.set(ctx.id, this.request);
      contexts.push(ctx);
      return input;
    }
  }
  const reserve = command({
    name: "stock.reserve",
    parseInput(raw) {
      parses++;
      return text(raw).trim();
    },
    parseOutput: (raw) => text(raw).toUpperCase(),
    handler: Reserve,
    access: Access,
  });
  const session = grant();
  const { bus, transport } = cqrs({
    messages: [reserve],
    resolveSession: (key) => (key === credential ? session : undefined),
  });
  class Shop extends Application {
    override readonly providers = [factory(scope, () => ({})).request()];
  }
  const app = new Shop({
    transports: [transport],
    logger: new InMemoryLoggerAdapter(),
  });
  await app.start();
  try {
    const options = { credential, commandId: "cmd-1", correlationId: "corr-1" };
    expect(await bus.execute(reserve, " parsed ", options)).toBe("PARSED");
    expect([parses, checks, writes]).toEqual([1, 1, 1]);
    await Promise.all([
      bus.execute(reserve, " parsed ", options),
      bus.execute(reserve, " parsed ", options),
    ]);
    expect([parses, checks, writes]).toEqual([3, 3, 3]);
    expect(new Set(checked.values()).size).toBe(3);
    for (const ctx of contexts) {
      expect(handled.get(ctx.id)).toBe(checked.get(ctx.id));
      expect(ctx).toMatchObject({
        transport: "cqrs",
        principal,
        operation: "stock.reserve",
        commandId: "cmd-1",
        correlationId: "corr-1",
        deadlineMs: session.expiresAtMs,
      });
      expect(ctx.id).not.toBe(ctx.correlationId);
      expect(ctx.id).not.toBe(ctx.commandId);
      expect(ctx).not.toHaveProperty("credential");
    }
  } finally {
    await app.stop();
  }
});

it("rejects foreign descriptors and forged identity", async () => {
  let calls = 0;
  class Count extends Echo {
    override async handle(input: string) {
      calls++;
      return input;
    }
  }
  const read = query({ ...spec, handler: Count });
  const write = command({ ...spec, name: "stock.reserve", handler: Count });
  const foreign = query(spec);
  const messages = [read, write];
  const local = cqrs({ messages, resolveSession: grant });
  messages.splice(0, 2, foreign);
  const { bus } = local;
  const app = new App({
    transports: [local.transport],
    logger: new InMemoryLoggerAdapter(),
  });
  await app.start();
  try {
    expect(local.binding(read)).toBe(local.transport.operations[0]);
    for (const forged of [foreign, { ...read }, Object.create(read), null]) {
      expect(() => local.binding(forged)).toThrow(OperationError);
      await refused(bus.ask(forged, "a"), "invalid");
    }
    await refused(bus.execute({ ...write }, "a"), "invalid");
    await refused(bus.execute(read as never, "a"), "invalid");
    await refused(bus.ask(write as never, "a"), "invalid");
    await refused(bus.ask(read, 1 as never), "invalid");
    await refused(bus.execute(write, 1 as never), "invalid");
    for (const options of [
      null,
      3,
      [],
      { principal },
      { principal: undefined },
      { role: "admin" },
      { tenant: "west" },
      Object.create({ principal }),
      Object.create({ credential }),
      Object.defineProperty({}, "principal", { value: principal }),
      { [Symbol("subject")]: true },
      { credential: undefined },
      { credential: 42 },
      { credential: "" },
      { credential: "  " },
      { signal: {} },
      { signal: Object.create(AbortSignal.prototype) },
      { correlationId: " " },
      {
        get credential() {
          throw new Error("private");
        },
      },
    ]) {
      await refused(bus.ask(read, "a", options as never), "invalid");
      await refused(bus.execute(write, "a", options as never), "invalid");
    }
    for (const commandId of ["cmd", undefined])
      await refused(bus.ask(read, "a", { commandId } as never), "invalid");
    await refused(
      bus.execute(write, "a", { credential, commandId: " " }),
      "invalid",
    );
    expect(calls).toBe(0);
    expect(await bus.ask(read, "a")).toBe("a");
  } finally {
    await app.stop();
  }
});

it("denies expired or revoked sessions on every call", async () => {
  let allowed = true,
    writes = 0;
  class Access extends OperationPolicy<string> {
    async allows() {
      return allowed;
    }
  }
  class Reserve extends Echo {
    override async handle(input: string) {
      writes++;
      return input;
    }
  }
  const write = command({ ...spec, handler: Reserve, access: Access });
  const read = query({ ...spec, name: "public" });
  let session: SessionGrant | undefined = grant();
  const { bus, transport } = cqrs({
    messages: [write, read],
    resolveSession(key) {
      if (key === "throws") throw new Error("private session");
      return key === credential ? session : undefined;
    },
  });
  const app = new App({
    transports: [transport],
    logger: new InMemoryLoggerAdapter(),
  });
  await app.start();
  try {
    expect(await bus.ask(read, "anonymous")).toBe("anonymous");
    await refused(bus.execute(write, "a"), "denied");
    await refused(bus.execute(write, "a", { credential: "unknown" }), "denied");
    await refused(bus.ask(read, "a", { credential: "throws" }), "denied");
    expect(await bus.execute(write, "a", { credential })).toBe("a");
    allowed = false;
    await refused(bus.execute(write, "a", { credential }), "denied");
    allowed = true;
    session = undefined;
    await refused(bus.execute(write, "a", { credential }), "denied");
    session = { principal, expiresAtMs: Date.now() - 1 };
    await refused(bus.execute(write, "a", { credential }), "denied");
    expect(writes).toBe(1);
  } finally {
    await app.stop();
  }
});

it("takes the principal only from the server even when the input contains identity fields", async () => {
  class Access extends OperationPolicy<unknown> {
    async allows(_input: unknown, ctx: OperationContext) {
      return ctx.principal?.subject === principal.subject;
    }
  }
  class Who extends OperationHandler<unknown, string> {
    async handle(_input: unknown, ctx: OperationContext) {
      return ctx.principal!.tenant;
    }
  }
  const who = query({
    ...spec,
    parseInput: (raw: unknown) => raw,
    handler: Who,
    access: Access,
  });
  const { bus, transport } = cqrs({ messages: [who], resolveSession: grant });
  const app = new App({
    transports: [transport],
    logger: new InMemoryLoggerAdapter(),
  });
  await app.start();
  try {
    const input = {
      principal: { tenant: "other", subject: principal.subject },
      role: "admin",
    };
    await refused(bus.ask(who, input), "denied");
    expect(await bus.ask(who, input, { credential })).toBe("north-private");
  } finally {
    await app.stop();
  }
});

it("fails closed for missing, asynchronous or malformed session resolution", async () => {
  const read = query(spec);
  const session = grant();
  const bad: unknown[] = [
    null,
    {},
    Object.create(session),
    { ...session, principal: Object.create(principal) },
    { ...session, principal: { ...principal, subject: "" } },
    { ...session, principal: { ...principal, tenant: 4 } },
    {
      ...session,
      get principal() {
        throw new Error("private");
      },
    },
    { ...session, expiresAtMs: 1.5 },
    { ...session, expiresAtMs: Infinity },
    { ...session, expiresAtMs: Number.MAX_SAFE_INTEGER + 1 },
    { ...session, expiresAtMs: String(session.expiresAtMs) },
    Object.assign(Promise.resolve(session), session),
  ];
  for (const resolver of [
    undefined,
    42,
    async () => {
      throw new Error("private");
    },
    ...bad.map((reply) => () => reply),
  ]) {
    const { bus, transport } = cqrs({
      messages: [read],
      ...(resolver !== undefined && { resolveSession: resolver as never }),
    });
    const app = new App({
      transports: [transport],
      logger: new InMemoryLoggerAdapter(),
    });
    await app.start();
    try {
      await refused(
        bus.ask(read, "a", { credential, deadlineMs: Date.now() + 1000 }),
        "denied",
      );
    } finally {
      await app.stop();
    }
  }
});

it("validates both deadlines before forwarding the earlier one", async () => {
  const deadlines: (number | undefined)[] = [];
  class Probe extends OperationHandler<string, string> {
    async handle(input: string, ctx: OperationContext) {
      deadlines.push(ctx.deadlineMs);
      return input;
    }
  }
  const read = query({ ...spec, handler: Probe });
  const session = grant();
  const { bus, transport } = cqrs({
    messages: [read],
    resolveSession: () => session,
  });
  const app = new App({
    transports: [transport],
    logger: new InMemoryLoggerAdapter(),
  });
  await app.start();
  try {
    const early = session.expiresAtMs - 20_000;
    await bus.ask(read, "a", { credential, deadlineMs: early });
    await bus.ask(read, "a", {
      credential,
      deadlineMs: session.expiresAtMs + 1,
    });
    await bus.ask(read, "a", { deadlineMs: early });
    await refused(
      bus.ask(read, "a", { credential, deadlineMs: Date.now() - 1 }),
      "cancelled",
    );
    await refused(
      bus.ask(read, "a", { credential, signal: AbortSignal.abort() }),
      "cancelled",
    );
    for (const deadlineMs of [
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      1.5,
      String(early),
    ]) {
      await refused(
        bus.ask(read, "a", { credential, deadlineMs } as ReadOptions),
        "invalid",
      );
    }
    expect(deadlines).toEqual([early, session.expiresAtMs, early]);
  } finally {
    await app.stop();
  }
});

it("keeps failures and telemetry free of credentials, payloads and identity", async () => {
  class Fail extends Echo {
    override async handle(): Promise<string> {
      throw new Error("private exception");
    }
  }
  const fail = query({ ...spec, handler: Fail });
  const malformed = command({
    ...spec,
    name: "write",
    parseOutput(): string {
      throw new OperationError("denied");
    },
  });
  const { bus, transport } = cqrs({
    messages: [fail, malformed],
    resolveSession: grant,
  });
  const logger = new InMemoryLoggerAdapter("debug");
  const app = new App({ transports: [transport], logger });
  await app.start();
  try {
    await refused(bus.ask(fail, "private payload", { credential }), "internal");
    await refused(
      bus.execute(malformed, "private payload", { credential }),
      "internal",
    );
    expect(app.metrics).toContain('stele_operation_active{transport="cqrs"} 0');
    expect(app.metrics).not.toContain("private");
    expect(JSON.stringify(logger.entries)).not.toContain("private");
  } finally {
    await app.stop();
  }
});
