import { describe, expect, it } from "vitest";
import { createApplicationComposition } from "../application.composition";
import type { Application } from "../types";
import { CompositeApplicationModule } from "../../modules/composite-application-module";
import { HealthModule } from "../../modules/health-module";
import { ConfigService } from "../../services/config.service";
import { Logger, InMemoryLoggerAdapter } from "../../services/logger";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function fixture(failStartup = false) {
  const listening = gate();
  const startup = gate();
  const draining = gate();
  const drain = gate();
  let available = true;
  let probeGate: ReturnType<typeof gate> | undefined;
  const probing = gate();
  let server: ReturnType<typeof Bun.serve> | undefined;
  const container = createApplicationComposition({
    configService: new ConfigService({}),
    logger: new Logger(new InMemoryLoggerAdapter("error")),
    additionalModules: [new HealthModule({
      probeCacheMs: 0,
      readinessProbes: [async () => {
        if (probeGate) { probing.release(); await probeGate.promise; }
        if (!available) throw new Error("private dependency outage");
      }],
    })],
    serverFactory: ({ routeHandlers }) => ({
      async start() {
        server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
          const key = new URL(request.url).pathname === "/live" ? "health.live" : "health.ready";
          return routeHandlers![key]!(request, {
            method: "GET", pathname: new URL(request.url).pathname,
            params: {}, query: new URLSearchParams(),
          });
        } });
        listening.release();
        await startup.promise;
        if (failStartup) throw new Error("startup failed");
      },
      async stop() { draining.release(); await drain.promise; await server?.stop(true); },
    }),
  });
  return {
    container, listening, startup, draining, drain, probing,
    outage(value: boolean) { available = !value; },
    holdProbe() { probeGate = gate(); return probeGate; },
    request(path = "/ready") { return fetch(new URL(path, server!.url)); },
  };
}

describe("automatic composition admission over HTTP", () => {
  it("keeps admission closed throughout failed startup rollback", async () => {
    const f = fixture(true);
    const app = await f.container.resolve<Application>("application");
    const starting = app.start();
    const outcome = starting.catch((error: unknown) => error);
    try {
      await f.listening.promise;
      f.startup.release();
      await f.draining.promise;
      expect((await f.request()).status).toBe(503);
      expect((await f.request("/live")).status).toBe(200);
      f.drain.release();
      expect(await outcome).toBeInstanceOf(Error);
      await expect(starting).rejects.toThrow("startup failed");
    } finally {
      f.startup.release(); f.drain.release();
      await outcome;
      await app.stop();
    }
  });
  it("gates startup and drain, recovers from dependency outage, and rejects in-flight readiness after stop", async () => {
    const f = fixture();
    const app = await f.container.resolve<Application>("application");
    const starting = app.start();
    try {
      await f.listening.promise;
      expect((await f.request()).status).toBe(503);
      expect((await f.request("/live")).status).toBe(200);
      f.startup.release();
      await starting;
      expect((await f.request()).status).toBe(200);
      f.outage(true);
      const outage = await f.request();
      expect(outage.status).toBe(503);
      expect(await outage.json()).toEqual({ status: "unavailable" });
      f.outage(false);
      expect((await f.request()).status).toBe(200);
      const modules = await f.container.resolve<CompositeApplicationModule>("applicationModules");
      const handlers = await modules.getRouteHandlers();
      const probe = f.holdProbe();
      const pending = f.request();
      await f.probing.promise;
      const stopping = app.stop();
      const immediate = handlers["health.ready"]!(new Request("http://localhost/ready"), {
        method: "GET", pathname: "/ready", params: {}, query: new URLSearchParams(),
      });
      expect((await immediate).status).toBe(503);
      expect(app.stop()).toBe(stopping);
      probe.release();
      expect((await pending).status).toBe(503);
      await f.draining.promise;
      expect((await f.request()).status).toBe(503);
      expect((await f.request("/live")).status).toBe(200);
      f.drain.release();
      await stopping;
    } finally {
      f.startup.release(); f.drain.release();
      await starting.catch(() => undefined);
      await app.stop();
    }
  });

  it("never reopens admission when stop is queued during startup; another application remains independent", async () => {
    const f = fixture();
    const other = fixture();
    const app = await f.container.resolve<Application>("application");
    const independent = await other.container.resolve<Application>("application");
    const starting = app.start();
    const otherStarting = independent.start();
    try {
      await Promise.all([f.listening.promise, other.listening.promise]);
      other.startup.release(); await otherStarting;
      const stopping = app.stop();
      f.startup.release(); await starting;
      await f.draining.promise;
      expect((await f.request()).status).toBe(503);
      expect((await other.request()).status).toBe(200);
      f.drain.release(); await stopping;
    } finally {
      f.startup.release(); f.drain.release();
      other.startup.release(); other.drain.release();
      await Promise.allSettled([starting, otherStarting]);
      await Promise.all([app.stop(), independent.stop()]);
    }
  });
});
