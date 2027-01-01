import { describe, expect, it, vi } from "vitest";
import { ConfigService, factory, HttpContext, Service, Token } from "../index";
import { Injection } from "../application/injection";
import {
  operation,
  OperationError,
  OperationHandler,
  OperationPolicy,
  type OperationBinding,
  type OperationContext,
} from "../application/transport-contract";
import { OperationDispatcher } from "../application/operation-dispatch";
import { compileTransports } from "../application/transport-registry";
import { Router } from "../router/router";
import { Metrics } from "../services/metrics-registry";

const principal = { tenant: "north", subject: "user-42" };
const parse = (input: unknown) => input;
const local = new Token<Service>("local");

function compile(
  binding: OperationBinding,
  { name = "messages", maxInFlight = 1, metrics = new Metrics() } = {},
) {
  const registry = compileTransports(
    [
      {
        name,
        maxInFlight,
        manifest: { name: "test", version: "1.0.0", coreRange: "*" },
        endpoint: { kind: "local" },
        operations: [binding],
        create() {
          throw new Error("Unexpected adapter creation");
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
  return new OperationDispatcher(registry.definitions[0]!, graph, metrics);
}

class Echo extends OperationHandler<unknown, OperationContext> {
  async handle(_: unknown, ctx: OperationContext) {
    return ctx;
  }
}
const read = operation({
  name: "read",
  handler: Echo,
  parse,
  access: "public",
});

describe("operation dispatch", () => {
  it("denies spoofed identities before handler invocation", async () => {
    let handlerCalls = 0;
    let stopped = 0;
    class Action extends OperationHandler<unknown, void> {
      async handle() {
        handlerCalls++;
      }
    }
    class Policy extends OperationPolicy<unknown> {
      static inject = [local] as const;
      async allows(input: unknown, ctx: OperationContext) {
        if (input === "throw") throw new Error("secret");
        return ctx.principal?.subject === "admin";
      }
      override async stop() {
        stopped++;
      }
    }
    const spec = { name: "edit", parse, handler: Action, access: Policy };
    expect(() => compile(operation({ ...spec, access: undefined! }))).toThrow(
      /access/,
    );
    const dispatcher = compile(operation(spec));
    const spoof = { principal: { ...principal, subject: "admin" } };
    await expect(dispatcher.dispatch("edit", spoof)).rejects.toMatchObject({
      code: "denied",
    });
    await expect(
      dispatcher.dispatch("edit", spoof, { principal }),
    ).rejects.toMatchObject({ code: "denied" });
    await expect(
      dispatcher.dispatch("edit", "throw", { principal }),
    ).rejects.toMatchObject({ code: "denied" });
    expect(handlerCalls).toBe(0);
    expect(stopped).toBe(2);
  });

  it("prepares the entire graph even without opening an adapter", () => {
    class Policy extends OperationPolicy<unknown> {
      static inject = [HttpContext] as const;
      async allows() {
        return true;
      }
    }
    expect(() =>
      compile(
        operation({ name: "edit", handler: Echo, parse, access: Policy }),
      ),
    ).toThrow(/HttpContext/);
  });

  it("only authorizes the validated input with a stable authenticated principal", async () => {
    class Policy extends OperationPolicy<unknown> {
      async allows(input: unknown, ctx: OperationContext) {
        return input === 1 && ctx.principal?.subject === "user-42";
      }
    }
    const dispatcher = compile(
      operation({ name: "edit", parse: Number, handler: Echo, access: Policy }),
    );
    const inherited = Object.create(principal);
    await expect(
      dispatcher.dispatch("edit", "1", { principal: inherited }),
    ).rejects.toMatchObject({ code: "denied" });
    const identity = { ...principal };
    const accepted = dispatcher.dispatch("edit", "1", { principal: identity });
    identity.subject = "admin";
    await expect(accepted).resolves.toMatchObject({
      principal,
      operation: "edit",
    });
  });

  it("isolates nested caller data before validation and throughout authorization", async () => {
    const checked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const raw = {
      account: { id: 1 },
      bytes: new Uint8Array(new SharedArrayBuffer(1)),
    };
    class Policy extends OperationPolicy<typeof raw> {
      async allows(input: typeof raw) {
        const allowed = input.account.id === 1 && input.bytes[0] === 0;
        checked.resolve();
        await release.promise;
        return allowed;
      }
    }
    class Action extends OperationHandler<typeof raw, number[]> {
      async handle(input: typeof raw) {
        return [input.account.id, input.bytes[0]!];
      }
    }
    const dispatcher = compile(
      operation({
        name: "edit",
        parse: (value) => value as typeof raw,
        handler: Action,
        access: Policy,
      }),
    );
    const work = dispatcher.dispatch("edit", raw, { principal });
    await checked.promise;
    raw.account.id = 2;
    raw.bytes[0] = 3;
    release.resolve();
    await expect(work).resolves.toEqual([1, 0]);
  });

  it("rejects unsupported payloads before parsing and releases admission", async () => {
    let parses = 0;
    const dispatcher = compile(
      operation({
        name: "read",
        parse(value) {
          parses++;
          return value;
        },
        handler: Echo,
        access: "public",
      }),
    );
    await expect(
      dispatcher.dispatch("read", { callback: () => "secret" }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(parses).toBe(0);
    await expect(dispatcher.dispatch("read", {})).resolves.toMatchObject({
      operation: "read",
    });
  });

  it("propagates command identity across transports", async () => {
    const meta = {
      principal: { ...principal },
      commandId: "c1",
      correlationId: "trace",
    };
    const call = compile(read, { name: "call" });
    const messages = compile(read);
    const first = call.dispatch("read", {}, meta);
    const second = messages.dispatch("read", {}, meta);
    meta.principal.tenant = "south";
    const a = (await first) as OperationContext;
    const b = (await second) as OperationContext;
    const c = (await messages.dispatch("read", {}, meta)) as OperationContext;
    const key = (ctx: OperationContext) => [
      ctx.principal?.tenant,
      ctx.principal?.subject,
      ctx.operation,
      ctx.commandId,
    ];
    expect(key(a)).toEqual(["north", "user-42", "read", "c1"]);
    expect(key(b)).toEqual(key(a));
    expect(key(c)).toEqual(["south", "user-42", "read", "c1"]);
    expect([a.transport, b.transport]).toEqual(["call", "messages"]);
    expect([a.correlationId, b.correlationId]).toEqual(["trace", "trace"]);
    expect(a.id).not.toBe(b.id);
    expect(Object.isFrozen(a.principal)).toBe(true);
    await expect(
      call.dispatch("read", {}, { commandId: "c1" }),
    ).rejects.toMatchObject({ code: "denied" });
    await expect(
      call.dispatch(
        "read",
        {},
        { ...meta, principal: { ...principal, tenant: " " } },
      ),
    ).rejects.toMatchObject({ code: "denied" });
  });

  it("does not retry or disclose internal errors", async () => {
    let attempts = 0;
    class Fail extends OperationHandler<unknown, never> {
      async handle(): Promise<never> {
        attempts++;
        throw new Error("internal secret");
      }
    }
    const metrics = new Metrics();
    const dispatcher = compile(
      operation({ name: "edit", parse, handler: Fail, access: "public" }),
      { metrics },
    );
    const error = await dispatcher
      .dispatch("edit", "payload", { principal, commandId: "cmd-secret" })
      .catch((e: unknown) => e);
    if (!(error instanceof OperationError))
      throw new Error("Expected an operation failure");
    expect(error.code).toBe("internal");
    expect(error.message).not.toContain("secret");
    expect(error.stack).toBeUndefined();
    expect(error.cause).toBeUndefined();
    expect(attempts).toBe(1);
    await expect(
      dispatcher.dispatch("unknown-action", null),
    ).rejects.toMatchObject({ code: "invalid" });
    const rendered = metrics.render();
    expect(rendered).toContain(
      'stele_operation_duration_seconds_count{transport="messages",outcome="internal"} 1',
    );
    expect(rendered).toContain(
      'stele_operation_duration_seconds_count{transport="messages",outcome="invalid"} 1',
    );
    expect(rendered).not.toMatch(/unknown-action|user-42|north|payload|secret/);
  });

  it.each([0, -1, 0.1, NaN, Infinity])(
    "rejects maxInFlight %s",
    (maxInFlight) => {
      expect(() => compile(read, { maxInFlight })).toThrow(/maxInFlight/);
    },
  );

  it("bounds concurrent operations and honors cancellation", async () => {
    const started = Promise.withResolvers<OperationContext>();
    const release = Promise.withResolvers<void>();
    const cleanup = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    let calls = 0;
    class Action extends OperationHandler<unknown, void> {
      static inject = [local] as const;
      async handle(_: unknown, ctx: OperationContext) {
        calls++;
        started.resolve(ctx);
        await release.promise;
      }
      override async stop() {
        cleanup.resolve();
        await stopped.promise;
      }
    }
    const metrics = new Metrics();
    const dispatcher = compile(
      operation({ name: "edit", parse, handler: Action, access: "public" }),
      { metrics },
    );
    await expect(
      dispatcher.dispatch("edit", {}, { deadlineMs: Date.now() - 1 }),
    ).rejects.toMatchObject({ code: "cancelled" });
    const caller = new AbortController();
    const work = dispatcher.dispatch("edit", {}, { signal: caller.signal });
    const ctx = await started.promise;
    await expect(dispatcher.dispatch("edit", {})).rejects.toMatchObject({
      code: "overloaded",
    });
    caller.abort(new Error("secret"));
    await expect(work).rejects.toMatchObject({ code: "cancelled" });
    expect(ctx.signal.aborted).toBe(true);
    expect(dispatcher.hasPendingWork()).toBe(true);
    expect(metrics.render()).toContain(
      'stele_operation_active{transport="messages"} 1',
    );
    release.resolve();
    await cleanup.promise;
    await expect(dispatcher.dispatch("edit", {})).rejects.toMatchObject({
      code: "overloaded",
    });
    dispatcher.withdraw();
    expect(ctx.draining.aborted).toBe(true);
    await expect(dispatcher.dispatch("bad", {})).rejects.toMatchObject({
      code: "unavailable",
    });
    stopped.resolve();
    await dispatcher.settled();
    expect(dispatcher.hasPendingWork()).toBe(false);
    expect(metrics.render()).toContain(
      'stele_operation_active{transport="messages"} 0',
    );
    expect(calls).toBe(1);
  });

  it.each([
    ["signal reason", "cancelled"],
    ["unrelated error", "internal"],
    ["cleanup error", "internal"],
  ])("records %s after cancellation and cleanup", async (failure, outcome) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    class Action extends OperationHandler<unknown, void> {
      static inject = [local] as const;
      async handle(_: unknown, ctx: OperationContext) {
        entered.resolve();
        await release.promise;
        if (failure === "unrelated error") throw new Error("cancel");
        ctx.signal.throwIfAborted();
      }
      override async stop() {
        if (failure === "cleanup error") throw new Error("stop");
      }
    }
    const metrics = new Metrics();
    const dispatcher = compile(
      operation({ name: "edit", parse, handler: Action, access: "public" }),
      { metrics },
    );
    const caller = new AbortController();
    const work = dispatcher.dispatch("edit", {}, { signal: caller.signal });
    await entered.promise;
    caller.abort(new Error("cancel"));
    release.resolve();
    await expect(work).rejects.toMatchObject({ code: "cancelled" });
    await dispatcher.settled();
    expect(metrics.render()).toContain(
      `stele_operation_duration_seconds_count{transport="messages",outcome="${outcome}"} 1`,
    );
  });

  it.each(["deadline", "shutdown"])(
    "checks %s again after a slow policy",
    async (mode) => {
      vi.useFakeTimers();
      try {
        const ready = Promise.withResolvers<void>();
        const release = Promise.withResolvers<boolean>();
        let calls = 0;
        class Policy extends OperationPolicy<unknown> {
          async allows() {
            ready.resolve();
            return release.promise;
          }
        }
        class Action extends OperationHandler<unknown, void> {
          async handle() {
            calls++;
          }
        }
        const dispatcher = compile(
          operation({ name: "edit", parse, handler: Action, access: Policy }),
        );
        const work = dispatcher.dispatch(
          "edit",
          {},
          { principal, deadlineMs: Date.now() + 100 },
        );
        const refused = expect(work).rejects.toMatchObject({
          code: "cancelled",
        });
        await ready.promise;
        if (mode === "deadline") await vi.advanceTimersByTimeAsync(100);
        else dispatcher.abort(new Error("shutdown"));
        await refused;
        expect(vi.getTimerCount()).toBe(0);
        release.resolve(true);
        await dispatcher.settled();
        expect(calls).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("rejects invalid input before authorizing", async () => {
    let checks = 0;
    class Policy extends OperationPolicy<unknown> {
      async allows() {
        checks++;
        return true;
      }
    }
    const dispatcher = compile(
      operation({
        name: "read",
        handler: Echo,
        access: Policy,
        parse() {
          throw new Error("secret");
        },
      }),
    );
    await expect(
      dispatcher.dispatch("read", {}, { principal }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(checks).toBe(0);
  });
});
