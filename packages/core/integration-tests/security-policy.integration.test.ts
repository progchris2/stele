import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { HttpException } from "../http/http.exception";
import { Kernel } from "../kernel";
import { ConfigService } from "../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../services/logger";
import { withTestApplication } from "../testing/test-application";

async function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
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
}

describe("SEC01 HTTP security integration", () => {
  it("requires explicit origins, including same-origin, and strips conflicting error permissions", async () => {
    const routes = [{ method: "POST", path: "/", handle: () => { throw new HttpException({
      status: 409, code: "CONFLICT", headers: { "Access-Control-Allow-Credentials": "true", "Access-Control-Allow-Origin": "*" },
    }); } }];
    const logger = new Logger(new InMemoryLoggerAdapter());
    const req = new Request("https://local.test/", { method: "POST", headers: { origin: "https://local.test" } });
    await withTestApplication({ routes, logger, httpSecurityPolicyOptions: {} }, async app => {
      const response = await app.fetch(req);
      expect(response.status).toBe(403);
      expect(response.headers.get("vary")).toBe("Origin");
    });
    await withTestApplication({ routes, logger, httpSecurityPolicyOptions: { allowedOrigins: ["https://local.test"] } }, async app => {
      const response = await app.fetch(req);
      expect(response.status).toBe(409);
      expect(response.headers.get("access-control-allow-origin")).toBe("https://local.test");
      expect(response.headers.has("access-control-allow-credentials")).toBe(false);
    });
  });

  it("opts into Problem Details for missing paths and methods", async () => {
    await withTestApplication({
      problemDetails: true,
      routes: [{ method: "GET", path: "/ok", handle: () => new Response(null) }],
      httpSecurityPolicyOptions: { allowedOrigins: ["https://app.test"] },
      logger: new Logger(new InMemoryLoggerAdapter()),
    }, async app => {
      for (const [path, method, status] of [["/missing", "GET", 404], ["/ok", "POST", 405], ["/missing", "HEAD", 404]] as const) {
        const res = await app.fetch(new Request("http://api.test" + path, { method, headers: { Origin: "https://app.test" } }));
        expect(res.status).toBe(status);
        expect(res.headers.get("content-type")).toContain("application/problem+json");
        expect(res.headers.get("access-control-allow-origin")).toBe("https://app.test");
        if (status === 405) expect(res.headers.get("allow")).toBe("GET, HEAD");
        if (method === "HEAD") expect(res.body).toBeNull();
        else expect(await res.json()).toMatchObject({ status, requestId: res.headers.get("x-request-id") });
      }
      const denied = await app.fetch(new Request("http://api.test/ok", { method: "OPTIONS", headers: {
        Origin: "https://app.test", "Access-Control-Request-Method": "TRACE",
      } }));
      expect(denied.status).toBe(403);
      expect(denied.headers.get("vary")).toContain("Access-Control-Request-Method");
      expect(denied.headers.has("access-control-allow-methods")).toBe(false);
    });
  });

  it("applies CORS, security headers, and request IDs through the public test harness", async () => {
    await withTestApplication({
      routes: [{ method: "GET", path: "/ok", handle: () => new Response("ok") }],
      httpSecurityPolicyOptions: { allowedOrigins: ["https://app.test"] },
      logger: new Logger(new InMemoryLoggerAdapter()),
    }, async (application) => {
      const response = await application.fetch(new Request("http://api.test/ok", {
        headers: { Origin: "https://app.test", "X-Request-ID": " harness-public-id " },
      }));
      expect(response.status).toBe(200);
      expect(response.headers.get("x-request-id")).toBe("harness-public-id");
      expect(response.headers.get("access-control-allow-origin")).toBe("https://app.test");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    });
  });

  it("enforces preflight and denied origins over a real Kernel listener", async () => {
    const port = await allocatePort();
    const adapter = new InMemoryLoggerAdapter();
    const server = new Kernel({
      routesFilePaths: [],
      configService: new ConfigService({
        HOST: "127.0.0.1", PORT: String(port), METRICS_PORT: "0",
        CORS_ALLOWED_ORIGINS: "https://app.test",
        CORS_ALLOWED_METHODS: "GET,POST",
        CORS_ALLOWED_HEADERS: "Content-Type,X-Request-ID",
      }),
      logger: new Logger(adapter),
    });
    await server.start();
    try {
      const preflight = await fetch(`http://127.0.0.1:${port}/anything`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://app.test",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
          "X-Request-ID": "socket-id",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("x-request-id")).toBe("socket-id");
      expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.test");
      expect(preflight.headers.get("content-security-policy")).toContain("default-src 'none'");

      const denied = await fetch(`http://127.0.0.1:${port}/anything`, {
        headers: { Origin: "https://evil.test" },
      });
      expect(denied.status).toBe(403);
      expect(denied.headers.get("x-frame-options")).toBe("DENY");
      expect(denied.headers.get("x-request-id")).toBeTruthy();
      expect(denied.headers.has("access-control-allow-origin")).toBe(false);
      expect(await denied.json()).toMatchObject({ code: "CORS_ORIGIN_DENIED" });
      expect(adapter.entries.filter((entry) => entry.message === "HTTP request")).toHaveLength(2);
    } finally {
      await server.stop();
    }
  });
});
