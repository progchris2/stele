import { describe, expect, it } from "vitest";
import { HttpErrorInterceptor } from "../http-error.interceptor";
import { InMemoryLoggerAdapter, LogEntry, Logger } from "../../services/logger";
import { HttpException } from "../http.exception";
import { Router } from "../../router/router";


function createInterceptor(
  entries: LogEntry[] = [],
  requestId = "generated-request-id",
): HttpErrorInterceptor {
  return new HttpErrorInterceptor(
    new Logger(
      new InMemoryLoggerAdapter("error", (entry) => entries.push(entry)),
    ),
    () => requestId,
  );
}

describe("HttpError", () => {
  it("rejects non-error HTTP statuses", () => {
    expect(
      () => new HttpException({ status: 200, code: "NOT_AN_ERROR" }),
    ).toThrow("between 400 and 599");
    expect(
      () => new HttpException({ status: 600, code: "INVALID_STATUS" }),
    ).toThrow("between 400 and 599");
  });

  it("uses the standard title for known statuses", () => {
    const error = new HttpException({ status: 404, code: "RESOURCE_NOT_FOUND" });

    expect(error.title).toBe("Not Found");
    expect(error.type).toBe("about:blank");
  });
});

describe("HttpErrorInterceptor", () => {
  it("propagates the request id on successful responses", async () => {
    const interceptor = createInterceptor();
    const request = new Request("http://localhost/health", {
      headers: { "x-request-id": "request-123" },
    });

    const response = await interceptor.middleware(request, async () =>
      Response.json({ ok: true }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-request-id")).toBe("request-123");
    expect(await response.json()).toEqual({ ok: true });
  });

  it("renders a typed error as RFC 9457 Problem Details through the router", async () => {
    const interceptor = createInterceptor([], "typed-request-id");
    const router = new Router();
    router.use(interceptor.middleware);
    router.addRoute("GET", "/accounts/:id", async () => {
      throw new HttpException({
        status: 404,
        type: "https://stele.dev/problems/account-not-found",
        title: "Account not found",
        detail: "No account exists for this identifier.",
        code: "ACCOUNT_NOT_FOUND",
        headers: {
          "retry-after": "30",
          "content-type": "text/plain",
          "x-request-id": "untrusted-override",
        },
      });
    });

    const response = await router.handleRequest(
      new Request("http://localhost/accounts/42"),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe(
      "application/problem+json",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-request-id")).toBe("typed-request-id");
    expect(response.headers.get("retry-after")).toBe("30");
    expect(await response.json()).toEqual({
      type: "https://stele.dev/problems/account-not-found",
      title: "Account not found",
      status: 404,
      detail: "No account exists for this identifier.",
      instance: "/accounts/42",
      code: "ACCOUNT_NOT_FOUND",
      requestId: "typed-request-id",
    });
  });

  it("returns an expurgated Problem Details response for an unknown error", async () => {
    const entries: LogEntry[] = [];
    const interceptor = createInterceptor(entries);

    const response = await interceptor.middleware(
      new Request("http://localhost/chat", { method: "POST" }),
      async () => {
        throw new Error("database password leaked");
      },
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe(
      "application/problem+json",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-request-id")).toBe("generated-request-id");
    expect(await response.json()).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      instance: "/chat",
      code: "INTERNAL_SERVER_ERROR",
      requestId: "generated-request-id",
    });
    expect(entries[0]).toMatchObject({
      level: "error",
      context: {
        requestId: "generated-request-id",
        method: "POST",
        pathname: "/chat",
      },
    });
  });

  it("provides the same Problem Details fallback to Bun.serve.error", async () => {
    const interceptor = createInterceptor([], "bun-error-id");

    const response = interceptor.handleBunError(new Error("Bun failure"));

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe(
      "application/problem+json",
    );
    expect(response.headers.get("x-request-id")).toBe("bun-error-id");
    expect(await response.json()).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      code: "INTERNAL_SERVER_ERROR",
      requestId: "bun-error-id",
    });
  });
});
