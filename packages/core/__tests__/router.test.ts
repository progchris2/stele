import { describe, expect, it } from "vitest";
import { Router } from "../router/router";

describe("Router", () => {
  it("keeps required captures isolated across literal mismatches and normalized paths", async () => {
    const router = new Router();
    router.addRoute("GET", "/org/:id/a/:user", () => new Response("wrong"));
    router.addRoute("GET", "/org/:__proto__/b/:constructor", (_, ctx) => {
      expect(Object.getPrototypeOf(ctx.params)).toBe(Object.prototype);
      return Response.json(ctx.params);
    });
    const path = "http://local/org//a%2Fb/b/123/?q=abc";
    const found = await router.handleRequest(new Request(path));
    expect(await found.json()).toEqual({ ["__proto__"]: "a%2Fb", constructor: "123" });
    const wrongMethod = await router.handleRequest(new Request(path, { method: "POST" }));
    expect(wrongMethod.headers.get("allow")).toBe("GET, HEAD");
    for (const suffix of ["/org/1/b", "/org/1/b/2/3"]) {
      expect((await router.handleRequest(new Request("http://local" + suffix))).status).toBe(404);
    }
  });

  it.each([true, false])("prefers exact paths and required parameters in either registration order (%s)", async reverse => {
    const paths = ["/", "/*root", "/users", "/users/:id", "/users/:id?", "/users/*rest", "/projects/:id", "/projects/:id/*tail"];
    const router = new Router();
    for (const path of reverse ? paths.reverse() : paths) {
      router.addRoute("GET", path, () => new Response(null, { headers: { "x-handler": path } }));
    }
    for (const method of ["GET", "HEAD"]) {
      for (const [url, pattern] of [["/", "/"], ["/users/", "/users"], ["/users/2", "/users/:id"], ["/users/a/b", "/users/*rest"], ["/projects/1", "/projects/:id"]] as const) {
        const response = await router.handleRequest(new Request("http://local" + url, { method }));
        expect(response.headers.get("x-handler")).toBe(pattern);
      }
    }
  });

  it("matches dynamic and optional segments", async () => {
    const router = new Router([
      {
        method: "GET",
        path: "/users/:id?/:tab?",
        handle: (_req, ctx) => Response.json(ctx.params),
      },
    ]);

    const responseWithId = await router.handleRequest(
      new Request("http://localhost/users/42"),
    );
    const responseWithoutId = await router.handleRequest(
      new Request("http://localhost/users"),
    );

    expect(await responseWithId.json()).toEqual({ id: "42" });
    expect(await responseWithoutId.json()).toEqual({});
  });

  it("returns 405 with Allow header when the path exists but the method does not", async () => {
    const router = new Router([
      {
        method: "GET",
        path: "/health",
        handle: () => Response.json({ ok: true }),
      },
    ]);

    const response = await router.handleRequest(
      new Request("http://localhost/health", { method: "POST" }),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
    expect(await response.json()).toEqual({ error: "Method Not Allowed" });
  });

  it("matches a named terminal wildcard including the base path", async () => {
    // Arrange
    const router = new Router([
      {
        method: "GET",
        path: "/api/auth/*path",
        handle: (_request, context) => Response.json(context.params),
      },
    ]);

    // Act
    const nested = await router.handleRequest(
      new Request("http://localhost/api/auth/callback/oidc"),
    );
    const base = await router.handleRequest(
      new Request("http://localhost/api/auth"),
    );

    // Assert
    expect(await nested.json()).toEqual({ path: "callback/oidc" });
    expect(await base.json()).toEqual({ path: "" });
  });

  it("prioritizes static and parameter routes over wildcards", async () => {
    // Arrange
    const router = new Router([
      {
        method: "GET",
        path: "/api/auth/*path",
        handle: () => new Response("wildcard"),
      },
      {
        method: "GET",
        path: "/api/auth/:action",
        handle: () => new Response("parameter"),
      },
      {
        method: "GET",
        path: "/api/auth/session",
        handle: () => new Response("static"),
      },
    ]);

    // Act
    const staticResponse = await router.handleRequest(
      new Request("http://localhost/api/auth/session"),
    );
    const parameterResponse = await router.handleRequest(
      new Request("http://localhost/api/auth/sign-in"),
    );
    const wildcardResponse = await router.handleRequest(
      new Request("http://localhost/api/auth/callback/oidc"),
    );

    // Assert
    expect(await staticResponse.text()).toBe("static");
    expect(await parameterResponse.text()).toBe("parameter");
    expect(await wildcardResponse.text()).toBe("wildcard");
  });

  it("uses wildcard matches when computing Method Not Allowed", async () => {
    // Arrange
    const router = new Router([
      {
        method: "POST",
        path: "/api/auth/*path",
        handle: () => new Response("ok"),
      },
    ]);

    // Act
    const response = await router.handleRequest(
      new Request("http://localhost/api/auth/sign-in", { method: "DELETE" }),
    );

    // Assert
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it.each(["/api/*path/more", "/api/*"])(
    "rejects invalid wildcard route %s",
    (path) => {
      // Arrange
      const createRouter = () =>
        new Router([{ method: "GET", path, handle: () => new Response("ok") }]);

      // Act / Assert
      expect(createRouter).toThrow("Route wildcard must be named and terminal");
    },
  );

  it("rejects duplicate and structurally colliding routes", () => {
    const handler = () => new Response("ok");
    const router = new Router([{ method: "GET", path: "/users/:id", handle: handler }]);

    expect(() => router.addRoute("get", "/users/:id", handler)).toThrow(
      'Duplicate route "GET /users/:id"',
    );
    expect(() => router.addRoute("GET", "/users/:name", handler)).toThrow(
      'Route collision "GET /users/:name" conflicts with "GET /users/:id"',
    );
    expect(() => router.addRoute("GET", "/users/:id/", handler)).toThrow(
      'Duplicate route "GET /users/:id/"',
    );

    expect(() => router.addRoute("POST", "/users/:name", handler)).not.toThrow();
  });

  it("uses GET for HEAD unless an explicit HEAD route exists", async () => {
    const router = new Router([
      {
        method: "GET",
        path: "/resource",
        handle: (_request, context) =>
          new Response(`get:${context.method}`, {
            status: 201,
            headers: { "x-handler": "get" },
          }),
      },
    ]);

    const fallback = await router.handleRequest(
      new Request("http://localhost/resource", { method: "HEAD" }),
    );
    expect(fallback.status).toBe(201);
    expect(fallback.headers.get("x-handler")).toBe("get");
    expect(await fallback.text()).toBe("");

    router.addRoute("HEAD", "/resource", () =>
      new Response("head", { status: 202, headers: { "x-handler": "head" } }),
    );
    const explicit = await router.handleRequest(
      new Request("http://localhost/resource", { method: "HEAD" }),
    );
    expect(explicit.status).toBe(202);
    expect(explicit.headers.get("x-handler")).toBe("head");
    expect(await explicit.text()).toBe("");
  });

  it("reports GET and implicit HEAD in a deterministic Allow header", async () => {
    const router = new Router([
      { method: "POST", path: "/resource", handle: () => new Response() },
      { method: "GET", path: "/resource", handle: () => new Response() },
    ]);

    const response = await router.handleRequest(
      new Request("http://localhost/resource", { method: "DELETE" }),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD, POST");
  });

  it("returns 400 for a request object with an invalid URL", async () => {
    const router = new Router();
    const request = { method: "GET", url: "not an absolute URL" } as Request;

    const response = await router.handleRequest(request);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Bad Request" });
  });

  it("executes middleware in onion order", async () => {
    const calls: string[] = [];
    const router = new Router([
      {
        method: "GET",
        path: "/",
        handle: () => {
          calls.push("handler");
          return Response.json({ ok: true });
        },
      },
    ]);

    router.use(async (_req, next) => {
      calls.push("first:before");
      const response = await next();
      calls.push("first:after");
      return response;
    });
    router.use(async (_req, next) => {
      calls.push("second:before");
      const response = await next();
      calls.push("second:after");
      return response;
    });

    const response = await router.handleRequest(
      new Request("http://localhost/"),
    );

    expect(response.status).toBe(200);
    expect(calls).toEqual([
      "first:before",
      "second:before",
      "handler",
      "second:after",
      "first:after",
    ]);
  });

  it("rejects middleware that calls next more than once", async () => {
    const router = new Router([
      { method: "GET", path: "/", handle: () => new Response("ok") },
    ]);
    router.use(async (_request, next) => {
      await next();
      return next();
    });

    await expect(
      router.handleRequest(new Request("http://localhost/")),
    ).rejects.toThrow("next() called multiple times");
  });
});

it("bounds optional matching and preserves backtracking for literals and parameters", async () => {
  const pattern = Array.from({length: 32}, (_, i) => "/:s" + i + "?").join("");
  const router = new Router([
    { method: "GET", path: pattern + "/end", handle: () => new Response("wrong") },
    { method: "GET", path: "/fixed?/fixed/:value?/:id", handle: (_, ctx) => Response.json(ctx.params) },
  ]);
  const miss = await router.handleRequest(new Request("http://test" + "/a".repeat(16)));
  expect(miss.status).toBe(404);
  const match = await router.handleRequest(new Request("http://test/fixed/42"));
  expect(await match.json()).toEqual({id:"42"});
});
