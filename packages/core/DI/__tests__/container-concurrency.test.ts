import { describe, expect, it, vi } from "vitest";
import { Container } from "../container";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

// Bound a deadlock reproduction without leaving a timer or an unhandled rejection.
async function within<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("DI operation did not settle within 250 ms")), 250);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

describe("Container concurrent ownership (DI-02)", () => {
  it("rejects a cycle between simultaneous root resolutions instead of deadlocking", async () => {
    const container = new Container();
    container.register("a", (resolver) => resolver.resolve("b"));
    container.register("b", (resolver) => resolver.resolve("a"));

    const outcomes = await within(Promise.allSettled([
      container.resolve("a"),
      container.resolve("b"),
    ]));

    for (const outcome of outcomes) {
      expect(outcome.status).toBe("rejected");
      if (outcome.status === "rejected") {
        expect(outcome.reason).toBeInstanceOf(Error);
        expect((outcome.reason as Error).message).toContain("Circular dependency");
      }
    }
  });

  it("recovers after a concurrent cycle is rejected and a provider is replaced", async () => {
    const container = new Container();
    container.register("a", (resolver) => resolver.resolve("b"));
    container.register("b", (resolver) => resolver.resolve("c"));
    container.register("c", (resolver) => resolver.resolve("a"));

    const outcomes = await within(Promise.allSettled([
      container.resolve("a"), container.resolve("b"), container.resolve("c"),
    ]));
    expect(outcomes.every((outcome) => outcome.status === "rejected")).toBe(true);
    const instance = {};
    container.register("c", () => instance);
    expect(await within(Promise.all([
      container.resolve("a"), container.resolve("b"), container.resolve("c"),
    ]))).toEqual([instance, instance, instance]);
    await container.dispose();
  });

  it("allows independent roots to share an in-flight dependency without reporting a cycle", async () => {
    const container = new Container();
    const started = deferred<void>();
    const acquired = deferred<object>();
    const factory = vi.fn(() => {
      started.resolve();
      return acquired.promise;
    });
    container.register("shared", factory);
    container.register("a", (resolver) => resolver.resolve("shared"));
    container.register("b", (resolver) => resolver.resolve("shared"));

    const roots = Promise.all([container.resolve("a"), container.resolve("b")]);
    await within(started.promise);
    const instance = {};
    acquired.resolve(instance);

    expect(await within(roots)).toEqual([instance, instance]);
    expect(factory).toHaveBeenCalledOnce();
    await container.dispose();
  });

  it("waits for an in-flight acquisition and its cleanup before dispose completes", async () => {
    const container = new Container();
    const started = deferred<void>();
    const acquired = deferred<object>();
    const cleanupStarted = deferred<void>();
    const cleanupFinished = deferred<void>();
    const instance = {};
    const dispose = vi.fn(async (value: object) => {
      expect(value).toBe(instance);
      cleanupStarted.resolve();
      await cleanupFinished.promise;
    });
    container.register("connection", () => {
      started.resolve();
      return acquired.promise;
    }, { dispose });

    const resolution = container.resolve("connection");
    await within(started.promise);
    let closed = false;
    const closing = container.dispose().then(() => { closed = true; });
    const observedClosing = Promise.allSettled([closing]);

    try {
      // Give an incorrectly immediate dispose a chance to expose its result.
      await Promise.resolve();
      await Promise.resolve();
      expect(closed).toBeFalsy();
      acquired.resolve(instance);
      await within(cleanupStarted.promise);
      expect(closed).toBeFalsy();
      cleanupFinished.resolve();
      await within(closing);
      expect(dispose).toHaveBeenCalledOnce();
    } finally {
      acquired.resolve(instance);
      cleanupFinished.resolve();
      await within(Promise.allSettled([resolution, observedClosing]));
      await within(container.dispose());
    }

    await container.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  });
});
