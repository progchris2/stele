import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kernel } from "../../core/kernel";
import { ConfigService } from "../../core/services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../../core/services/logger";
import { CompositeApplicationModule } from "../../core/modules/composite-application-module";
import { renderTemplate } from "../src/template";

function gate() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Execute the generated owner verbatim, with controllable server/module boundaries.
function owner(template: "base" | "module", server: object, app?: object) {
  const source = renderTemplate(`main-${template}.ts`, { projectName: "test", pkgManager: "bun" });
  const shutdown = source.slice(source.indexOf("let stopping:"), source.indexOf("function handleSignal"));
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(shutdown.replace("export function", "function"));
  return new Function("server", "app", `${js}\nreturn shutdown;`)(server, app) as () => Promise<void>;
}

describe("generated shutdown owner", () => {
  it.each(["base", "module"] as const)("%s coalesces callers and retries rejection, retaining successful finalization", async (template) => {
    const pending = gate();
    const failure = new Error("stop failed");
    const server = { stop: vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined), hasPendingWork: () => true };
    const app = { stop: vi.fn().mockResolvedValue(undefined), hasPendingCleanup: () => false };
    const shutdown = owner(template, server, app);
    const first = shutdown();
    expect(shutdown()).toBe(first);
    const observed = first.catch((error: unknown) => error);
    pending.reject(failure);
    const error = await observed;
    if (template === "base") expect(error).toBe(failure);
    else expect((error as AggregateError).errors).toEqual([failure]);
    expect(app.stop).not.toHaveBeenCalled();
    await shutdown();
    await shutdown();
    expect(server.stop).toHaveBeenCalledTimes(2);
    expect(app.stop).toHaveBeenCalledTimes(template === "module" ? 1 : 0);
  });

  it.each([true, undefined])("retains modules while failed HTTP drain is pending/unknown (%s)", async (pending) => {
    let busy = pending;
    let alive = true;
    const failure = new Error("HTTP drain timeout");
    const server = { stop: vi.fn(async () => { if (busy !== false) throw failure; }), hasPendingWork: () => busy };
    const app = { stop: vi.fn(async () => { alive = false; }), hasPendingCleanup: () => false };
    const shutdown = owner("module", server, app);
    await expect(shutdown()).rejects.toMatchObject({ errors: [failure] });
    expect(alive).toBe(true);
    await expect(shutdown()).rejects.toMatchObject({ errors: [failure] });
    expect(app.stop).not.toHaveBeenCalled();
    busy = false;
    await shutdown();
    await shutdown();
    expect(alive).toBe(false);
    expect(app.stop).toHaveBeenCalledTimes(1);
  });

  it("keeps a module alive after a real handler drain timeout and finalizes once after raw settlement", async () => {
    const directory = await mkdtemp(join(tmpdir(), "scaffold-shutdown-"));
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = probe.port;
    await probe.stop(true);
    const entered = gate();
    const release = gate();
    const finished = gate();
    let alive = true;
    let aliveAtSettlement = false;
    const resourceStop = vi.fn(async () => { alive = false; });
    const app = new CompositeApplicationModule([{
      name: "handler-owner",
      getRouteHandlers: async () => ({ slow: async () => {
        entered.resolve();
        await release.promise;
        aliveAtSettlement = alive;
        finished.resolve();
        return new Response(null);
      } }),
      getResources: () => [{ name: "handler-resource", start: async () => {}, stop: resourceStop }],
    }]);
    const routes = join(directory, "routes.yml");
    await writeFile(routes, "routes:\n  - method: GET\n    path: /slow\n    handlerKey: slow\n");
    const server = new Kernel({
      routesFilePaths: [routes], routeHandlers: await app.getRouteHandlers(), shutdownTimeoutMs: 30,
      configService: new ConfigService({ HOST: "127.0.0.1", PORT: String(port), METRICS_PORT: "0" }),
      logger: new Logger(new InMemoryLoggerAdapter()),
    });
    const shutdown = owner("module", server, app);
    let request: Promise<unknown> | undefined;
    try {
      await app.start();
      await server.start();
      request = fetch(`http://127.0.0.1:${port}/slow`).catch(() => undefined);
      await entered.promise;
      await expect(shutdown()).rejects.toBeInstanceOf(AggregateError);
      expect(server.hasPendingWork()).toBe(true);
      expect(alive).toBe(true);
      expect(resourceStop).not.toHaveBeenCalled();
      await expect(shutdown()).rejects.toBeInstanceOf(AggregateError);
      release.resolve();
      await finished.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(aliveAtSettlement).toBe(true);
      expect(server.hasPendingWork()).toBe(false);
      await shutdown();
      await shutdown();
      expect(resourceStop).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await request;
      await server.stop().catch(() => undefined);
      await app.stop().catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  }, 5_000);

  it("retains both HTTP and module errors when HTTP is explicitly quiescent", async () => {
    const httpError = new Error("listener failure");
    const moduleError = new Error("resource failure");
    const app = { stop: vi.fn().mockRejectedValue(moduleError), hasPendingCleanup: () => false };
    const shutdown = owner("module", { stop: async () => { throw httpError; }, hasPendingWork: () => false }, app);
    await expect(shutdown()).rejects.toMatchObject({ errors: [httpError, moduleError] });
    expect(app.stop).toHaveBeenCalledOnce();
  });

  it.each([false, true])("guards real composite pending cleanup and retains late rejection=%s", async (failsLate) => {
    vi.useFakeTimers();
    const cleanup = gate();
    const lateError = new Error("late cleanup failure");
    const resourceStop = vi.fn(() => cleanup.promise);
    const app = new CompositeApplicationModule([{
      name: "owned", getRouteHandlers: async () => ({}),
      getResources: () => [{ name: "owned", start: async () => {}, stop: resourceStop }],
    }]);
    const stop = vi.spyOn(app, "stop");
    const shutdown = owner("module", { stop: async () => {} }, app);
    try {
      await app.start();
      const result = shutdown().catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await result).toBeInstanceOf(AggregateError);
      expect(app.hasPendingCleanup()).toBe(true);
      await expect(shutdown()).rejects.toThrow("previous module cleanup");
      expect(stop).toHaveBeenCalledTimes(1);
      expect(resourceStop).toHaveBeenCalledTimes(1);
      if (failsLate) cleanup.reject(lateError);
      else cleanup.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(app.hasPendingCleanup()).toBe(false);
      if (failsLate) {
        const error = await shutdown().catch((error: AggregateError) => error);
        expect(error).toBeInstanceOf(AggregateError);
        expect((error as AggregateError).errors[0].errors).toEqual([lateError]);
      }
      await shutdown();
      expect(resourceStop).toHaveBeenCalledTimes(1);
    } finally {
      cleanup.resolve();
      vi.useRealTimers();
    }
  });

  it.each(["base", "module"] as const)("%s generates an exported retry API and non-forcing signal failure policy", (template) => {
    const source = renderTemplate(`main-${template}.ts`, { projectName: "test", pkgManager: "bun" });
    expect(source).toContain("export function shutdown(): Promise<void>");
    expect(source).toContain("process.exitCode = 1");
    expect(source).toContain("console.error(");
    expect(source).not.toContain("process.exit(");
  });
});
