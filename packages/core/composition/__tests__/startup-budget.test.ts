import { afterEach, describe, expect, it, vi } from "vitest";
import { createApplicationComposition, StartupTimeoutError } from "../application.composition";
import type { Application } from "../types";
import { CompositeApplicationModule } from "../../modules/composite-application-module";
import { ConfigService } from "../../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => vi.useRealTimers());

function contains(error: unknown, original: unknown): boolean {
  return error === original || (error instanceof AggregateError &&
    (contains(error.cause, original) || error.errors.some((item) => contains(item, original))));
}

describe("total startup budget", () => {
  it.each([0, -1, 1.5, NaN, Infinity, 2_147_483_648])("rejects invalid budget %s", (startupTimeoutMs) => {
    expect(() => createApplicationComposition({ startupTimeoutMs })).toThrow(RangeError);
  });
  it("accepts the maximum timer budget", () => {
    expect(() => createApplicationComposition({ startupTimeoutMs: 2_147_483_647 })).not.toThrow();
  });

  for (const phase of ["resources", "routes", "server"] as const) {
    for (const rejects of [false, true]) {
      it(`retains hung ${phase}, late ${rejects ? "rejection" : "success"}, and quarantines restart`, async () => {
        vi.useFakeTimers();
        const entered = gate();
        const release = gate();
        const original = new Error("late acquisition failure");
        const events: string[] = [];
        let firstAttempt = true;
        const wait = async () => {
          if (!firstAttempt) return;
          firstAttempt = false;
          entered.resolve();
          await release.promise;
          expect(await container.resolve("owned")).toBe(owned);
          if (rejects) throw original;
        };
        const owned = {};
        const dispose = vi.fn(async () => { events.push("DI"); });
        const resourceStop = vi.fn(async () => {
          expect(await container.resolve("owned")).toBe(owned);
          events.push("resource");
        });
        const nextResource = vi.fn(async () => undefined);
        const nextHandlers = vi.fn(async () => ({}));
        const serverStop = vi.fn(async () => { events.push("server"); });
        const serverFactory = vi.fn(() => ({
          start: async () => { if (phase === "server") await wait(); }, stop: serverStop,
        }));
        const container = createApplicationComposition({
          startupTimeoutMs: 100,
          configService: new ConfigService({}), logger: new Logger(new InMemoryLoggerAdapter("error")),
          serverFactory,
          additionalModules: [{
            name: "gated", getResources: () => [
              { name: "first", start: async () => { await container.resolve("owned"); if (phase === "resources") await wait(); }, stop: resourceStop },
              { name: "next", start: nextResource, stop: async () => undefined },
            ],
            getRouteHandlers: async () => { if (phase === "routes") await wait(); return {}; },
          }, { name: "next", getResources: () => [], getRouteHandlers: nextHandlers }],
        });
        container.register("owned", () => owned, { dispose });
        const app = await container.resolve<Application>("application");
        const first = app.start();
        expect(app.start()).toBe(first);
        const outcome = first.catch((error: unknown) => error);
        await entered.promise;
        const stopping = app.stop();
        expect(app.stop()).toBe(stopping);
        const stopOutcome = stopping.catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(100);
        expect(await outcome).toBeInstanceOf(StartupTimeoutError);
        expect(await stopOutcome).toBeInstanceOf(Error);
        await expect(app.stop()).rejects.toThrow("still active");
        await expect(app.start()).rejects.toThrow("startup stop retry");
        expect(resourceStop).not.toHaveBeenCalled();
        expect(serverStop).not.toHaveBeenCalled();
        expect(dispose).not.toHaveBeenCalled();
        release.resolve();
        await vi.advanceTimersByTimeAsync(0);
        await expect(app.start()).rejects.toThrow("startup stop retry");
        if (rejects) {
          const late = await app.stop().catch((error: unknown) => error);
          expect(contains(late, original)).toBe(true);
          await expect(app.start()).rejects.toThrow("startup stop retry");
        }
        await app.stop();
        await app.stop();
        expect(resourceStop).toHaveBeenCalledOnce();
        expect(dispose).toHaveBeenCalledOnce();
        expect(events).toEqual(phase === "server" ? ["server", "resource", "DI"] : ["resource", "DI"]);
        if (phase === "resources") expect(nextResource).not.toHaveBeenCalled();
        if (phase === "routes") expect(nextHandlers).not.toHaveBeenCalled();
        if (phase !== "server") expect(serverFactory).not.toHaveBeenCalled();
        else expect(serverStop).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
        await app.start();
        await app.stop();
      });
    }
  }

  it("applies the application deadline to an externally initiated shared resource startup", async () => {
    vi.useFakeTimers();
    const entered = gate();
    const release = gate();
    const cleanupEntered = gate();
    const cleanupRelease = gate();
    const events: string[] = [];
    const owned = {};
    const dispose = vi.fn(async () => { events.push("DI"); });
    const firstStart = vi.fn(async () => {
      expect(await container.resolve("owned")).toBe(owned);
      entered.resolve();
      await release.promise;
      expect(await container.resolve("owned")).toBe(owned);
      events.push("acquired");
    });
    const firstStop = vi.fn(async () => {
      events.push("cleanup entered");
      cleanupEntered.resolve();
      await cleanupRelease.promise;
      expect(await container.resolve("owned")).toBe(owned);
      events.push("resource");
    });
    const secondStart = vi.fn(async () => undefined);
    const secondStop = vi.fn(async () => undefined);
    const handlers = vi.fn(async () => ({}));
    const serverFactory = vi.fn(() => ({ start: async () => undefined, stop: async () => undefined }));
    const container = createApplicationComposition({
      startupTimeoutMs: 100, configService: new ConfigService({}),
      logger: new Logger(new InMemoryLoggerAdapter("error")), serverFactory,
      additionalModules: [{ name: "external", getResources: () => [
        { name: "first", start: firstStart, stop: firstStop },
        { name: "second", start: secondStart, stop: secondStop },
      ], getRouteHandlers: handlers }],
    });
    container.register("owned", () => owned, { dispose });
    const modules = await container.resolve<CompositeApplicationModule>("applicationModules");
    const app = await container.resolve<Application>("application");
    const externalOutcome = modules.start().catch((error: unknown) => error);
    await entered.promise;
    const startup = app.start();
    expect(app.start()).toBe(startup);
    const outcome = startup.catch((error: unknown) => error);
    try {
      await vi.advanceTimersByTimeAsync(100);
      const timeout = await outcome;
      expect(timeout).toBeInstanceOf(StartupTimeoutError);
      await expect(app.stop()).rejects.toThrow("still active");
      expect(firstStop).not.toHaveBeenCalled();
      expect(dispose).not.toHaveBeenCalled();
      release.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(secondStart).not.toHaveBeenCalled();
      await cleanupEntered.promise;
      await expect(app.stop()).rejects.toThrow("still active");
      await expect(app.start()).rejects.toThrow("startup stop retry");
      expect(dispose).not.toHaveBeenCalled();
      expect(await container.resolve("owned")).toBe(owned);
      cleanupRelease.resolve();
      expect(await externalOutcome).toBe(timeout);
      await vi.advanceTimersByTimeAsync(0);
      await expect(app.start()).rejects.toThrow("startup stop retry");
      await app.stop();
      await app.stop();
      expect(firstStart).toHaveBeenCalledOnce();
      expect(firstStop).toHaveBeenCalledOnce();
      expect(secondStart).not.toHaveBeenCalled();
      expect(secondStop).not.toHaveBeenCalled();
      expect(handlers).not.toHaveBeenCalled();
      expect(serverFactory).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledOnce();
      expect(events).toEqual(["acquired", "cleanup entered", "resource", "DI"]);
      expect(vi.getTimerCount()).toBe(0);
      // Joining checks belong to one acquisition only, not future explicit retries.
      await app.start();
      expect(secondStart).toHaveBeenCalledOnce();
      await app.stop();
    } finally {
      release.resolve();
      cleanupRelease.resolve();
      await vi.advanceTimersByTimeAsync(3_000);
      await externalOutcome;
      await outcome;
      await app.stop().catch(() => undefined);
    }
  });

  it("keeps concurrent handler construction independent and honors each invocation's guard", async () => {
    const release = gate();
    const firstHandlers = vi.fn(async () => { await release.promise; return {}; });
    const nextHandlers = vi.fn(async () => ({}));
    const modules = new CompositeApplicationModule([
      { name: "first", getResources: () => [], getRouteHandlers: firstHandlers },
      { name: "next", getResources: () => [], getRouteHandlers: nextHandlers },
    ]);
    let expired = false;
    const timeout = new Error("handler deadline");
    const external = modules.getRouteHandlers();
    const guarded = modules.getRouteHandlers(() => { if (expired) throw timeout; });
    const outcome = guarded.catch((error: unknown) => error);
    expect(firstHandlers).toHaveBeenCalledTimes(2);
    expired = true;
    release.resolve();
    expect(await outcome).toBe(timeout);
    await external;
    // Only the unguarded independent invocation admits the next handler module.
    expect(nextHandlers).toHaveBeenCalledOnce();
  });

  it.each([false, true])("clears the timer and preserves early startup failure=%s", async (fails) => {
    vi.useFakeTimers();
    const original = new Error("early startup failure");
    const resourceStop = vi.fn(async () => undefined);
    const container = createApplicationComposition({
      startupTimeoutMs: 100, configService: new ConfigService({}),
      logger: new Logger(new InMemoryLoggerAdapter("error")),
      additionalModules: [{ name: "test", getResources: () => [{
        name: "r", start: async () => { if (fails) throw original; }, stop: resourceStop,
      }], getRouteHandlers: async () => ({}) }],
      serverFactory: () => ({ start: async () => undefined, stop: async () => undefined }),
    });
    const app = await container.resolve<Application>("application");
    if (fails) await expect(app.start()).rejects.toBe(original);
    else await app.start();
    expect(vi.getTimerCount()).toBe(0);
    await app.stop();
    expect(resourceStop).toHaveBeenCalledOnce();
  });

  it.each([false, true])("retains hung server rollback and its late failure=%s", async (fails) => {
    vi.useFakeTimers();
    const entered = gate();
    const release = gate();
    const original = new Error("server startup failed");
    const cleanupError = new Error("server stop failed");
    const resourceStop = vi.fn(async () => undefined);
    const dispose = vi.fn(async () => undefined);
    const serverStop = vi.fn(async () => {
      entered.resolve(); await release.promise;
      if (fails) throw cleanupError;
    });
    const container = createApplicationComposition({
      startupTimeoutMs: 100, configService: new ConfigService({}),
      logger: new Logger(new InMemoryLoggerAdapter("error")),
      additionalModules: [{ name: "test", getResources: () => [{
        name: "r", start: async () => { await container.resolve("owned"); }, stop: resourceStop,
      }], getRouteHandlers: async () => ({}) }],
      serverFactory: () => ({ start: async () => { throw original; }, stop: serverStop, hasPendingWork: () => false }),
    });
    container.register("owned", () => ({}), { dispose });
    const app = await container.resolve<Application>("application");
    const outcome = app.start().catch((error: unknown) => error);
    await entered.promise;
    await vi.advanceTimersByTimeAsync(100);
    expect(await outcome).toBeInstanceOf(StartupTimeoutError);
    await expect(app.stop()).rejects.toThrow("still active");
    expect(resourceStop).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    release.resolve();
    await vi.advanceTimersByTimeAsync(0);
    const retained = await app.stop().catch((error: unknown) => error);
    expect(contains(retained, original)).toBe(true);
    if (fails) expect(contains(retained, cleanupError)).toBe(true);
    await app.stop();
    expect(serverStop).toHaveBeenCalledOnce();
    expect(resourceStop).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses one budget across all three phases", async () => {
    vi.useFakeTimers();
    const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 40));
    const serverStop = vi.fn(async () => undefined);
    const resourceStop = vi.fn(async () => undefined);
    const container = createApplicationComposition({
      startupTimeoutMs: 100, configService: new ConfigService({}),
      logger: new Logger(new InMemoryLoggerAdapter("error")),
      additionalModules: [{ name: "test", getResources: () => [{ name: "r", start: delay, stop: resourceStop }], getRouteHandlers: async () => { await delay(); return {}; } }],
      serverFactory: () => ({ start: delay, stop: serverStop }),
    });
    const app = await container.resolve<Application>("application");
    const outcome = app.start().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(99);
    expect(serverStop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBeInstanceOf(StartupTimeoutError);
    await expect(app.stop()).rejects.toThrow("still active");
    await vi.advanceTimersByTimeAsync(20);
    await app.stop();
    expect(serverStop).toHaveBeenCalledOnce();
    expect(resourceStop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])("retains composite internal rollback and late cleanup failure=%s", async (cleanupFails) => {
    vi.useFakeTimers();
    const entered = gate();
    const release = gate();
    const startupError = new Error("original startup failure");
    const cleanupError = new Error("late cleanup failure");
    const owned = {};
    const dispose = vi.fn(async () => undefined);
    const resourceStop = vi.fn(async () => {
      entered.resolve(); await release.promise;
      expect(await container.resolve("owned")).toBe(owned);
      if (cleanupFails) throw cleanupError;
    });
    const container = createApplicationComposition({
      startupTimeoutMs: 100, configService: new ConfigService({}), logger: new Logger(new InMemoryLoggerAdapter("error")),
      additionalModules: [{ name: "test", getResources: () => [{ name: "r", start: async () => { await container.resolve("owned"); throw startupError; }, stop: resourceStop }], getRouteHandlers: async () => ({}) }],
    });
    container.register("owned", () => owned, { dispose });
    const app = await container.resolve<Application>("application");
    const outcome = app.start().catch((error: unknown) => error);
    await entered.promise;
    await vi.advanceTimersByTimeAsync(100);
    expect(await outcome).toBeInstanceOf(StartupTimeoutError);
    await expect(app.stop()).rejects.toThrow("still active");
    expect(dispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_900);
    expect(dispose).not.toHaveBeenCalled();
    const retained = await app.stop().catch((error: unknown) => error);
    expect(contains(retained, startupError)).toBe(true);
    release.resolve();
    await vi.advanceTimersByTimeAsync(0);
    if (cleanupFails) {
      const error = await app.stop().catch((error: unknown) => error);
      expect(contains(error, cleanupError)).toBe(true);
    }
    await app.stop();
    expect(resourceStop).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
