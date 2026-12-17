import { describe, expect, it } from "vitest";
import { createServer as createTcpServer } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Metrics } from "../services/metrics";
import { Kernel, trackResponseWork } from "../kernel";
import { ConfigService } from "../services/config.service";
import {
  InMemoryLoggerAdapter,
  Logger,
} from "../services/logger";

async function availablePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createTcpServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to allocate a port"));
        return;
      }
      server.close((error) => {
        if (error) reject(error);
        else resolvePort(address.port);
      });
    });
  });
}

function testKernel(
  port: number,
  metricsPort = 0,
  logger = new Logger(new InMemoryLoggerAdapter()),
): Kernel {
  return new Kernel({
    routesFilePaths: [],
    configService: new ConfigService({
      HOST: "127.0.0.1",
      PORT: String(port),
      METRICS_PORT: String(metricsPort),
    }),
    logger,
  });
}

async function assertPortReusable(port: number): Promise<void> {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: () => new Response("available"),
  });
  await probe.stop(true);
}

describe("Server lifecycle", () => {
  it.each(["HEAD", "GET"])("drains both producer and cancellation on HEAD via %s", async method => {
    const port = await availablePort();
    const directory = await mkdtemp(join(tmpdir(), "stele-head-"));
    const file = join(directory, "routes.yml");
    await writeFile(file, JSON.stringify({ routes: [{ path: "/", method, handlerKey: "stream" }] }));
    const producer = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    let cancellations = 0;
    const server = new Kernel({
      routesFilePaths: [file],
      configService: new ConfigService({ HOST: "127.0.0.1", PORT: String(port) }),
      logger: new Logger(new InMemoryLoggerAdapter()),
      routeHandlers: { stream: () => trackResponseWork(new Response(new ReadableStream({
        cancel() { cancellations++; return cancelled.promise; },
      })), producer.promise) },
    });
    try {
      await server.start();
      const response = await fetch(`http://127.0.0.1:${port}/`, { method: "HEAD" });
      expect(response.status).toBe(200);
      expect(response.body).toBeNull();
      expect(cancellations).toBe(1);
      const drain = server.stop();
      if (method === "HEAD") producer.resolve();
      else cancelled.resolve();
      await Bun.sleep(20);
      expect(server.hasPendingWork()).toBe(true);
      producer.resolve();
      cancelled.resolve();
      await drain;
      expect(server.hasPendingWork()).toBe(false);
    } finally {
      producer.resolve();
      cancelled.resolve();
      await server.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("fails closed and sanitizes shared quota store failures", async () => {
    const port = await availablePort();
    const server = new Kernel({
      routesFilePaths: [],
      configService: new ConfigService({ HOST: "127.0.0.1", PORT: String(port) }),
      logger: new Logger(new InMemoryLoggerAdapter()),
      rateLimit: { limit: 1, windowMs: 1000, store: {
        async consume() { throw new Error("private backend details"); },
      } },
    });
    try {
      await server.start();
      const response = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: "payload" });
      expect(response.status).toBe(503);
      expect(response.headers.get("x-request-id")).toBeTruthy();
      const body = await response.text();
      expect(body).toContain("RATE_LIMIT_UNAVAILABLE");
      expect(body).not.toContain("private backend");
    } finally { await server.stop(); }
  });

  it("isolates pattern metrics and enforces socket quotas before handlers", async () => {
    const directory = await mkdtemp(join(tmpdir(), "stele-metrics-"));
    const file = join(directory, "routes.yml");
    await writeFile(file, JSON.stringify({ routes: [
      { path: "/items/:id", method: "GET", handlerKey: "item" },
    ] }));
    const firstPort = await availablePort();
    const metricsPort = await availablePort();
    const registry = new Metrics();
    let calls = 0;
    const first = new Kernel({
      routesFilePaths: [file],
      configService: new ConfigService({ HOST: "127.0.0.1", PORT: String(firstPort), METRICS_PORT: String(metricsPort) }),
      logger: new Logger(new InMemoryLoggerAdapter()),
      rateLimit: { limit: 5, windowMs: 60_000 },
      metrics: registry,
      problemDetails: true,
      routeHandlers: { item: (_request, context) => {
        calls++;
        if (context.params.id === "failure") throw new Error("private");
        return new Response("ok");
      } },
    });
    try {
      await first.start();
      const secondPort = await availablePort();
      const second = testKernel(secondPort);
      await second.start();
      try {
        expect(first.metrics).toBe(registry);
        expect(second.metrics).not.toBe(registry);
        const get = (path: string, method = "GET") => fetch(`http://127.0.0.1:${firstPort}${path}`, {
          method, headers: { "X-Forwarded-For": "192.0.2." + (calls + 1) },
        });
        for (const path of ["/items/private1?token=secret", "/items/private2", "/items/failure", "/missing", "/items/private3"]) {
          const result = await get(path, path.endsWith("3") ? "POST" : "GET");
          await result.text();
        }
        const refused = await fetch(`http://127.0.0.1:${firstPort}/items/private4`, {
          headers: { "X-Forwarded-For": "203.0.113.1" },
        });
        expect(refused.status).toBe(429);
        expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
        expect(await refused.json()).toMatchObject({ code: "RATE_LIMITED", requestId: refused.headers.get("x-request-id") });
        expect(calls).toBe(3);
        const output = await (await fetch(`http://127.0.0.1:${metricsPort}/metrics`)).text();
        expect(output).toContain('stele_http_duration_seconds_count{route="/items/:id",status="2xx",method="GET"} 2');
        expect(output).toContain('route="/items/:id",status="5xx"');
        expect(output).toContain('route="unmatched",status="4xx"');
        expect(output).toContain('route="rejected",status="4xx"');
        expect(output).toContain("stele_quota_rejected_total 1");
        expect(output).not.toMatch(/private|secret|missing|oidc_/);
        expect(second.metrics.render()).not.toContain("_count{");
      } finally { await second.stop(); }
    } finally {
      await first.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("serializes simultaneous start and stop calls", async () => {
    const port = await availablePort();
    const adapter = new InMemoryLoggerAdapter();
    const server = testKernel(port, 0, new Logger(adapter));

    await Promise.all(Array.from({ length: 20 }, () => server.start()));
    const response = await fetch(`http://127.0.0.1:${port}/missing`);
    expect(response.status).toBe(404);
    expect(
      adapter.entries.filter((entry) => entry.message === "Server started"),
    ).toHaveLength(1);

    await Promise.all(Array.from({ length: 20 }, () => server.stop()));
    await assertPortReusable(port);
  });

  it("rolls back the primary listener when the metrics port is occupied", async () => {
    const primaryPort = await availablePort();
    const metricsPort = await availablePort();
    const blocker = Bun.serve({
      hostname: "127.0.0.1",
      port: metricsPort,
      fetch: () => new Response("occupied"),
    });
    const server = testKernel(primaryPort, metricsPort);
    let blockerActive = true;

    try {
      await expect(server.start()).rejects.toThrow();
      await assertPortReusable(primaryPort);

      await blocker.stop(true);
      blockerActive = false;
      await server.start();
      await server.stop();
      await assertPortReusable(primaryPort);
      await assertPortReusable(metricsPort);
    } finally {
      await server.stop();
      if (blockerActive) {
        await blocker.stop(true);
      }
    }
  });

  it("completes a stop requested while startup is in progress", async () => {
    const port = await availablePort();
    const server = testKernel(port);

    const starting = server.start();
    const stopping = server.stop();
    await Promise.all([starting, stopping]);

    await assertPortReusable(port);
    await server.stop();
  });
});
