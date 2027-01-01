import { expect, expectTypeOf, it } from "vitest";
import {
  Application,
  Controller,
  factory,
  InMemoryLoggerAdapter,
  operation,
  OperationError,
  OperationHandler,
  OperationPolicy,
  RouteGroup,
  Service,
  Token,
  UpgradeHandshake,
  type OperationContext,
  type Router,
  type TransportDefinition,
  type TransportHost,
} from "stele-core";
import { defineTransport } from "../src";
import { sessionHarness, unaryHarness } from "../src/testing";

class App extends Application {}
const logger = new InMemoryLoggerAdapter();
const principal = { tenant: "shop", subject: "buyer" };

class Echo extends OperationHandler<string, string> {
  async handle(input: string) {
    return input;
  }
}
const echo = operation({
  name: "echo",
  parse: String,
  handler: Echo,
  access: "public",
});
const options = {
  name: "local",
  operation: echo,
  parseResponse(raw: unknown) {
    if (typeof raw !== "string" || !raw)
      throw new Error("Invalid echo response");
    return raw;
  },
};

it("shares one stock service across two clients", async () => {
  const scope = new Token<number>("scope");
  let next = 0;
  class Stock extends Service {
    remaining = 10;
  }
  class Reserve extends OperationHandler<number, string> {
    static inject = [Stock, scope] as const;
    constructor(
      private stock: Stock,
      private serial: number,
    ) {
      super();
    }
    async handle(amount: number) {
      this.stock.remaining -= amount;
      return `${this.stock.remaining}:${this.serial}`;
    }
  }
  const reserve = operation({
    name: "reserve",
    parse: Number,
    handler: Reserve,
    access: "public",
  });
  const unary = unaryHarness({ ...options, operation: reserve });
  const sessions = sessionHarness({
    ...options,
    name: "sessions",
    operation: reserve,
  });
  class Shop extends App {
    override readonly providers = [factory(scope, () => ++next).request()];
  }
  const app = new Shop({
    logger,
    transports: [unary.definition, sessions.definition],
  });
  await app.start();
  try {
    await expect(unary.client.call(2)).resolves.toBe("8:1");
    const session = sessions.client.connect();
    expect(await Promise.all([session.send(1), session.send(3)])).toEqual([
      "7:2",
      "4:3",
    ]);
    await session.close();
    await expect(session.send(1)).rejects.toMatchObject({
      code: "unavailable",
    });
    await expect(sessions.client.connect().send(1)).resolves.toBe("3:4");
  } finally {
    await app.stop();
  }
});

it("checks the same policy for HTTP and local clients", async () => {
  let handlerCalls = 0;
  const buyer = { ...principal };
  const admin = { ...buyer, subject: "admin" };
  class Decisions extends Service {
    readonly allowed = new Set(["buyer", "admin"]);
    permits(subject: string) {
      return this.allowed.has(subject);
    }
  }
  class ReadStock extends Controller {
    static inject = [Decisions];
    constructor(private decisions: Decisions) {
      super();
    }
    read() {
      return new Response(null, {
        status: this.decisions.permits("buyer") ? 200 : 403,
      });
    }
    revoke() {
      this.decisions.allowed.delete("buyer");
      return new Response(null, { status: 204 });
    }
  }
  class Routes extends RouteGroup {
    register(router: Router) {
      router.get("/stock", ReadStock, "read");
      router.post("/revoke", ReadStock, "revoke");
    }
  }
  class CanRead extends OperationPolicy<unknown> {
    static inject = [Decisions];
    constructor(private decisions: Decisions) {
      super();
    }
    async allows(_input: unknown, ctx: OperationContext) {
      return !!ctx.principal && this.decisions.permits(ctx.principal.subject);
    }
  }
  class Read extends OperationHandler<unknown, string> {
    async handle() {
      handlerCalls++;
      return "ok";
    }
  }
  const read = operation({
    name: "read",
    handler: Read,
    parse: (raw) => raw,
    access: CanRead,
  });
  const config = { ...options, operation: read, principal: buyer };
  const unary = unaryHarness(config);
  const sessions = sessionHarness({ ...config, name: "sessions" });
  class Shop extends App {
    override readonly groups = [Routes];
  }
  const app = new Shop({
    logger,
    transports: [unary.definition, sessions.definition],
  });
  await app.start();
  try {
    const session = sessions.client.connect();
    const http = () => app.fetch(new Request("http://localhost/stock"));
    expect((await http()).status).toBe(200);
    await expect(session.send({})).resolves.toBe("ok");
    const revoked = await app.fetch(
      new Request("http://localhost/revoke", { method: "POST" }),
    );
    expect(revoked.status).toBe(204);
    buyer.subject = "admin";
    config.principal = admin;
    const forged = { principal: admin, correlationId: "test" };
    expect((await http()).status).toBe(403);
    // @ts-expect-error JavaScript callers cannot override the configured identity.
    await expect(session.send(forged, forged)).rejects.toMatchObject({
      code: "denied",
    });
    // @ts-expect-error The same restriction applies to unary calls.
    await expect(unary.client.call(forged, forged)).rejects.toMatchObject({
      code: "denied",
    });
    expect(handlerCalls).toBe(1);
  } finally {
    await app.stop();
  }
});

