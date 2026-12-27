import { describe, expect, it } from "vitest";
import { Router } from "../../router/router";
import { BufferedResponse } from "../response-work";
import { HttpSecurityPolicy } from "../security-policy";

const securityHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
} as const;

function expectSecurityHeaders(response: Response): void {
  for (const [name, value] of Object.entries(securityHeaders)) {
    expect(response.headers.get(name)).toBe(value);
  }
}

describe("HttpSecurityPolicy", () => {
  it("applies the final policy after router middleware can change a JSON response", async () => {
    const policy = new HttpSecurityPolicy();
    const router = new Router();
    router.addRoute("GET", "/data", request => BufferedResponse.encode({ ok: true }, request));
    router.use(async (_, next) => {
      const result = await next();
      result.headers.delete("content-security-policy");
      result.headers.set("x-frame-options", "SAMEORIGIN");
      return result;
    });
    const request = new Request("https://api.test/data");
    policy.admit(request);
    const result = policy.decorateResponse(request, await router.handleRequest(request));
    expectSecurityHeaders(result);
  });

  it("copies configured headers on private JSON without sharing mutations across requests", () => {
    const policy = new HttpSecurityPolicy({
      allowedOrigins: ["https://client.test"],
      strictTransportSecurity: "max-age=120",
      contentSecurityPolicy: "default-src 'self'",
    });
    for (const id of ["one", "two"]) {
      const request = new Request("https://api.test/" + id);
      policy.admit(request);
      const response = BufferedResponse.encode({ id }, request);
      expect(response.headers.get("strict-transport-security")).toBe("max-age=120");
      expect(response.headers.get("content-security-policy")).toBe("default-src 'self'");
      expect(response.headers.has("x-request-id")).toBe(false);
      expect(response.headers.has("access-control-allow-origin")).toBe(false);
      response.headers.set("x-request-id", id);
      if (id === "one") request.headers.set("origin", "https://client.test");
      const result = policy.decorateResponse(request, response);
      expect(result.headers.get("vary")).toBe("Origin");
      expect(result.headers.get("access-control-allow-origin")).toBe(id === "one" ? "https://client.test" : null);
      expect(result.headers.get("x-request-id")).toBe(id);
      expect(result.headers.get("content-type")).toBe(Response.json({}).headers.get("content-type"));
      result.headers.delete("strict-transport-security");
    }
  });

  it("normalizes configured URL origins and matches only the exact scheme, host, and port", async () => {
    const policy = new HttpSecurityPolicy({ allowedOrigins: ["https://EXAMPLE.test:443"] });
    const allowed = await policy.handle(
      new Request("http://api.test/", { headers: { Origin: "https://example.test" } }),
      async () => new Response("ok"),
    );
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://example.test");
    expect(allowed.headers.get("vary")).toBe("Origin");
    await expect(policy.handle(
      new Request("http://api.test/", { headers: { Origin: "https://example.test.evil" } }),
      async () => new Response("unreachable"),
    )).rejects.toMatchObject({ status: 403, code: "CORS_ORIGIN_DENIED" });
  });

  it.each([
    "not a URL",
    "null",
    "file:///tmp/example",
    "https://example.test/path",
    "https://example.test?query=yes",
    "https://user@example.test",
  ])("rejects invalid configured origin %j", (origin) => {
    expect(() => new HttpSecurityPolicy({ allowedOrigins: [origin] })).toThrow(/allowed origin/i);
  });

  it("allows wildcard origins without credentials and rejects wildcard credentials at startup", async () => {
    expect(() => new HttpSecurityPolicy({ allowedOrigins: ["*"], credentials: true })).toThrow(/wildcard.*credentials/i);
    const response = await new HttpSecurityPolicy({ allowedOrigins: ["*"] }).handle(
      new Request("http://api.test/", { headers: { Origin: "https://public.test" } }),
      async () => new Response("ok"),
    );
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.has("access-control-allow-credentials")).toBe(false);
  });

  it("answers valid preflight without invoking the router", async () => {
    let called = false;
    const policy = new HttpSecurityPolicy({
      allowedOrigins: ["https://app.test"],
      credentials: true,
      allowedMethods: ["GET", "POST"],
      allowedHeaders: ["Content-Type", "X-Request-ID"],
    });
    const response = await policy.handle(new Request("http://api.test/items", {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.test",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type, X-Request-ID",
      },
    }), async () => { called = true; return new Response(); });
    expect(called).toBe(false);
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    expect(response.headers.get("access-control-allow-origin")).toBe("https://app.test");
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST");
    expect(response.headers.get("access-control-allow-headers")).toBe("Content-Type, X-Request-ID");
    expect(response.headers.get("vary")).toBe("Origin, Access-Control-Request-Method, Access-Control-Request-Headers");
    expectSecurityHeaders(response);
  });

  it.each([
    ["DELETE", undefined],
    ["POST", "x-not-allowed"],
  ])("denies preflight method/header outside configured allowlists", async (method, headers) => {
    const policy = new HttpSecurityPolicy({
      allowedOrigins: ["https://app.test"],
      allowedMethods: ["POST"],
      allowedHeaders: ["content-type"],
    });
    await expect(policy.handle(new Request("http://api.test/", {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.test",
        "Access-Control-Request-Method": method,
        ...(headers ? { "Access-Control-Request-Headers": headers } : {}),
      },
    }), async () => new Response())).rejects.toMatchObject({ status: 403, code: "CORS_PREFLIGHT_DENIED" });
  });

  it("adds security headers without CORS headers when Origin is absent and preserves response headers/work shape", async () => {
    const response = await new HttpSecurityPolicy().handle(
      new Request("http://api.test/"),
      async () => new Response("ok", { headers: { "x-application": "kept", Vary: "Accept-Encoding" } }),
    );
    expect(response.headers.get("x-application")).toBe("kept");
    expect(response.headers.get("vary")).toBe("Accept-Encoding, Origin");
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    expectSecurityHeaders(response);
  });

  it.each([undefined, "https://app.test"])("removes conflicting permissions for Origin %s", async origin => {
    const policy = new HttpSecurityPolicy({ allowedOrigins: ["https://app.test"] });
    const response = await policy.handle(
      new Request("https://api.test/", { headers: origin ? { Origin: origin } : {} }),
      async () => new Response(null, { headers: {
        "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "DELETE",
        "Access-Control-Expose-Headers": "X-Secret", "Vary": "Accept, origin",
      } }),
    );
    expect(response.headers.get("access-control-allow-origin")).toBe(origin ?? null);
    for (const key of ["Allow-Credentials", "Allow-Headers", "Allow-Methods", "Expose-Headers"]) {
      expect(response.headers.has("access-control-" + key)).toBe(false);
    }
    expect(response.headers.get("vary")).toBe("Accept, origin");
  });

  it("emits HSTS only when explicitly configured", async () => {
    const plain = await new HttpSecurityPolicy().handle(new Request("http://api.test/"), async () => new Response());
    expect(plain.headers.has("strict-transport-security")).toBe(false);
    const hardened = await new HttpSecurityPolicy({ strictTransportSecurity: "max-age=31536000" }).handle(
      new Request("https://api.test/"), async () => new Response(),
    );
    expect(hardened.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  it("lets the developer own CORS completely when cors is false", async () => {
    const policy = new HttpSecurityPolicy({ cors: false });
    const response = await policy.handle(
      new Request("http://api.test/items", {
        method: "OPTIONS",
        headers: {
          Origin: "https://other.test",
          "Access-Control-Request-Method": "DELETE",
        },
      }),
      async () =>
        new Response("custom-preflight", {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "https://other.test",
            "Access-Control-Allow-Methods": "DELETE",
            "Access-Control-Expose-Headers": "X-Custom",
          },
        }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://other.test");
    expect(response.headers.get("access-control-allow-methods")).toBe("DELETE");
    expect(response.headers.get("access-control-expose-headers")).toBe("X-Custom");
    expect(response.headers.has("vary")).toBe(false);
    expectSecurityHeaders(response);
  });

  it("omits CORS headers instead of throwing 403 when rejectDisallowedOrigins is false", async () => {
    const policy = new HttpSecurityPolicy({
      allowedOrigins: ["https://app.test"],
      rejectDisallowedOrigins: false,
    });
    const response = await policy.handle(
      new Request("http://api.test/items", {
        headers: { Origin: "https://other.test" },
      }),
      async () => new Response("ok"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    expectSecurityHeaders(response);

    const preflight = await policy.handle(
      new Request("http://api.test/items", {
        method: "OPTIONS",
        headers: {
          Origin: "https://other.test",
          "Access-Control-Request-Method": "POST",
        },
      }),
      async () => new Response("unreachable"),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.has("access-control-allow-origin")).toBe(false);
    expect(preflight.headers.has("access-control-allow-methods")).toBe(false);
  });
});
