import { describe, expect, it } from "vitest";
import { Router } from "@stele/router/router";

describe("Router", () => {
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
    expect(response.headers.get("allow")).toBe("GET");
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

  it("executes middlewares before the route handler", async () => {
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
      calls.push("middleware:before");
      const response = await next();
      calls.push("middleware:after");
      return response;
    });

    const response = await router.handleRequest(
      new Request("http://localhost/"),
    );

    expect(response.status).toBe(200);
    expect(calls).toEqual(["middleware:before", "handler", "middleware:after"]);
  });
});