it("forwards only caller metadata and never reads a principal from options", async () => {
  class Inspect extends OperationHandler<string, string> {
    async handle(_input: string, ctx: OperationContext) {
      return [
        ctx.commandId,
        ctx.correlationId,
        ctx.deadlineMs,
        ctx.principal?.subject,
      ].join("/");
    }
  }
  const inspect = operation({
    name: "inspect",
    parse: String,
    handler: Inspect,
    access: "public",
  });
  const { definition, client } = unaryHarness({
    ...options,
    operation: inspect,
    principal,
  });
  const app = new App({ logger, transports: [definition] });
  await app.start();
  try {
    const deadlineMs = Date.now() + 10000;
    const meta = {
      commandId: "cmd",
      correlationId: "corr",
      deadlineMs,
      get principal(): never {
        throw new Error("Untrusted property read");
      },
    };
    await expect(client.call("", meta)).resolves.toBe(
      `cmd/corr/${deadlineMs}/buyer`,
    );
    await expect(
      client.call("", { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: "cancelled" });
  } finally {
    await app.stop();
  }
});

it("preserves class parser receivers on both clients", async () => {
  class EchoSpec {
    name = "echo";
    handler = Echo;
    access = "public" as const;
    #prefix = "request:";
    parse(raw: unknown) {
      return this.#prefix + String(raw);
    }
  }
  class Options {
    operation = operation(new EchoSpec());
    #prefix = "response:";
    constructor(readonly name: string) {}
    parseResponse(raw: unknown) {
      return this.#prefix + String(raw);
    }
  }
  const unaryOptions = new Options("unary");
  const unary = unaryHarness(unaryOptions);
  const sessions = sessionHarness(new Options("sessions"));
  unaryOptions.parseResponse = () => "changed";
  const app = new App({
    logger,
    transports: [unary.definition, sessions.definition],
  });
  await app.start();
  try {
    expect(await unary.client.call("one")).toBe("response:request:one");
    expect(await sessions.client.connect().send("two")).toBe(
      "response:request:two",
    );
  } finally {
    await app.stop();
  }
});

it("rejects malformed responses on both clients", async () => {
  const unary = unaryHarness(options);
  const sessions = sessionHarness({ ...options, name: "sessions" });
  const app = new App({
    logger,
    transports: [unary.definition, sessions.definition],
  });
  await app.start();
  try {
    await expect(unary.client.call("")).rejects.toThrow(
      "Invalid echo response",
    );
    await expect(sessions.client.connect().send("")).rejects.toThrow(
      "Invalid echo response",
    );
  } finally {
    await app.stop();
  }
});

it("keeps a harness exclusive through rollback and never migrates sessions", async () => {
  const { definition, client } = sessionHarness(options);
  const first = new App({ logger, transports: [definition] });
  const second = new App({ logger, transports: [definition] });
  expect(() => client.connect()).toThrow(OperationError);
  await first.start();
  const original = client.connect();
  try {
    await expect(second.start()).rejects.toThrow(/already in use/);
    await expect(original.send("first")).resolves.toBe("first");
  } finally {
    await first.stop();
  }
  await expect(original.send("stopped")).rejects.toMatchObject({
    code: "unavailable",
  });
  for (const app of [first, second]) {
    await app.start();
    try {
      await expect(original.send("old")).rejects.toMatchObject({
        code: "unavailable",
      });
      await expect(client.connect().send("new")).resolves.toBe("new");
    } finally {
      await app.stop();
    }
  }
});

it("copies declarations while preserving the original class factory and its receiver", async () => {
  const unary = unaryHarness(options);
  class Adapter implements TransportDefinition {
    name = "test";
    operations = [echo];
    endpoint = { kind: "local" } as const;
    manifest = { ...unary.definition.manifest };
    #factory = unary.definition.create;
    create(host: TransportHost) {
      return this.#factory(host);
    }
  }
  const adapter = new Adapter();
  const definition = defineTransport(adapter);
  adapter.operations.length = 0;
  adapter.manifest.coreRange = "0.0.0";
  adapter.create = () => {
    throw new Error("replaced");
  };
  const app = new App({ logger, transports: [definition] });
  await expect(unary.client.call("early")).rejects.toThrow(OperationError);
  await app.start();
  try {
    await expect(unary.client.call("hello")).resolves.toBe("hello");
  } finally {
    await app.stop();
  }
  await expect(unary.client.call("late")).rejects.toThrow(OperationError);
});

it("copies validated, immutable upgrade options for HTTP adapters", () => {
  class Session extends UpgradeHandshake {
    async accept() {
      return { principal, expiresAtMs: Date.now() + 1000 };
    }
  }
  const { definition } = unaryHarness(options);
  const upgrade = {
    handshake: Session,
    origins: ["https://shop.example"],
    allowMissingOrigin: false,
  };
  const source = { kind: "http", path: "/stock", upgrade } as const;
  const { endpoint } = defineTransport({ ...definition, endpoint: source });
  upgrade.origins.length = 0;
  upgrade.allowMissingOrigin = true;
  if (endpoint.kind !== "http") throw new Error("Missing HTTP endpoint");
  expect(endpoint.upgrade).toEqual({
    handshake: Session,
    origins: ["https://shop.example"],
    allowMissingOrigin: false,
  });
  expect(Object.isFrozen(endpoint.upgrade)).toBe(true);
  expect(Object.isFrozen(endpoint.upgrade?.origins)).toBe(true);
  for (const change of [
    { handshake: null },
    { origins: "bad" },
    { origins: ["null"] },
    { origins: ["*"] },
    { origins: ["https://*.example"] },
    { origins: ["https://shop.example/path"] },
    { allowMissingOrigin: 1 },
  ]) {
    expect(() =>
      defineTransport({
        ...definition,
        endpoint: { ...source, upgrade: { ...upgrade, ...change } as never },
      }),
    ).toThrow();
  }
});

it("rejects invalid declaration shapes before registration", () => {
  const { definition } = unaryHarness(options);
  for (const change of [
    { name: "" },
    { maxInFlight: 0 },
    { create: null },
    { operations: {} },
    { operations: [null] },
    { endpoint: { kind: "listener", port: -1 } },
    { endpoint: { kind: "unknown" } },
    { endpoint: { kind: "http" } },
    { manifest: {} },
  ]) {
    expect(() =>
      defineTransport({ ...definition, ...change } as TransportDefinition),
    ).toThrow();
  }
});

it("derives client input and output types from the operation", () => {
  const unary = unaryHarness(options);
  const sessions = sessionHarness(options);
  expectTypeOf(unary.client.call).parameter(0).toEqualTypeOf<string>();
  expectTypeOf(unary.client.call).returns.toEqualTypeOf<Promise<string>>();
  expectTypeOf(sessions.client.connect)
    .returns.toHaveProperty("send")
    .toEqualTypeOf(unary.client.call);
  if (false) {
    // @ts-expect-error Wrong input type.
    void unary.client.call(42);
    // @ts-expect-error Wrong input type.
    void sessions.client.connect().send(42);
    // @ts-expect-error A decoder cannot change the declared result type.
    unaryHarness({ ...options, parseResponse: Number });
  }
});
