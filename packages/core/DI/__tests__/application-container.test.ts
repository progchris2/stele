import { describe, expect, it } from "vitest";
import { createApplicationContainer } from "../application-container";
import { getResponseWork, trackResponseWork } from "../../http/response-work";
import { Container } from "../container";
import type { Handler } from "../../router/definitions";
import { HealthModule } from "../../modules/health-module";
import type { KernelApp } from "../../kernel";
import { Router } from "../../router/router";
import { HttpException } from "../../http/http.exception";
import { HttpErrorInterceptor } from "../../http/http-error.interceptor";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";
import { HttpSecurityPolicy } from "../../http/security-policy";
import { ConfigService } from "../../services/config.service";

describe("Feature: createApplicationContainer", () => {
  const request = new Request("http://localhost/ready");
  const context = { method: "GET", pathname: "/ready", params: {}, query: new URLSearchParams() };

  it("keeps dependency-only health handlers and default registrations unchanged", async () => {
    const original = await new HealthModule().getRouteHandlers();
    const container = createApplicationContainer([], original);
    const handlers = await container.resolve<Record<string, Handler>>("routeHandlers");
    expect(handlers).toBe(original);
    expect((await handlers["health.ready"]!(request, context)).status).toBe(200);
    expect(await createApplicationContainer([]).resolve("routeHandlers")).toEqual({});
  });

  it("optionally checks admission before and after injected dependency readiness", async () => {
    let admitted = false;
    let calls = 0;
    let release!: () => void;
    const original = await new HealthModule({ probeCacheMs: 0, readinessProbes: [() => {
      calls++;
      return new Promise<void>((resolve) => { release = resolve; });
    }] }).getRouteHandlers();
    const container = createApplicationContainer([], original, { isReady: () => admitted });
    const handlers = await container.resolve<Record<string, Handler>>("routeHandlers");
    expect((await handlers["health.ready"]!(request, context)).status).toBe(503);
    expect(calls).toBe(0);
    admitted = true;
    const pending = handlers["health.ready"]!(request, context);
    await Promise.resolve();
    expect(calls).toBe(1);
    admitted = false;
    release();
    expect((await pending).status).toBe(503);
    expect(handlers["health.live"]).toBe(original["health.live"]);
  });
  it.each(["before", "after"] as const)("encloses middleware registered %s app resolution", async (registration) => {
    const adapter = new InMemoryLoggerAdapter();
    const container = createApplicationContainer([], {}, { logger: new Logger(adapter) });
    const router = new Router();
    container.register("router", () => router);
    const failures = [HttpException.forbidden(), new Error("private failure"), "private thrown value"];
    let failure: unknown;
    const middleware = async () => { throw failure; };
    if (registration === "before") router.use(middleware);
    const app = await container.resolve<KernelApp>("app");
    if (registration === "after") router.use(middleware);
    for (failure of failures) {
      const response = await app.fetch(new Request("http://test/private?secret=query", {
        headers: { "X-Request-ID": "public-id" },
      }));
      expect(response.status).toBe(failure instanceof HttpException ? 403 : 500);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      expect(response.headers.get("x-request-id")).toBe("public-id");
      expect(await response.json()).toMatchObject({ status: response.status, requestId: "public-id", instance: "/private" });
    }
    expect(JSON.stringify(adapter.entries)).not.toMatch(/private|secret|public-id/);
    expect((failures[1] as Error).message).toBe("private failure");
    await container.dispose();
  });

  it("keeps onion order, catches double next, and correlates short circuits", async () => {
    const container = createApplicationContainer([], {}, { logger: new Logger(new InMemoryLoggerAdapter()) });
    const router = new Router();
    const events: string[] = [];
    router.use(async (_request, next) => {
      events.push("outer-before");
      const response = await next();
      events.push("outer-after");
      return response;
    });
    router.use(async (request, next) => {
      events.push("inner-before");
      if (new URL(request.url).pathname === "/short") return new Response("short");
      const response = await next();
      if (new URL(request.url).pathname === "/double") await next();
      events.push("inner-after");
      return response;
    });
    router.addRoute("GET", "/ok", () => { events.push("handler"); return new Response("ok"); });
    container.register("router", () => router);
    const app = await container.resolve<KernelApp>("app");
    expect(await (await app.fetch(new Request("http://test/ok"))).text()).toBe("ok");
    expect(events).toEqual(["outer-before", "inner-before", "handler", "inner-after", "outer-after"]);
    const short = await app.fetch(new Request("http://test/short"));
    expect(await short.text()).toBe("short");
    expect(short.headers.get("x-request-id")).toBeTruthy();
    const double = await app.fetch(new Request("http://test/double"));
    expect(double.status).toBe(500);
    expect(await double.json()).toMatchObject({ code: "INTERNAL_SERVER_ERROR", title: "Internal Server Error" });
    await container.dispose();
  });

  it("does not accumulate boundaries on a shared router across disposal and restart", async () => {
    const adapter = new InMemoryLoggerAdapter();
    const container = createApplicationContainer([], {}, { logger: new Logger(adapter) });
    const router = new Router();
    router.addRoute("GET", "/", () => new Response("ok"));
    container.register("router", () => router);
    let generated = 0;
    container.register("httpErrorInterceptor", () => new HttpErrorInterceptor(new Logger(adapter), () => `id-${++generated}`));
    for (let cycle = 0; cycle < 3; cycle++) {
      const app = await container.resolve<KernelApp>("app");
      expect(await container.resolve("app")).toBe(app);
      const response = await app.fetch(new Request("http://test/"));
      expect(response.headers.get("x-request-id")).toBe(`id-${cycle + 1}`);
      expect(generated).toBe(cycle + 1);
      expect(adapter.entries.filter((entry) => entry.message === "HTTP request")).toHaveLength(cycle + 1);
      const direct = await router.handleRequest(new Request("http://test/"));
      expect(direct.headers.has("x-request-id")).toBe(false);
      await container.dispose();
    }
  });

  it("retains HEAD semantics for errors raised outside the router", async () => {
    const container = createApplicationContainer([], {}, { logger: new Logger(new InMemoryLoggerAdapter()) });
    const router = new Router();
    router.use(async () => { throw HttpException.forbidden(); });
    container.register("router", () => router);
    const app = await container.resolve<KernelApp>("app");
    const response = await app.fetch(new Request("http://test/", { method: "HEAD" }));
    expect(response.status).toBe(403);
    expect(response.body).toBeNull();
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(response.headers.get("x-request-id")).toBeTruthy();
    await container.dispose();
  });

  it("decorates success, router and interceptor errors, denied origins, and preflight with security and correlation headers", async () => {
    const adapter = new InMemoryLoggerAdapter();
    const container = createApplicationContainer([], {}, {
      logger: new Logger(adapter),
      httpSecurityPolicy: new HttpSecurityPolicy({
        allowedOrigins: ["https://app.test"], credentials: true,
        allowedMethods: ["GET", "POST"], allowedHeaders: ["content-type", "x-request-id"],
      }),
    });
    const router = new Router();
    router.addRoute("GET", "/ok", () => Response.json({ ok: true }));
    router.addRoute("GET", "/typed", () => { throw HttpException.forbidden(); });
    router.addRoute("GET", "/unknown", () => { throw new Error("private"); });
    container.register("router", () => router);
    container.register("httpErrorInterceptor", () => new HttpErrorInterceptor(new Logger(adapter), () => "generated-id"));
    const app = await container.resolve<KernelApp>("app");
    const headers = { Origin: "https://app.test", "X-Request-ID": "  public-non-uuid#hash  " };
    for (const [path, status] of [["/ok", 200], ["/missing", 404], ["/typed", 403], ["/unknown", 500]] as const) {
      const response = await app.fetch(new Request(`http://api.test${path}`, { headers }));
      expect(response.status).toBe(status);
      expect(response.headers.get("x-request-id")).toBe("public-non-uuid#hash");
      expect(response.headers.get("access-control-allow-origin")).toBe("https://app.test");
      expect(response.headers.get("access-control-allow-credentials")).toBe("true");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    }
    const denied = await app.fetch(new Request("http://api.test/ok", { headers: { Origin: "https://evil.test" } }));
    expect(denied.status).toBe(403);
    expect(denied.headers.get("x-request-id")).toBe("generated-id");
    expect(denied.headers.has("access-control-allow-origin")).toBe(false);
    expect(denied.headers.get("x-frame-options")).toBe("DENY");
    expect(await denied.json()).toMatchObject({ code: "CORS_ORIGIN_DENIED", requestId: "generated-id" });
    const preflight = await app.fetch(new Request("http://api.test/ok", {
      method: "OPTIONS",
      headers: { Origin: "https://app.test", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Content-Type" },
    }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("x-request-id")).toBe("generated-id");
    expect(adapter.entries.filter((entry) => entry.message === "HTTP request")).toHaveLength(6);
    await container.dispose();
  });

  it("builds the policy from configuration and rejects wildcard credentials during app startup", async () => {
    const configured = createApplicationContainer([], {}, { configService: new ConfigService({
      CORS_ALLOWED_ORIGINS: "https://app.test",
      CORS_ALLOW_CREDENTIALS: "true",
      CORS_ALLOWED_METHODS: "GET,POST",
      CORS_ALLOWED_HEADERS: "Content-Type,X-Request-ID",
      HTTP_STRICT_TRANSPORT_SECURITY: "max-age=60",
    }) });
    const policy = await configured.resolve<HttpSecurityPolicy>("httpSecurityPolicy");
    const response = await policy.handle(new Request("http://api.test", { headers: { Origin: "https://app.test" } }), async () => new Response());
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=60");
    await configured.dispose();

    const invalid = createApplicationContainer([], {}, { configService: new ConfigService({
      CORS_ALLOWED_ORIGINS: "*", CORS_ALLOW_CREDENTIALS: "true",
    }) });
    await expect(invalid.resolve("app")).rejects.toThrow(/wildcard.*credentials/i);
  });

  it("allows replacing the registered policy through DI", async () => {
    const container = createApplicationContainer([]);
    container.register("httpSecurityPolicy", () => new HttpSecurityPolicy({ allowedOrigins: ["https://custom.test"] }));
    const app = await container.resolve<KernelApp>("app");
    const response = await app.fetch(new Request("http://api.test/missing", { headers: { Origin: "https://custom.test" } }));
    expect(response.headers.get("access-control-allow-origin")).toBe("https://custom.test");
    await container.dispose();
  });

  it("preserves HEAD producer work for middleware short-circuits", async () => {
    const container = createApplicationContainer([], {}, { logger: new Logger(new InMemoryLoggerAdapter()) });
    const app = await container.resolve<KernelApp>("app");
    const router = await container.resolve<Router>("router");
    let cancelled = false;
    const producer = Promise.withResolvers<void>();
    router.use(async () => trackResponseWork(new Response(new ReadableStream({
      cancel() { cancelled = true; },
    })), producer.promise));
    const response = await app.fetch(new Request("http://test/", { method: "HEAD" }));
    expect(response.body).toBeNull();
    expect(cancelled).toBe(true);
    expect(getResponseWork(response)).toBeDefined();
    producer.resolve();
    await getResponseWork(response);
    await container.dispose();
  });

  it("createApplicationContainer is defined", () => {
    expect(createApplicationContainer).toBeDefined();
  });

  it("createApplicationContainer return the intance of Container", () => {
    const container = createApplicationContainer();
    expect(container).toBeInstanceOf(Container);
  })
});