import { describe, expect, it, vi } from "vitest";
import { Container, Provider } from "../container";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Feature: Container", () => {
  it("Container is defined", () => {
    expect(Container).toBeDefined();
  });

  describe("registration and lookup", () => {
    it("checks if a provider is registered with has", () => {
      const container = new Container();
      container.register("exists", () => "hello");

      expect(container.has("missing")).toBe(false);
      expect(container.has("exists")).toBe(true);
    });

    it("rejects with an explicit error for an unknown key", async () => {
      const container = new Container();

      await expect(container.resolve("missing")).rejects.toThrow(
        'No provider registered for "missing"',
      );
    });

    it("does not throw synchronously for an unknown key", () => {
      const container = new Container();

      expect(() => container.resolve("missing").catch(() => {})).not.toThrow();
    });
  });

  describe("singleton behaviour", () => {
    it("resolves singleton providers once by default", async () => {
      const container = new Container();
      let calls = 0;

      container.register("value", () => {
        calls += 1;
        return { ok: true };
      });

      const first = await container.resolve<{ ok: boolean }>("value");
      const second = await container.resolve<{ ok: boolean }>("value");

      expect(first).toBe(second);
      expect(calls).toBe(1);
    });

    it("treats an undefined singleton option as singleton", async () => {
      const container = new Container();
      let calls = 0;
      container.register(
        "value",
        () => {
          calls += 1;
          return {};
        },
        { singleton: undefined },
      );

      expect(await container.resolve("value")).toBe(
        await container.resolve("value"),
      );
      expect(calls).toBe(1);
    });

    it("resolves explicit singletons once", async () => {
      const container = new Container();
      let calls = 0;
      container.register(
        "value",
        () => {
          calls += 1;
          return {};
        },
        { singleton: true },
      );

      await container.resolve("value");
      await container.resolve("value");

      expect(calls).toBe(1);
    });

    it("caches singletons whose value is undefined, null or falsy", async () => {
      const container = new Container();
      const providers = {
        undef: vi.fn(() => undefined),
        nul: vi.fn(() => null),
        zero: vi.fn(() => 0),
        empty: vi.fn(() => ""),
      };
      for (const [key, provider] of Object.entries(providers)) {
        container.register(key, provider as Provider<unknown>);
      }

      for (const key of Object.keys(providers)) {
        await container.resolve(key);
        await container.resolve(key);
      }

      for (const provider of Object.values(providers)) {
        expect(provider).toHaveBeenCalledTimes(1);
      }
    });

    it("coalesces simultaneous singleton resolutions", async () => {
      const container = new Container();
      let calls = 0;
      const gate = deferred<{ call: number }>();
      container.register("value", () => {
        calls += 1;
        return gate.promise;
      });

      const resolutions = Array.from({ length: 20 }, () =>
        container.resolve<{ call: number }>("value"),
      );
      await Promise.resolve();

      expect(calls).toBe(1);
      gate.resolve({ call: calls });
      const values = await Promise.all(resolutions);
      expect(values.every((value) => value === values[0])).toBe(true);
    });
  });

  describe("non-singleton behaviour", () => {
    it("resolves non-singleton providers each time", async () => {
      const container = new Container();
      let calls = 0;

      container.register(
        "value",
        () => {
          calls += 1;
          return { call: calls };
        },
        { singleton: false },
      );

      const first = await container.resolve<{ call: number }>("value");
      const second = await container.resolve<{ call: number }>("value");

      expect(first).not.toBe(second);
      expect(first.call).toBe(1);
      expect(second.call).toBe(2);
    });

    it("lets a transient share the singletons it depends on", async () => {
      const container = new Container();
      container.register("shared", () => ({ id: Math.random() }));
      container.register(
        "transient",
        async (c) => ({ shared: await c.resolve<object>("shared") }),
        { singleton: false },
      );

      const first = await container.resolve<{ shared: object }>("transient");
      const second = await container.resolve<{ shared: object }>("transient");

      expect(first).not.toBe(second);
      expect(first.shared).toBe(second.shared);
    });

    it("retries a transient factory after a failure", async () => {
      const container = new Container();
      let calls = 0;
      container.register(
        "value",
        () => {
          calls += 1;
          if (calls === 1) throw new Error("first call fails");
          return "ok";
        },
        { singleton: false },
      );

      await expect(container.resolve("value")).rejects.toThrow(
        "first call fails",
      );
      await expect(container.resolve("value")).resolves.toBe("ok");
    });
  });

  describe("failures", () => {
    it("retries a singleton factory after a synchronous throw", async () => {
      const container = new Container();
      let calls = 0;
      const failure = new Error("temporary failure");
      container.register("value", () => {
        calls += 1;
        if (calls === 1) throw failure;
        return "ready";
      });

      await expect(container.resolve("value")).rejects.toBe(failure);
      await expect(container.resolve("value")).resolves.toBe("ready");
      expect(calls).toBe(2);
    });

    it("retries a singleton factory after an async rejection", async () => {
      const container = new Container();
      let calls = 0;
      container.register("value", async () => {
        calls += 1;
        if (calls === 1) throw new Error("async failure");
        return "ready";
      });

      await expect(container.resolve("value")).rejects.toThrow("async failure");
      await expect(container.resolve("value")).resolves.toBe("ready");
      expect(calls).toBe(2);
    });

    it("rejects every concurrent caller when the shared factory fails", async () => {
      const container = new Container();
      const gate = deferred<string>();
      const provider = vi.fn(() => gate.promise);
      container.register("value", provider);

      const results = [
        container.resolve("value"),
        container.resolve("value"),
        container.resolve("value"),
      ];
      const settled = Promise.allSettled(results);
      await Promise.resolve();
      gate.reject(new Error("shared failure"));

      const outcomes = await settled;
      expect(provider).toHaveBeenCalledTimes(1);
      expect(outcomes.every((o) => o.status === "rejected")).toBe(true);
    });

    it("propagates a dependency failure to its dependent", async () => {
      const container = new Container();
      container.register("db", () => {
        throw new Error("db down");
      });
      container.register("repo", async (c) => ({ db: await c.resolve("db") }));

      await expect(container.resolve("repo")).rejects.toThrow("db down");
    });

    it("reports a missing dependency from inside a provider", async () => {
      const container = new Container();
      container.register("service", (c) => c.resolve("missing"));

      await expect(container.resolve("service")).rejects.toThrow(
        'No provider registered for "missing"',
      );
    });

    it("recovers once a missing dependency gets registered", async () => {
      const container = new Container();
      container.register("service", async (c) => `uses ${await c.resolve("dep")}`);

      await expect(container.resolve("service")).rejects.toThrow();
      container.register("dep", () => "dep");

      await expect(container.resolve("service")).resolves.toBe("uses dep");
    });
  });

  describe("dependencies", () => {
    it("resolves a chain of dependencies", async () => {
      const container = new Container();
      container.register("a", async (c) => `a(${await c.resolve<string>("b")})`);
      container.register("b", async (c) => `b(${await c.resolve<string>("c")})`);
      container.register("c", () => "c");

      expect(await container.resolve("a")).toBe("a(b(c))");
    });

    it("creates a shared dependency only once (diamond)", async () => {
      const container = new Container();
      const base = vi.fn(() => ({ id: 1 }));
      container.register("base", base);
      container.register("left", async (c) => c.resolve<object>("base"));
      container.register("right", async (c) => c.resolve<object>("base"));
      container.register("top", async (c) => ({
        left: await c.resolve<object>("left"),
        right: await c.resolve<object>("right"),
      }));

      const top = await container.resolve<{ left: object; right: object }>(
        "top",
      );

      expect(top.left).toBe(top.right);
      expect(base).toHaveBeenCalledTimes(1);
    });

    it("gives providers a resolver without register", async () => {
      const container = new Container();
      let received: Record<string, unknown> = {};
      container.register("a", (resolver) => {
        received = resolver as unknown as Record<string, unknown>;
        return resolver.has("a") && !resolver.has("zzz");
      });

      expect(await container.resolve("a")).toBe(true);
      expect(received.register).toBeUndefined();
      expect(received.dispose).toBeUndefined();
    });
  });

  describe("circular dependencies", () => {
    it("detects a self dependency", async () => {
      const container = new Container();
      container.register("a", (c) => c.resolve("a"));

      await expect(container.resolve("a")).rejects.toThrow(
        "Circular dependency: a -> a",
      );
    });

    it("detects a two-node cycle with its full path", async () => {
      const container = new Container();
      container.register("a", (c) => c.resolve("b"));
      container.register("b", (c) => c.resolve("a"));

      await expect(container.resolve("a")).rejects.toThrow(
        "Circular dependency: a -> b -> a",
      );
    });

    it("detects a longer cycle", async () => {
      const container = new Container();
      container.register("a", (c) => c.resolve("b"));
      container.register("b", (c) => c.resolve("c"));
      container.register("c", (c) => c.resolve("b"));

      await expect(container.resolve("a")).rejects.toThrow(
        "Circular dependency: a -> b -> c -> b",
      );
    });

    it("detects cycles between transient providers", async () => {
      const container = new Container();
      container.register("a", (c) => c.resolve("b"), { singleton: false });
      container.register("b", (c) => c.resolve("a"), { singleton: false });

      await expect(container.resolve("a")).rejects.toThrow(
        "Circular dependency: a -> b -> a",
      );
    });

    it("does not hang and does not cache a cyclic failure", async () => {
      const container = new Container();
      container.register("a", (c) => c.resolve("b"));
      container.register("b", (c) => c.resolve("a"));

      await expect(container.resolve("a")).rejects.toThrow("Circular");
      container.register("b", () => "fixed");

      await expect(container.resolve("a")).resolves.toBe("fixed");
    });

    it("does not flag a shared dependency as a cycle", async () => {
      const container = new Container();
      container.register("shared", () => "shared");
      container.register("a", (c) => c.resolve("shared"));
      container.register("b", async (c) => [
        await c.resolve("shared"),
        await c.resolve("a"),
      ]);

      await expect(container.resolve("b")).resolves.toEqual(["shared", "shared"]);
    });
  });

  describe("re-registration", () => {
    it("invalidates a cached singleton when its provider is replaced", async () => {
      const container = new Container();
      container.register("value", () => "first");
      expect(await container.resolve<string>("value")).toBe("first");

      container.register("value", () => "second");

      expect(await container.resolve<string>("value")).toBe("second");
    });

    it("switches from singleton to transient on re-register", async () => {
      const container = new Container();
      container.register("value", () => ({}));
      const cached = await container.resolve("value");

      container.register("value", () => ({}), { singleton: false });

      expect(await container.resolve("value")).not.toBe(cached);
      expect(await container.resolve("value")).not.toBe(
        await container.resolve("value"),
      );
    });

    it("does not cache a stale in-flight value after provider replacement", async () => {
      const container = new Container();
      const old = deferred<string>();
      container.register("value", () => old.promise);
      const oldResolution = container.resolve<string>("value");
      await Promise.resolve();

      container.register("value", () => "new");
      expect(await container.resolve<string>("value")).toBe("new");

      old.resolve("old");
      expect(await oldResolution).toBe("old");
      expect(await container.resolve<string>("value")).toBe("new");
    });

    it("keeps the new registration when a stale in-flight factory fails", async () => {
      const container = new Container();
      const failing = deferred<string>();
      container.register("value", () => failing.promise);
      const staleAssertion = expect(container.resolve("value")).rejects.toThrow(
        "stale boom",
      );
      await Promise.resolve();

      const fresh = vi.fn(() => "fresh");
      container.register("value", fresh);
      expect(await container.resolve("value")).toBe("fresh");

      failing.reject(new Error("stale boom"));
      await staleAssertion;

      expect(await container.resolve("value")).toBe("fresh");
      expect(fresh).toHaveBeenCalledTimes(1);
    });

    it("does not update dependents that already captured the old instance", async () => {
      const container = new Container();
      container.register("dep", () => "old");
      container.register("dependent", async (c) => c.resolve<string>("dep"));
      expect(await container.resolve("dependent")).toBe("old");

      container.register("dep", () => "new");

      expect(await container.resolve("dep")).toBe("new");
      expect(await container.resolve("dependent")).toBe("old");
    });
  });

  describe("dispose", () => {
    it("calls dispose with the created singleton instance", async () => {
      const container = new Container();
      const instance = { close: vi.fn() };
      const dispose = vi.fn();
      container.register("db", () => instance, { dispose });
      await container.resolve("db");

      await container.dispose();

      expect(dispose).toHaveBeenCalledTimes(1);
      expect(dispose).toHaveBeenCalledWith(instance);
    });

    it("does not dispose singletons that were never resolved", async () => {
      const container = new Container();
      const dispose = vi.fn();
      container.register("lazy", () => "x", { dispose });

      await container.dispose();

      expect(dispose).not.toHaveBeenCalled();
    });

    it("does not dispose transient instances", async () => {
      const container = new Container();
      const dispose = vi.fn();
      container.register("t", () => "x", { singleton: false, dispose });
      await container.resolve("t");

      await container.dispose();

      expect(dispose).not.toHaveBeenCalled();
    });

    it("does not dispose a singleton whose factory failed", async () => {
      const container = new Container();
      const dispose = vi.fn();
      container.register(
        "broken",
        () => {
          throw new Error("nope");
        },
        { dispose },
      );
      await container.resolve("broken").catch(() => {});

      await container.dispose();

      expect(dispose).not.toHaveBeenCalled();
    });

    it("disposes dependents before their dependencies", async () => {
      const container = new Container();
      const order: string[] = [];
      container.register("config", () => "config", {
        dispose: () => void order.push("config"),
      });
      container.register(
        "db",
        async (c) => {
          await c.resolve("config");
          return "db";
        },
        { dispose: () => void order.push("db") },
      );
      container.register(
        "app",
        async (c) => {
          await c.resolve("db");
          return "app";
        },
        { dispose: () => void order.push("app") },
      );
      await container.resolve("app");

      await container.dispose();

      expect(order).toEqual(["app", "db", "config"]);
    });

    it("awaits async disposers one after the other", async () => {
      const container = new Container();
      const events: string[] = [];
      for (const key of ["first", "second"]) {
        container.register(key, () => key, {
          dispose: async () => {
            events.push(`${key}:start`);
            await new Promise((r) => setTimeout(r, 5));
            events.push(`${key}:end`);
          },
        });
        await container.resolve(key);
      }

      await container.dispose();

      expect(events).toEqual([
        "second:start",
        "second:end",
        "first:start",
        "first:end",
      ]);
    });

    it("keeps disposing after an error, then throws an AggregateError", async () => {
      const container = new Container();
      const survivor = vi.fn();
      container.register("a", () => "a", { dispose: survivor });
      container.register("b", () => "b", {
        dispose: () => {
          throw new Error("b failed");
        },
      });
      container.register("c", () => "c", {
        dispose: async () => {
          throw new Error("c failed");
        },
      });
      await container.resolve("a");
      await container.resolve("b");
      await container.resolve("c");

      const error = await container.dispose().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors.map((e: Error) => e.message)).toEqual([
        "c failed",
        "b failed",
      ]);
      expect(survivor).toHaveBeenCalledTimes(1);
    });

    it("is idempotent: a second dispose does nothing", async () => {
      const container = new Container();
      const dispose = vi.fn();
      container.register("db", () => "db", { dispose });
      await container.resolve("db");

      await container.dispose();
      await container.dispose();

      expect(dispose).toHaveBeenCalledTimes(1);
    });

    it("recreates singletons after dispose", async () => {
      const container = new Container();
      const factory = vi.fn(() => ({}));
      container.register("value", factory);
      const before = await container.resolve("value");

      await container.dispose();
      const after = await container.resolve("value");

      expect(after).not.toBe(before);
      expect(factory).toHaveBeenCalledTimes(2);
    });

    it("retains ownership of a stale instance replaced while in flight", async () => {
      const container = new Container();
      const gate = deferred<string>();
      const staleDispose = vi.fn();
      container.register("value", () => gate.promise, { dispose: staleDispose });
      const stale = container.resolve("value");
      await Promise.resolve();

      const currentDispose = vi.fn();
      container.register("value", () => "new", { dispose: currentDispose });
      expect(await container.resolve("value")).toBe("new");
      gate.resolve("old");
      expect(await stale).toBe("old");
      expect(await container.resolve("value")).toBe("new");
      await container.dispose();

      expect(staleDispose).toHaveBeenCalledExactlyOnceWith("old");
      expect(currentDispose).toHaveBeenCalledExactlyOnceWith("new");
      await container.dispose();
      expect(staleDispose).toHaveBeenCalledOnce();
      expect(currentDispose).toHaveBeenCalledOnce();
    });
  });

  describe("forServices", () => {
    type Services = {
      name: string;
      greeting: string;
      counter: { value: number };
    };

    it("registers and resolves typed services", async () => {
      const services = new Container().forServices<Services>();
      services.register("name", () => "Gilles");
      services.register(
        "greeting",
        async (c) => `Bonjour ${await c.resolve("name")}`,
      );

      expect(await services.resolve("greeting")).toBe("Bonjour Gilles");
    });

    it("exposes has", () => {
      const services = new Container().forServices<Services>();
      services.register("name", () => "x");

      expect(services.has("name")).toBe(true);
      expect(services.has("greeting")).toBe(false);
    });

    it("shares its state with the underlying container", async () => {
      const container = new Container();
      const services = container.forServices<Services>();
      services.register("name", () => "shared");

      expect(container.has("name")).toBe(true);
      expect(await container.resolve("name")).toBe("shared");
    });

    it("applies the singleton default and the singleton: false opt-out", async () => {
      const services = new Container().forServices<Services>();
      let calls = 0;
      services.register("name", () => "x");
      services.register("counter", () => ({ value: ++calls }), {
        singleton: false,
      });

      expect(await services.resolve("name")).toBe(await services.resolve("name"));
      expect(await services.resolve("counter")).not.toBe(
        await services.resolve("counter"),
      );
    });

    it("forwards dispose options and dispose()", async () => {
      const services = new Container().forServices<Services>();
      const dispose = vi.fn();
      services.register("counter", () => ({ value: 1 }), { dispose });
      const instance = await services.resolve("counter");

      await services.dispose();

      expect(dispose).toHaveBeenCalledWith(instance);
    });

    it("detects cycles through the typed resolver", async () => {
      const services = new Container().forServices<Services>();
      services.register("name", (c) => c.resolve("greeting"));
      services.register("greeting", (c) => c.resolve("name"));

      await expect(services.resolve("name")).rejects.toThrow(
        "Circular dependency: name -> greeting -> name",
      );
    });
  });
});