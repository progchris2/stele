import { afterEach, describe, expect, it, vi } from "vitest";
import { CompositeApplicationModule } from "../composite-application-module";
import { withDeadline } from "../../services/deadline";
import { createApplicationComposition } from "../../composition/application.composition";
import type { Application } from "../../composition/types";
import { ConfigService } from "../../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

afterEach(() => { vi.useRealTimers(); });

describe("Late lifecycle operations (LIFE-03)", () => {
  it.each(["stop", "resource rollback", "handler rollback"] as const)(
    "retains DI during pending module cleanup after %s", async (mode) => {
      vi.useFakeTimers();
      const release = deferred();
      const entered = deferred();
      const finished = deferred();
      const events: string[] = [];
      const serviceFactory = vi.fn(() => ({ closed: false }));
      const dispose = vi.fn(async (service: { closed: boolean }) => {
        service.closed = true;
        events.push("DI");
      });
      let failStartup = mode !== "stop";
      const original = new Error("startup failure");
      const resource = {
        name: "DI-dependent cleanup",
        start: vi.fn(async () => {
          await container.resolve("service");
          if (failStartup && mode === "resource rollback") throw original;
        }),
        stop: vi.fn(async () => {
          entered.resolve();
          await release.promise;
          const service = await container.resolve<{ closed: boolean }>("service");
          expect(service.closed).toBe(false);
          expect(dispose).toHaveBeenCalledTimes(resource.stop.mock.calls.length - 1);
          events.push("module finished");
          finished.resolve();
        }),
      };
      const serverFactory = vi.fn(() => ({
        start: async () => undefined, stop: async () => undefined,
      }));
      const container = createApplicationComposition({
        configService: new ConfigService({}),
        logger: new Logger(new InMemoryLoggerAdapter("error")),
        serverFactory,
        additionalModules: [{
          name: "test", getResources: () => [resource],
          getRouteHandlers: async () => {
            if (failStartup && mode === "handler rollback") throw original;
            return {};
          },
        }],
      });
      container.register("service", serviceFactory, { dispose });
      const application = await container.resolve<Application>("application");
      const modules = await container.resolve<CompositeApplicationModule>("applicationModules");
      let operation: Promise<unknown> = Promise.resolve();
      try {
        if (mode === "stop") await application.start();
        operation = (mode === "stop" ? application.stop() : application.start()).catch((error: unknown) => error);
        await entered.promise;
        const service = await container.resolve("service");
        await vi.advanceTimersByTimeAsync(3_000);
        const failure = await operation;
        expect(failure).toBeInstanceOf(AggregateError);
        if (mode !== "stop") expect((failure as AggregateError).cause).toBeInstanceOf(Error);
        expect(modules.hasPendingCleanup()).toBe(true);
        expect(dispose).not.toHaveBeenCalled();
        await expect(application.stop()).rejects.toThrow("Failed to stop");
        await expect(application.start()).rejects.toThrow("previous module cleanup stop");
        expect(resource.stop).toHaveBeenCalledOnce();
        expect(dispose).not.toHaveBeenCalled();
        expect(await container.resolve("service")).toBe(service);
        release.resolve();
        await finished.promise;
        await vi.advanceTimersByTimeAsync(0);
        expect(modules.hasPendingCleanup()).toBe(false);
        await expect(application.start()).rejects.toThrow("previous module cleanup stop");
        await application.stop();
        await application.stop();
        expect(resource.stop).toHaveBeenCalledOnce();
        expect(dispose).toHaveBeenCalledExactlyOnceWith(service);
        expect(events).toEqual(["module finished", "DI"]);
        failStartup = false;
        await application.start();
        expect(serviceFactory).toHaveBeenCalledTimes(2);
        expect(await container.resolve("service")).not.toBe(service);
        await application.stop();
        await application.stop();
        expect(resource.stop).toHaveBeenCalledTimes(2);
        expect(dispose).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        release.resolve();
        await vi.advanceTimersByTimeAsync(3_000);
        await operation;
        await application.stop();
      }
    },
  );
  it.each([false, true])("serializes late cleanup through settlement (rollback=%s)", async rollback => {
    vi.useFakeTimers();
    const release = deferred();
    const calls: string[] = [];
    const failure = new Error("late rejection");
    const app = new CompositeApplicationModule([{
      name: "test", getRouteHandlers: async () => ({}), getResources: () => [
        { name: "dependency", start: async () => {}, stop: async () => { calls.push("dependency"); } },
        { name: "consumer", start: async () => { if (rollback) throw new Error("startup"); },
          stop: async () => { await release.promise; calls.push("consumer"); throw failure; } },
      ],
    }]);
    if (!rollback) await app.start();
    const failed = expect(rollback ? app.start() : app.stop()).rejects.toBeInstanceOf(AggregateError);
    await vi.advanceTimersByTimeAsync(3000);
    await failed;
    expect(calls).toEqual([]);
    await expect(app.stop()).rejects.toThrow("previous resource cleanup");
    release.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await expect(app.stop()).rejects.toMatchObject({ errors: [failure] });
    await app.stop();
    expect(calls).toEqual(["consumer", "dependency"]);
  });

  it("clears the deadline timer on success and failure", async () => {
    vi.useFakeTimers();
    expect(await withDeadline(async () => "ok", 100)).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
    const original = new Error("failure");
    await expect(withDeadline(async () => { throw original; }, 100)).rejects.toBe(original);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not cancel a late operation or leave a timer after its deadline", async () => {
    vi.useFakeTimers();
    const release = deferred();
    let finished = false;
    const operation = withDeadline(async () => { await release.promise; finished = true; }, 100);
    const rejected = expect(operation).rejects.toThrow("Operation deadline exceeded");
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(finished).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    release.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(finished).toBe(true);
  });

  it("refuses restart while a timed-out resource cleanup is still running", async () => {
    vi.useFakeTimers();
    const release = deferred();
    const resource = {
      name: "slow-resource",
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => { await release.promise; }),
    };
    const module = new CompositeApplicationModule([{
      name: "test", getResources: () => [resource], getRouteHandlers: async () => ({}),
    }]);
    await module.start();
    const stopping = module.stop();
    const failed = expect(stopping).rejects.toBeInstanceOf(AggregateError);
    try {
      await vi.advanceTimersByTimeAsync(3_000);
      await failed;
      await expect(module.start()).rejects.toThrow("Cannot start while previous resource cleanup is still active");
      expect(resource.start).toHaveBeenCalledOnce();
      expect(module.hasPendingCleanup()).toBe(true);
      await expect(module.stop()).rejects.toThrow("previous resource cleanup is still active");
      expect(resource.stop).toHaveBeenCalledOnce();
    } finally {
      release.resolve();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(module.hasPendingCleanup()).toBe(false);
    await module.stop();
    expect(resource.stop).toHaveBeenCalledOnce();
    await module.start();
    expect(resource.start).toHaveBeenCalledTimes(2);
    await module.stop();
    expect(resource.stop).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
