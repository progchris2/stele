import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Kernel } from "../kernel";
import { ConfigService } from "../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../services/logger";
import { HealthModule } from "../modules/health-module";
import type { HealthModuleOptions } from "../modules/health-module";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

// Real sockets exercise the module handlers; this is not automatic composition
// lifecycle qualification. Admission belongs to each fixture, never global state.
async function fixture(options: HealthModuleOptions) {
  const handlers = await new HealthModule(options).getRouteHandlers();
  const port = await new Promise<number>((resolve, reject) => {
    const socket = createServer();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address();
      if (!address || typeof address === "string") {
        socket.close();
        reject(new Error("Expected allocated TCP port"));
        return;
      }
      socket.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
  const directory = await mkdtemp(join(tmpdir(), "stele-readiness-"));
  const routes = join(directory, "routes.yml");
  const server = new Kernel({
    routesFilePaths: [routes], routeHandlers: handlers,
    configService: new ConfigService({ HOST: "127.0.0.1", PORT: String(port), METRICS_PORT: "0" }),
    logger: new Logger(new InMemoryLoggerAdapter()),
  });
  try {
    await writeFile(routes, "routes:\n  - method: GET\n    path: /ready\n    handlerKey: health.ready\n  - method: GET\n    path: /live\n    handlerKey: health.live\n");
    await server.start();
  } catch (error) {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    async get(path = "/ready") {
      const response = await fetch(new URL(path, `http://127.0.0.1:${port}`), { signal: AbortSignal.timeout(2000) });
      const body = await response.json();
      return { status: response.status, body, cache: response.headers.get("Cache-Control") };
    },
    beginDrain: () => server.stop(),
    async stop() {
      try { await server.stop(); }
      finally { await rm(directory, { recursive: true, force: true }); }
    },
  };
}

describe("readiness over real HTTP", () => {
  it("closes startup/drain admission, including probes already in flight, independently per instance", async () => {
    let admitted = false;
    const entered = gate();
    const finish = gate();
    const probe = vi.fn(async () => { entered.release(); await finish.promise; });
    const app = await fixture({ isReady: () => admitted, readinessProbes: [probe], probeCacheMs: 250, probeBudgetMs: 1000 });
    const independent = await fixture({});
    try {
      expect((await app.get()).status).toBe(503);
      expect((await app.get("/live")).status).toBe(200);
      expect(probe).not.toHaveBeenCalled();
      expect((await independent.get()).status).toBe(200);
      admitted = true;
      const pending = app.get();
      await entered.promise;
      admitted = false;
      expect((await app.get()).status).toBe(503);
      finish.release();
      expect((await pending).status).toBe(503);
      expect((await app.get()).status).toBe(503);
      admitted = true;
      expect((await app.get()).status).toBe(200);
      expect(probe).toHaveBeenCalledTimes(1);
    } finally {
      finish.release();
      await Promise.all([app.stop(), independent.stop()]);
    }
  });

  it("withdraws an admitted readiness request while Kernel drains its real socket", async () => {
    let admitted = true;
    const entered = gate();
    const finish = gate();
    const app = await fixture({
      isReady: () => admitted,
      readinessProbes: [async () => { entered.release(); await finish.promise; }],
      probeBudgetMs: 1000, probeCacheMs: 0,
    });
    try {
      const pending = app.get();
      await entered.promise;
      // Explicit application-owned withdrawal: Kernel does not wire this state.
      admitted = false;
      const draining = app.beginDrain();
      finish.release();
      expect((await pending).status).toBe(503);
      await draining;
    } finally {
      finish.release();
      await app.stop();
    }
  });

  it("reports dependency outage and recovery without losing liveness or leaking failure details", async () => {
    let available = true;
    const app = await fixture({
      readinessProbes: [() => { if (!available) throw new Error("password=secret internal host"); }],
      probeCacheMs: 0,
    });
    try {
      expect((await app.get()).status).toBe(200);
      available = false;
      expect(await app.get()).toEqual({ status: 503, body: { status: "unavailable" }, cache: "no-store" });
      expect((await app.get("/live")).status).toBe(200);
      available = true;
      expect((await app.get()).status).toBe(200);
    } finally { await app.stop(); }
  });

  it("bounds concurrent mixed failures and a never-settling probe without multiplying driver work", async () => {
    const hung = vi.fn(() => new Promise<void>(() => {}));
    const app = await fixture({
      readinessProbes: [
        hung,
        () => { throw new Error("sync secret"); },
        () => Promise.reject(new Error("async secret")),
      ],
      probeBudgetMs: 20, probeCacheMs: 0,
    });
    try {
      const started = performance.now();
      const responses = await Promise.all(Array.from({ length: 20 }, () => app.get()));
      expect(responses.every(({ status }) => status === 503)).toBe(true);
      expect(performance.now() - started).toBeLessThan(1000);
      expect((await app.get()).status).toBe(503);
      expect(hung).toHaveBeenCalledTimes(1);
      expect((await app.get("/live")).status).toBe(200);
    } finally { await app.stop(); }
  });
});
