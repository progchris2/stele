import { describe, expect, it, vi } from "vitest";

const mock = vi.fn;
import { HealthModule } from "../modules/health-module";
import type { Handler } from "../router/definitions";

async function invoke(handler: Handler | undefined) {
  if (!handler) {
    throw new Error("Expected health handler to be registered");
  }

  return handler(new Request("http://localhost/health"), {
    method: "GET",
    pathname: "/health",
    params: {},
    query: new URLSearchParams(),
  });
}

describe("HealthModule", () => {
  it("uses instance-local admission without coupling liveness to startup or drain", async () => {
    let admitted = false;
    const probe = mock(() => undefined);
    const handlers = await new HealthModule({
      isReady: () => admitted,
      readinessProbes: [probe],
      probeCacheMs: 0,
    }).getRouteHandlers();
    expect((await invoke(handlers["health.ready"])).status).toBe(503);
    expect((await invoke(handlers["health.live"])).status).toBe(200);
    expect(probe).not.toHaveBeenCalled();
    admitted = true;
    expect((await invoke(handlers["health.ready"])).status).toBe(200);
    admitted = false;
    expect((await invoke(handlers["health.ready"])).status).toBe(503);
    const independent = await new HealthModule().getRouteHandlers();
    expect((await invoke(independent["health.ready"])).status).toBe(200);
  });

  it("bounds never-settling startup validation and hides mixed failures", async () => {
    vi.useFakeTimers();
    try {
      const module = new HealthModule({
        probeBudgetMs: 20,
        startupProbes: [
          () => { throw new Error("password=secret"); },
          () => Promise.reject(new Error("private address")),
          () => new Promise(() => {}),
        ],
      });
      const result = expect(module.getResources()[0]!.start()).rejects.toThrow(
        "Startup health validation failed",
      );
      await vi.advanceTimersByTimeAsync(20);
      await result;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("exposes liveness and readiness without application services", async () => {
    const probe = mock(async () => "ready");
    const handlers = await new HealthModule({
      readinessProbes: [probe],
    }).getRouteHandlers();

    const live = await invoke(handlers["health.live"]);
    const ready = await invoke(handlers["health.ready"]);

    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: "ok" });
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: "ok" });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("returns 503 when an injected readiness probe fails", async () => {
    const handlers = await new HealthModule({
      readinessProbes: [async () => Promise.reject(new Error("unavailable"))],
    }).getRouteHandlers();

    const response = await invoke(handlers["health.ready"]);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
  });

  it("validates injected startup probes before serving", async () => {
    const succeeds = mock(() => "ready");
    const module = new HealthModule({ startupProbes: [succeeds] });
    const [resource] = module.getResources();

    expect(resource).toBeDefined();
    await expect(resource!.start()).resolves.toBeUndefined();
    expect(succeeds).toHaveBeenCalledTimes(1);
  });

  it("rejects failed startup probes without resolving private services", async () => {
    const module = new HealthModule({
      startupProbes: [async () => Promise.reject(new Error("invalid key"))],
    });
    const [resource] = module.getResources();

    await expect(resource!.start()).rejects.toThrow(
      "Startup health validation failed",
    );
  });

  it("registers no startup resource when no startup probe is configured", () => {
    expect(new HealthModule().getResources()).toEqual([]);
  });
});
