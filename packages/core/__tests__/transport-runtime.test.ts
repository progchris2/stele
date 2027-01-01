import { describe, expect, it, vi } from "vitest";
import { ConfigService } from "../index";
import { Injection } from "../application/injection";
import { OperationDispatcher } from "../application/operation-dispatch";
import {
  operation,
  OperationHandler,
  type OperationContext,
  type TransportDefinition,
  type TransportHost,
  type TransportInstance,
} from "../application/transport-contract";
import { compileTransports } from "../application/transport-registry";
import { TransportRuntime } from "../application/transport-runtime";
import { Router } from "../router/router";
import { Metrics } from "../services/metrics-registry";

const deadline = () => performance.now() + 1_000;

function setup(
  adapters: Record<string, (host: TransportHost) => Partial<TransportInstance>>,
  handle: (ctx: OperationContext) => Promise<unknown> = async (ctx) =>
    ctx.transport,
  endpoint: TransportDefinition["endpoint"] = { kind: "local" },
) {
  class Action extends OperationHandler<unknown, unknown> {
    async handle(_: unknown, ctx: OperationContext) {
      calls++;
      return handle(ctx);
    }
  }
  let calls = 0;
  const hosts = new Map<string, TransportHost>();
  const closed: string[] = [];
  const fatal: Error[] = [];
  const binding = operation({
    name: "read",
    parse: (raw) => raw,
    handler: Action,
    access: "public",
  });
  const definitions = Object.entries(adapters).map(
    ([name, create]): TransportDefinition => ({
      name,
      manifest: { name, version: "1.0.0", coreRange: "*" },
      endpoint,
      operations: [binding],
      create(host) {
        hosts.set(name, host);
        const instance = create(host);
        return {
          async open() {},
          withdraw() {},
          hasPendingWork: () => false,
          ...instance,
          async close() {
            closed.push(name);
            await instance.close?.();
          },
        };
      },
    }),
  );
  const registry = compileTransports(definitions, new Router());
  const graph = new Injection(new ConfigService());
  const metrics = new Metrics();
  function execution() {
    const owner = new AbortController();
    const dispatchers = new Map(
      registry.definitions.map((definition) => [
        definition.name,
        new OperationDispatcher(definition, graph, metrics),
      ]),
    );
    const runtime = new TransportRuntime(
      registry,
      dispatchers,
      owner.signal,
      (error) => {
        fatal.push(error);
      },
    );
    return { runtime, owner };
  }
  return {
    ...execution(),
    execution,
    hosts,
    closed,
    fatal,
    metrics,
    calls: () => calls,
  };
}

