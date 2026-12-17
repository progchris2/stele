import { describe, expect, it, vi } from "vitest";

const mock = vi.fn;
import { booleanProbe, BoundedProbe, Readiness } from "../services/readiness";

describe("health probes", () => {
  it("preserves rejection-based probes and supports explicit boolean predicates", async () => {
    expect(await new Readiness([() => false]).check()).toBe(true);
    expect(await new Readiness([booleanProbe(async () => false)]).check()).toBe(false);
    expect(await new Readiness([booleanProbe(() => true)]).check()).toBe(true);
    expect(await new Readiness([booleanProbe(() => { throw new Error("unavailable"); })]).check()).toBe(false);
  });

  it.each(["resolve", "reject"] as const)(
    "bounds raw-operation subscriptions across 100 timed-out retries and recovers after late %s",
    async (settlement) => {
      vi.useFakeTimers();
      let subscriptionSpy: ReturnType<typeof vi.spyOn> | undefined;
      let rawSubscriptions: ReturnType<typeof vi.spyOn> | undefined;
      try {
        let resolve!: () => void;
        let reject!: (error: Error) => void;
        const raw = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
        rawSubscriptions = vi.spyOn(raw, "then");
        const driver = mock(() => raw);
        const probe = new BoundedProbe(driver, 20, 50);
        const first = probe.check();
        // Observe the normalized operation, not just the driver's promise:
        // Promise.race retains reactions on this pending promise after timeout.
        const operation = (probe as unknown as { pending: Promise<boolean> }).pending;
        expect(operation).toBeDefined();
        subscriptionSpy = vi.spyOn(operation, "then");
        await vi.advanceTimersByTimeAsync(20);
        expect(await first).toBe(false);
        const subscriptions = subscriptionSpy.mock.calls.length;
        const rawSubscriptionCount = rawSubscriptions.mock.calls.length;
        expect(rawSubscriptionCount).toBeGreaterThan(0);
        expect(rawSubscriptionCount).toBeLessThanOrEqual(2);
        const timerSpy = vi.spyOn(globalThis, "setTimeout");
        try {
          for (let retry = 0; retry < 100; retry++) {
            const result = probe.check();
            await vi.advanceTimersByTimeAsync(20);
            expect(await result).toBe(false);
            expect(vi.getTimerCount()).toBe(0);
          }
          expect(subscriptionSpy.mock.calls.length).toBe(subscriptions);
          expect(timerSpy).not.toHaveBeenCalled();
          expect(driver).toHaveBeenCalledTimes(1);
          expect(rawSubscriptions).toHaveBeenCalledTimes(rawSubscriptionCount);
        } finally { timerSpy.mockRestore(); }
        if (settlement === "resolve") resolve();
        else reject(new Error("late dependency failure"));
        await vi.advanceTimersByTimeAsync(0);
        expect(await probe.check()).toBe(settlement === "resolve");
        expect(driver).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        driver.mockImplementation(() => Promise.resolve());
        await vi.advanceTimersByTimeAsync(51);
        expect(await probe.check()).toBe(true);
        expect(driver).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        subscriptionSpy?.mockRestore();
        rawSubscriptions?.mockRestore();
        vi.useRealTimers();
      }
    },
  );
  it("withdraws admission before probing and after an in-flight probe completes", async () => {
    let admitted = false;
    let finish!: () => void;
    const probe = mock(() => new Promise<void>((resolve) => { finish = resolve; }));
    const health = new Readiness([probe], 100, 250, () => admitted);
    expect(await health.check()).toBe(false);
    expect(probe).not.toHaveBeenCalled();
    admitted = true;
    const pending = health.ready();
    await Promise.resolve();
    admitted = false;
    finish();
    expect((await pending).status).toBe(503);
    expect(await health.check()).toBe(false);
    admitted = true;
    expect(await health.check()).toBe(true);
  });

  it("cleans budget timers for success, mixed failures, timeout and late rejection", async () => {
    vi.useFakeTimers();
    try {
      let rejectLate!: (error: Error) => void;
      const hung = mock(() => new Promise<void>((_, reject) => { rejectLate = reject; }));
      const health = new Readiness([
        () => { throw new Error("sync secret"); },
        () => Promise.reject(new Error("async secret")),
        hung,
      ], 20, 0);
      const pending = health.ready();
      await vi.advanceTimersByTimeAsync(20);
      expect((await pending).status).toBe(503);
      expect(vi.getTimerCount()).toBe(0);
      const retry = health.ready();
      await vi.advanceTimersByTimeAsync(20);
      expect((await retry).status).toBe(503);
      expect(hung).toHaveBeenCalledTimes(1);
      rejectLate(new Error("late secret"));
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(await new Readiness([() => undefined], 20, 0).check()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps liveness independent and hides dependency failures", async () => {
    let available = false;
    const health = new Readiness(
      [
        async () => {
          if (!available) throw new Error("password=secret internal address");
        },
      ],
      20,
      0,
    );
    expect(health.live().status).toBe(200);
    const failed = await health.ready();
    expect(failed.status).toBe(503);
    expect(failed.headers.get("Cache-Control")).toBe("no-store");
    expect(await failed.text()).toBe('{"status":"unavailable"}');
    available = true;
    expect((await health.ready()).status).toBe(200);
  });

  it("bounds latency and never multiplies hung operations after timeout", async () => {
    let finish!: () => void;
    const probe = mock(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const health = new Readiness([probe], 25, 0);
    const start = Date.now();
    expect(
      (
        await Promise.all(Array.from({ length: 100 }, () => health.ready()))
      ).every((r) => r.status === 503),
    ).toBe(true);
    expect(Date.now() - start).toBeLessThan(250);
    await health.ready();
    expect(probe).toHaveBeenCalledTimes(1);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("caches brief results and checks dependencies in parallel", async () => {
    const probes = Array.from({ length: 3 }, () => mock(async () => {}));
    const health = new Readiness(probes);
    await health.ready();
    await health.ready();
    for (const probe of probes) expect(probe).toHaveBeenCalledTimes(1);
  });
});
