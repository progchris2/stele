import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Container, ContainerTimeoutError } from "../container";

function gate<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const observe = <T>(promise: Promise<T>) => Promise.allSettled([promise]);

describe("Container deadlines (LIFE03)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { expect(vi.getTimerCount()).toBe(0); vi.useRealTimers(); });

  it.each([0, -1, 1.5, NaN, Infinity, 2_147_483_648, Number.MAX_SAFE_INTEGER + 1])("rejects invalid budget %s", (value) => {
    expect(() => new Container({ acquisitionTimeoutMs: value })).toThrow(RangeError);
    expect(() => new Container({ disposeTimeoutMs: value })).toThrow(RangeError);
  });

  it("accepts omitted and timer-range boundary budgets", () => {
    expect(() => new Container()).not.toThrow();
    expect(() => new Container({ acquisitionTimeoutMs: 1, disposeTimeoutMs: 2_147_483_647 })).not.toThrow();
  });

  it("times out only one waiter, keeping shared late success cached and owned", async () => {
    const container = new Container({ acquisitionTimeoutMs: 10 });
    const acquired = gate<object>();
    const factory = vi.fn(() => acquired.promise);
    const dispose = vi.fn();
    container.register("resource", factory, { dispose });
    const first = observe(container.resolve("resource"));
    await vi.advanceTimersByTimeAsync(6);
    const second = container.resolve("resource");
    await vi.advanceTimersByTimeAsync(4);
    expect((await first)[0]).toMatchObject({ status: "rejected", reason: { operation: "acquisition", timeoutMs: 10 } });
    const instance = {};
    acquired.resolve(instance);
    expect(await second).toBe(instance);
    expect(await container.resolve("resource")).toBe(instance);
    expect(factory).toHaveBeenCalledOnce();
    await container.dispose();
    expect(dispose).toHaveBeenCalledExactlyOnceWith(instance);
  });

  it("bounds total root wait across sequential dependencies without timing out internal work", async () => {
    const container = new Container({ acquisitionTimeoutMs: 10 });
    const a = gate();
    const b = gate();
    const enteredB = gate();
    container.register("a", () => a.promise);
    container.register("b", () => { enteredB.resolve(); return b.promise; });
    container.register("root", async (resolver) => { await resolver.resolve("a"); await resolver.resolve("b"); return "done"; });
    const root = observe(container.resolve("root"));
    await vi.advanceTimersByTimeAsync(6);
    a.resolve();
    await enteredB.promise;
    await vi.advanceTimersByTimeAsync(4);
    expect((await root)[0]?.status).toBe("rejected");
    b.resolve();
    expect(await container.resolve("root")).toBe("done");
    await container.dispose();
  });

  it("tracks a timed-out transient's late singleton dependency through disposal", async () => {
    const container = new Container({ acquisitionTimeoutMs: 10, disposeTimeoutMs: 10 });
    const release = gate();
    const dispose = vi.fn();
    container.register("dependency", () => ({}), { dispose });
    container.register("transient", async (resolver) => { await release.promise; return resolver.resolve("dependency"); }, { singleton: false });
    const root = observe(container.resolve("transient"));
    await vi.advanceTimersByTimeAsync(10);
    expect((await root)[0]?.status).toBe("rejected");
    const closing = observe(container.dispose());
    const actual = container.pendingDisposal!;
    await vi.advanceTimersByTimeAsync(10);
    expect((await closing)[0]?.status).toBe("rejected");
    release.resolve();
    await actual;
    expect(dispose).toHaveBeenCalledOnce();
    await container.dispose();
    expect(container.pendingDisposal).toBeUndefined();
  });

  it("shares concurrent waits, bounds pending retries and serializes cleanup exactly once", async () => {
    const container = new Container({ disposeTimeoutMs: 10 });
    const release = gate();
    const entered = gate();
    const events: string[] = [];
    const factory = vi.fn(() => ({}));
    container.register("first", factory, { dispose: () => { events.push("first"); } });
    container.register("last", () => ({}), { dispose: async () => { events.push("last:start"); entered.resolve(); await release.promise; events.push("last:end"); } });
    await container.resolve("first");
    await container.resolve("last");
    const facade = container.forServices<{ first: object }>();
    const first = container.dispose();
    expect(facade.dispose()).toBe(first);
    const outcome = observe(first);
    await entered.promise;
    const actual = facade.pendingDisposal!;
    await vi.advanceTimersByTimeAsync(10);
    expect((await outcome)[0]).toMatchObject({ status: "rejected", reason: new ContainerTimeoutError("disposal", 10) });
    expect(() => container.register("new", () => 1)).toThrow("Container is disposing");
    await expect(facade.resolve("first")).rejects.toThrow("Container is disposing");
    const retry = observe(facade.dispose());
    await vi.advanceTimersByTimeAsync(10);
    expect((await retry)[0]?.status).toBe("rejected");
    expect(events).toEqual(["last:start"]);
    release.resolve();
    await actual;
    expect(events).toEqual(["last:start", "last:end", "first"]);
    await expect(container.resolve("first")).rejects.toThrow("Container is disposing");
    await facade.dispose();
    expect(facade.pendingDisposal).toBeUndefined();
    await container.resolve("first");
    expect(factory).toHaveBeenCalledTimes(2);
    await container.dispose();
    expect(events).toEqual(["last:start", "last:end", "first", "first"]);
  });

  it("retains a hung factory and observes late rejection without duplicate acquisition", async () => {
    const container = new Container({ acquisitionTimeoutMs: 10, disposeTimeoutMs: 10 });
    const acquired = gate();
    const factory = vi.fn(() => acquired.promise);
    container.register("hung", factory);
    const root = observe(container.resolve("hung"));
    await vi.advanceTimersByTimeAsync(10);
    expect((await root)[0]?.status).toBe("rejected");
    const another = observe(container.resolve("hung"));
    const closing = observe(container.dispose());
    const actual = container.pendingDisposal!;
    await vi.advanceTimersByTimeAsync(10);
    expect((await another)[0]?.status).toBe("rejected");
    expect((await closing)[0]?.status).toBe("rejected");
    expect(factory).toHaveBeenCalledOnce();
    acquired.reject(new Error("late factory failure"));
    await actual;
    await container.dispose();
    container.register("hung", () => "recovered");
    expect(await container.resolve("hung")).toBe("recovered");
    await container.dispose();
  });

  it("evicts only an actual late acquisition failure and permits a fresh retry", async () => {
    const container = new Container({ acquisitionTimeoutMs: 10 });
    const acquired = gate<string>();
    const factory = vi.fn(() => acquired.promise);
    container.register("resource", factory);
    const root = observe(container.resolve("resource"));
    await vi.advanceTimersByTimeAsync(10);
    expect((await root)[0]?.status).toBe("rejected");
    const second = observe(container.resolve("resource"));
    const failure = new Error("late failure");
    acquired.reject(failure);
    expect(await second).toEqual([{ status: "rejected", reason: failure }]);
    factory.mockImplementation(() => Promise.resolve("fresh"));
    expect(await container.resolve("resource")).toBe("fresh");
    expect(factory).toHaveBeenCalledTimes(2);
    await container.dispose();
  });

  it.each([
    { fails: false, timedOut: false },
    { fails: true, timedOut: false },
    { fails: false, timedOut: true },
    { fails: true, timedOut: true },
  ])("atomically reopens after finalization (failure=$fails, timeout retry=$timedOut)", async ({ fails, timedOut }) => {
    const container = new Container({ disposeTimeoutMs: 100 });
    const release = gate();
    const failure = new Error("first cleanup failed");
    const factory = vi.fn(() => ({}));
    const cleanup = vi.fn(async () => {
      if (cleanup.mock.calls.length === 1) {
        await release.promise;
        if (fails) throw failure;
      }
    });
    container.register("resource", factory, { dispose: cleanup });
    await container.resolve("resource");
    const first = container.dispose();
    const firstOutcome = observe(first);
    const actual = container.pendingDisposal!;
    const actualOutcome = observe(actual);
    if (timedOut) {
      await vi.advanceTimersByTimeAsync(100);
      expect((await firstOutcome)[0]).toMatchObject({ status: "rejected", reason: { operation: "disposal" } });
      release.resolve();
      await actualOutcome;
    }

    const reopened = gate<{
      acquisition: Promise<PromiseSettledResult<unknown>[]>;
      second: Promise<void>;
      secondOutcome: Promise<PromiseSettledResult<void>[]>;
      actual: Promise<void> | undefined;
    }>();
    const reacquire = () => queueMicrotask(() => {
      const acquisition = observe(container.resolve("resource"));
      const second = container.dispose();
      reopened.resolve({ acquisition, second, secondOutcome: observe(second), actual: container.pendingDisposal });
    });
    // For bounded completion this runs between wait.then and its old finally.
    // For an already-settled retry, register before dispose queues finalization.
    actual.then(reacquire, reacquire);
    const finalizing = timedOut ? container.dispose() : first;
    const finalOutcome = observe(finalizing);
    if (!timedOut) release.resolve();

    const next = await reopened.promise;
    const outcome = (await finalOutcome)[0];
    if (fails) expect(outcome).toMatchObject({ status: "rejected", reason: { errors: [failure] } });
    else expect(outcome?.status).toBe("fulfilled");
    expect(next.second).not.toBe(finalizing);
    expect(next.actual).toBeDefined();
    expect(next.actual).not.toBe(actual);
    expect((await next.acquisition)[0]?.status).toBe("fulfilled");
    expect((await next.secondOutcome)[0]?.status).toBe("fulfilled");
    expect(factory).toHaveBeenCalledTimes(2);
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(container.pendingDisposal).toBeUndefined();
    await container.dispose();
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it("reports the original actual cleanup failure on retry, then reopens without repeating cleanup", async () => {
    const container = new Container({ disposeTimeoutMs: 10 });
    const release = gate();
    const failure = new Error("late cleanup failure");
    const dispose = vi.fn(async () => { await release.promise; throw failure; });
    container.register("resource", () => ({}), { dispose });
    await container.resolve("resource");
    const closing = observe(container.dispose());
    const actual = observe(container.pendingDisposal!);
    await vi.advanceTimersByTimeAsync(10);
    expect((await closing)[0]?.status).toBe("rejected");
    release.resolve();
    const outcome = (await actual)[0];
    expect(outcome).toMatchObject({ status: "rejected", reason: { errors: [failure] } });
    const retry = (await observe(container.dispose()))[0];
    expect(retry).toEqual(outcome);
    if (retry?.status === "rejected" && outcome?.status === "rejected") expect(retry.reason).toBe(outcome.reason);
    expect(container.pendingDisposal).toBeUndefined();
    await container.dispose();
    expect(dispose).toHaveBeenCalledOnce();
    container.register("resource", () => "new");
    expect(await container.resolve("resource")).toBe("new");
    await container.dispose();
  });
});
