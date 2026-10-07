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
  it("waits for an active transient factory before disposing its later singleton dependency", async () => {
    const container = new Container();
    const entered = deferred<void>();
    const release = deferred<void>();
    const events: string[] = [];
    const transientDispose = vi.fn();
    container.register("held", () => ({}), { dispose: () => { events.push("held disposed"); } });
    await container.resolve("held");
    container.register("dependency", () => {
      events.push("dependency acquired");
      return {};
    }, { dispose: () => { events.push("dependency disposed"); } });
    container.register("transient", async (resolver) => {
      entered.resolve();
      await release.promise;
      return resolver.resolve("dependency");
    }, { singleton: false, dispose: transientDispose });
    const resolving = container.resolve("transient");
    await within(entered.promise);
    const closing = container.dispose();
    try {
      await Promise.resolve();
      await Promise.resolve();
      expect(events).toEqual([]);
    } finally {
      release.resolve();
      await within(Promise.allSettled([resolving, closing]));
    }
    await resolving;
    await closing;
    expect(events).toEqual(["dependency acquired", "dependency disposed", "held disposed"]);
    expect(transientDispose).not.toHaveBeenCalled();
    await container.dispose();
    expect(events).toHaveLength(3);
  });
  it("rejects provider registration during dispose without changing the existing registration", async () => {
    const container = new Container();
    const entered = deferred<void>();
    const release = deferred<void>();
    container.register("value", () => "original", { dispose: async () => {
      entered.resolve();
      await release.promise;
    } });
    await container.resolve("value");
    const closing = container.dispose();
    await within(entered.promise);
    try {
      expect(() => container.register("value", () => "replacement")).toThrow("Container is disposing");
      expect(() => container.forServices<{ extra: string }>().register("extra", () => "new")).toThrow("Container is disposing");
      expect(container.has("extra")).toBe(false);
    } finally {
      release.resolve();
      await within(closing);
    }
    expect(await container.resolve("value")).toBe("original");
    container.register("value", () => "replacement");
    expect(await container.resolve("value")).toBe("replacement");
    await container.dispose();
  });

  it("rejects an escaped resolver from a completed factory while disposing", async () => {
    const container = new Container();
    const entered = deferred<void>();
    const release = deferred<void>();
    const dependency = vi.fn(() => ({}));
    container.register("dependency", dependency);
    container.register("resolver", (resolver) => resolver, { dispose: async () => {
      entered.resolve();
      await release.promise;
    } });
    const resolver = await container.resolve<import("../container").Resolver>("resolver");
    const closing = container.dispose();
    await within(entered.promise);
    try {
      await expect(resolver.resolve("dependency")).rejects.toThrow("Container is disposing");
      expect(dependency).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await within(closing);
    }
    await container.dispose();
  });
  it("shares one cleanup operation and its failure between concurrent dispose callers", async () => {
    const container = new Container();
    const entered = deferred<void>();
    const release = deferred<void>();
    const original = new Error("cleanup failed");
    const dispose = vi.fn(async () => {
      entered.resolve();
      await release.promise;
      throw original;
    });
    container.register("resource", () => ({}), { dispose });
    await container.resolve("resource");
    const first = container.dispose();
    const observedFirst = Promise.allSettled([first]);
    await within(entered.promise);
    const second = container.dispose();
    const observedSecond = Promise.allSettled([second]);
    try {
      expect(second).toBe(first);
    } finally {
      release.resolve();
      await within(Promise.all([observedFirst, observedSecond]));
    }
    const outcomes = await Promise.allSettled([first, second]);
    expect(outcomes[0]?.status).toBe("rejected");
    expect(outcomes[1]).toEqual(outcomes[0]);
    if (outcomes[0]?.status === "rejected") {
      expect(outcomes[0].reason).toBeInstanceOf(AggregateError);
      expect(outcomes[0].reason.errors).toEqual([original]);
    }
    expect(dispose).toHaveBeenCalledOnce();
    await container.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("rejects external resolutions during cleanup and allows fresh instances afterwards", async () => {
    const container = new Container();
    const entered = deferred<void>();
    const release = deferred<void>();
    const factory = vi.fn(() => ({}));
    container.register("resource", factory, { dispose: async () => {
      entered.resolve();
      await release.promise;
    } });
    const first = await container.resolve("resource");
    const closing = container.dispose();
    await within(entered.promise);
    try {
      await expect(container.resolve("resource")).rejects.toThrow("Container is disposing");
      expect(factory).toHaveBeenCalledOnce();
    } finally {
      release.resolve();
      await within(closing);
    }
    expect(await container.resolve("resource")).not.toBe(first);
    expect(factory).toHaveBeenCalledTimes(2);
    await container.dispose();
  });

  it("lets an already engaged factory resolve its dependencies while external roots are refused", async () => {
    const container = new Container();
    const entered = deferred<void>();
    const release = deferred<void>();
    const events: string[] = [];
    const dependency = {};
    const dependencyFactory = vi.fn(() => dependency);
    container.register("dependency", dependencyFactory, { dispose: () => { events.push("dependency"); } });
    container.register("parent", async (resolver) => {
      entered.resolve();
      await release.promise;
      return { dependency: await resolver.resolve("dependency") };
    }, { dispose: () => { events.push("parent"); } });
    const resolving = container.resolve<{ dependency: object }>("parent");
    await within(entered.promise);
    const closing = container.dispose();
    try {
      await expect(container.resolve("dependency")).rejects.toThrow("Container is disposing");
      expect(dependencyFactory).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await within(Promise.allSettled([resolving, closing]));
    }
    expect((await resolving).dependency).toBe(dependency);
    expect(dependencyFactory).toHaveBeenCalledOnce();
    expect(events).toEqual(["parent", "dependency"]);
  });

  it("continues cleanup when an in-flight acquisition fails and permits retry afterwards", async () => {
    const container = new Container();
    const entered = deferred<void>();
    const release = deferred<void>();
    const original = new Error("acquisition failed");
    const dispose = vi.fn();
    container.register("healthy", () => ({}), { dispose });
    await container.resolve("healthy");
    container.register("failing", async () => {
      entered.resolve();
      await release.promise;
      throw original;
    });
    const resolving = container.resolve("failing");
    const observed = Promise.allSettled([resolving]);
    await within(entered.promise);
    const closing = container.dispose();
    release.resolve();
    expect(await within(observed)).toEqual([{ status: "rejected", reason: original }]);
    await within(closing);
    expect(dispose).toHaveBeenCalledOnce();
    container.register("failing", () => "recovered");
    expect(await container.resolve("failing")).toBe("recovered");
    await container.dispose();
  });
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