describe("transport runtime", () => {
  it("exposes listener admission only after activation", async () => {
    const states: (boolean | undefined)[] = [];
    const failure = new Error("second listener failed");
    let fail = false;
    const { runtime, execution, hosts } = setup(
      {
        first: (host) => ({
          async open() {
            states.push(host.accepting?.());
          },
          withdraw() {
            states.push(host.accepting?.());
          },
        }),
        second: () => ({
          async open() {
            if (fail) throw failure;
          },
        }),
      },
      undefined,
      { kind: "listener", port: 0 },
    );
    await runtime.open("network");
    const first = hosts.get("first")!;
    expect(first.accepting?.()).toBe(false);
    runtime.activate();
    states.push(first.accepting?.());
    runtime.withdraw();
    await runtime.close(deadline());
    expect(states).toEqual([false, true, false]);

    states.length = 0;
    fail = true;
    await expect(execution().runtime.open("network")).rejects.toBe(failure);
    expect(states).toEqual([false, false]);

    fail = false;
    const restarted = execution().runtime;
    await restarted.open("network");
    restarted.activate();
    expect(hosts.get("first")!.accepting?.()).toBe(true);
    expect(first.accepting?.()).toBe(false);
    await restarted.close(deadline());
  });

  it("registers listener session metrics on first access in network mode", async () => {
    const { runtime, hosts, metrics } = setup(
      { socket: () => ({}) },
      undefined,
      {
        kind: "listener",
        port: 0,
      },
    );
    await runtime.open("network");
    runtime.activate();
    expect(metrics.render()).not.toContain("stele_transport_");
    const sessions = hosts.get("socket")!.sessionMetrics;
    expect(sessions).toBeDefined();
    sessions!.rejected++;
    expect(metrics.render()).toContain(
      'stele_transport_rejected_total{transport="socket"} 1',
    );
    await runtime.close(deadline());
  });

  it("leaves plain HTTP transports without session metrics", async () => {
    const { runtime, hosts, metrics } = setup({ http: () => ({}) }, undefined, {
      kind: "http",
      path: "/events",
    });
    await runtime.open("network");
    expect(hosts.get("http")!.sessionMetrics).toBeUndefined();
    expect(metrics.render()).not.toContain("stele_transport_");
    await runtime.close(deadline());
  });

  it("rolls back partial acquisition in reverse", async () => {
    const failure = new Error("reservation failed");
    const { runtime, closed, calls, hosts } = setup({
      first: () => ({}),
      second: () => ({
        async open() {
          await expect(
            hosts.get("first")!.dispatch("read", null),
          ).rejects.toMatchObject({
            code: "unavailable",
          });
          throw failure;
        },
      }),
      third: () => ({}),
    });
    await expect(runtime.open("network")).rejects.toBe(failure);
    expect([...hosts.keys()]).toEqual(["first", "second"]);
    expect(closed).toEqual(["second", "first"]);
    expect(calls()).toBe(0);
    expect(runtime.hasPendingWork()).toBe(false);
  });

  it("closes a late acquisition after withdrawal", async () => {
    const entered = Promise.withResolvers<TransportHost>();
    const acquired = Promise.withResolvers<void>();
    const { runtime, closed, owner, hosts } = setup({
      late: (host) => ({
        async open() {
          entered.resolve(host);
          await acquired.promise;
        },
      }),
      next: () => ({}),
    });
    const opening = runtime.open("network");
    const host = await entered.promise;
    owner.abort();
    expect(host.signal.aborted).toBe(true);
    expect(host.draining.aborted).toBe(true);
    await expect(runtime.close(performance.now())).rejects.toThrow(/deadline/i);
    expect(runtime.hasPendingWork()).toBe(true);
    expect(closed).toEqual([]);
    acquired.resolve();
    await expect(opening).rejects.toThrow();
    expect(closed).toEqual(["late"]);
    expect(hosts.has("next")).toBe(false);
    expect(() => runtime.activate()).toThrow();
    expect(runtime.accepting()).toBe(false);
    await expect(host.dispatch("read", null)).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(runtime.hasPendingWork()).toBe(false);
  });

  it("withdraws all admissions before adapter callbacks and reports cleanup errors", async () => {
    const failure = new Error("failed withdrawal");
    let during: Promise<unknown> | undefined;
    let withdrawn = 0;
    const { runtime, closed, hosts } = setup({
      first: () => ({
        withdraw() {
          during = hosts.get("second")!.dispatch("read", null);
          throw failure;
        },
      }),
      second: () => ({
        withdraw() {
          withdrawn++;
        },
      }),
    });
    await runtime.open("memory");
    expect(runtime.accepting()).toBe(false);
    runtime.activate();
    const host = hosts.get("second")!;
    expect(host.mode).toBe("memory");
    await expect(host.dispatch("read", null)).resolves.toBe("second");
    runtime.withdraw();
    expect(runtime.accepting()).toBe(false);
    expect(withdrawn).toBe(1);
    await expect(during).rejects.toMatchObject({ code: "unavailable" });
    await expect(runtime.close(deadline())).rejects.toMatchObject({
      errors: [failure],
    });
    expect(closed).toEqual(["second", "first"]);
    expect(runtime.hasPendingWork()).toBe(false);
    await runtime.close(deadline());
    expect(withdrawn).toBe(1);
  });

  it("keeps the acquisition cause and retries only outstanding releases", async () => {
    const failed = new Error("open");
    const rollback = new Error("rollback");
    let pending = true;
    const { runtime, closed } = setup({
      first: () => ({}),
      second: () => ({
        async open() {
          throw failed;
        },
        async close() {
          if (pending) throw rollback;
        },
        hasPendingWork: () => pending,
      }),
    });
    await expect(runtime.open("network")).rejects.toMatchObject({
      cause: failed,
      errors: [failed, rollback],
    });
    expect(runtime.hasPendingWork()).toBe(true);
    expect(closed).toEqual(["second", "first"]);
    pending = false;
    await runtime.close(deadline());
    expect(closed).toEqual(["second", "first", "second"]);
    expect(runtime.hasPendingWork()).toBe(false);
  });

  it.each([-1, 10])(
    "cancels overdue operations but waits for actual settlement before release (%i ms)",
    async (budget) => {
      const entered = Promise.withResolvers<OperationContext>();
      const finish = Promise.withResolvers<void>();
      const { runtime, hosts, closed } = setup(
        { local: () => ({}) },
        async (ctx) => {
          entered.resolve(ctx);
          await finish.promise;
        },
      );
      await runtime.open("memory");
      runtime.activate();
      const work = hosts.get("local")!.dispatch("read", null);
      const ctx = await entered.promise;
      runtime.withdraw();
      expect(ctx.draining.aborted).toBe(true);
      expect(ctx.signal.aborted).toBe(false);
      const cancelled = expect(work).rejects.toMatchObject({
        code: "cancelled",
      });
      const closing = expect(
        runtime.close(performance.now() + budget),
      ).rejects.toThrow(/deadline/i);
      const cancelledImmediately = ctx.signal.aborted;
      await closing;
      await cancelled;
      expect(cancelledImmediately).toBe(budget < 0);
      expect(ctx.signal.aborted).toBe(true);
      expect(closed).toEqual([]);
      expect(runtime.hasPendingWork()).toBe(true);
      finish.resolve();
      await runtime.close(deadline());
      expect(closed).toEqual(["local"]);
      expect(runtime.hasPendingWork()).toBe(false);
    },
  );

  it("preserves late release errors after the waiter's deadline", async () => {
    const release = Promise.withResolvers<void>();
    const failure = new Error("late close");
    const { runtime, closed } = setup({
      local: () => ({ close: () => release.promise }),
    });
    await runtime.open("network");
    await expect(runtime.close(performance.now() + 10)).rejects.toThrow(
      /deadline/i,
    );
    release.reject(failure);
    await vi.waitFor(() => expect(runtime.hasPendingWork()).toBe(false));
    await expect(runtime.close(deadline())).rejects.toMatchObject({
      errors: [failure],
    });
    await runtime.close(deadline());
    expect(closed).toEqual(["local"]);
  });

  it.each(["close", "rollback"])(
    "keeps withdrawal errors for %s when a concurrent waiter times out",
    async (phase) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const acquisition = new Error("acquisition failed");
      const withdrawal = new Error("withdrawal failed");
      const { runtime, closed } = setup({
        local: () => ({
          async open() {
            if (phase === "rollback") throw acquisition;
          },
          withdraw() {
            throw withdrawal;
          },
          async close() {
            entered.resolve();
            await release.promise;
          },
        }),
      });
      const opening = runtime.open("network");
      if (phase === "close") await opening;
      const owner = phase === "close" ? runtime.close(deadline()) : opening;
      await entered.promise;
      await expect(runtime.close(performance.now() + 10)).rejects.toMatchObject(
        {
          errors: [
            expect.objectContaining({
              message: expect.stringMatching(/deadline/i),
            }),
            withdrawal,
          ],
        },
      );
      release.resolve();
      await expect(owner).rejects.toMatchObject({
        errors: phase === "close" ? [withdrawal] : [acquisition, withdrawal],
      });
      await runtime.close(deadline());
      expect(closed).toEqual(["local"]);
      expect(runtime.hasPendingWork()).toBe(false);
    },
  );

  it("joins an unfinished close across concurrent callers with independent deadlines", async () => {
    const release = Promise.withResolvers<void>();
    const { runtime, closed } = setup({
      local: () => ({ close: () => release.promise }),
    });
    await runtime.open("network");
    runtime.activate();
    const first = runtime.close(deadline());
    await expect(runtime.close(performance.now() + 10)).rejects.toThrow(
      /deadline/i,
    );
    expect(runtime.hasPendingWork()).toBe(true);
    release.resolve();
    await Promise.all([first, runtime.close(deadline())]);
    expect(closed).toEqual(["local"]);
    expect(runtime.hasPendingWork()).toBe(false);
  });

  it.each(["opening", "active"])(
    "reports a fatal error once while %s",
    async (phase) => {
      const failure = new Error("listener lost");
      const { runtime, hosts, fatal, closed } = setup({
        local: (host) => ({
          async open() {
            if (phase === "opening") host.fatal(failure);
          },
        }),
      });
      if (phase === "opening") {
        await expect(runtime.open("network")).rejects.toBe(failure);
      } else {
        await runtime.open("network");
        runtime.activate();
        hosts.get("local")!.fatal(failure);
      }
      expect(runtime.accepting()).toBe(false);
      await runtime.close(deadline());
      hosts.get("local")!.fatal(new Error("stale"));
      expect(fatal).toEqual([failure]);
      expect(closed).toEqual(["local"]);
    },
  );
});
