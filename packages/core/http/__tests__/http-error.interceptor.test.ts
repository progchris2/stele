import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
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

describe("HTTP log preparation", () => {
  it("skips correlation work for suppressed info lines but still logs errors", async () => {
    const entries: LogEntry[] = [];
    const interceptor = createInterceptor(entries);
    const prepare = vi.spyOn(interceptor as unknown as { logContext: () => void }, "logContext");
    const request = new Request("http://local", { headers: { "x-request-id": "opaque" } });
    const ok = await interceptor.middleware(request, async () => new Response(null));
    expect(ok.headers.get("x-request-id")).toBe("opaque");
    expect(prepare).not.toHaveBeenCalled();
    await interceptor.middleware(request, async () => { throw new Error("failure"); });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(entries[0]?.context?.requestIdHash).toBe(createHash("sha256").update("opaque").digest("hex"));
  });

  it("respects info overrides even when the base adapter filters info", async () => {
    const info = vi.fn();
    class Custom extends InMemoryLoggerAdapter {
      override info = info;
    }
    const interceptor = new HttpErrorInterceptor(new Logger(new Custom("error")));
    await interceptor.middleware(new Request("http://local"), async () => new Response(null));
    expect(info).toHaveBeenCalledTimes(1);
  });
});

describe("HttpException", () => {
  it("rejects non-error HTTP statuses", () => {
    expect(
      () => new HttpException({ status: 200, code: "NOT_AN_ERROR" }),
    ).toThrow("between 400 and 599");
    expect(
      () => new HttpException({ status: 600, code: "INVALID_STATUS" }),
    ).toThrow("between 400 and 599");
  });

  it("uses the standard title for known statuses", () => {
    const error = new HttpException({
      status: 404,
      code: "RESOURCE_NOT_FOUND",
    });

    expect(error.title).toBe("Not Found");
    expect(error.type).toBe("about:blank");
  });
});

describe("HttpErrorInterceptor", () => {
  it.each([
    [400, "Bad Request"], [401, "Unauthorized"], [403, "Forbidden"],
    [404, "Not Found"], [405, "Method Not Allowed"], [409, "Conflict"],
    [413, "Content Too Large"], [415, "Unsupported Media Type"],
    [429, "Too Many Requests"], [500, "Internal Server Error"], [503, "Service Unavailable"],
  ] as const)("renders status %i with protected headers and its standard title", async (status, title) => {
    const error = new HttpException({
      status, code: `STATUS_${status}`, title: "ignored about:blank override",
      headers: {
        "CoNtEnT-TyPe": "text/plain", "CaChE-CoNtRoL": "public",
        "X-ReQuEsT-Id": "override", "WWW-Authenticate": "Basic realm=example",
        "Allow": "GET, HEAD", "Retry-After": "60",
      },
    });
    const response = await createInterceptor().middleware(new Request("http://test/error"), async () => { throw error; });
    expect(response.status).toBe(status);
    expect(response.headers.get("Content-Type")).toBe("application/problem+json");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Request-ID")).toBe("generated-request-id");
    expect(response.headers.get("www-authenticate")).toBe("Basic realm=example");
    expect(response.headers.get("allow")).toBe("GET, HEAD");
    expect(response.headers.get("retry-after")).toBe("60");
    expect(await response.json()).toEqual({ type: "about:blank", title, status, code: `STATUS_${status}`, instance: "/error", requestId: "generated-request-id" });
    expect(error.headers.get("content-type")).toBe("text/plain");
  });

  it("preserves the public helpers' protocol headers", async () => {
    const errors = [
      [HttpException.unauthorized(), "www-authenticate", "Bearer"],
      [HttpException.unauthorized({ headers: { "wWw-AuThEnTiCaTe": "Basic realm=custom" } }), "www-authenticate", "Basic realm=custom"],
      [HttpException.methodNotAllowed(["GET", "HEAD"]), "allow", "GET, HEAD"],
      [HttpException.tooManyRequests(1.2), "retry-after", "2"],
      [HttpException.serviceUnavailable(2.1), "retry-after", "3"],
      [HttpException.serviceUnavailable(undefined, { headers: { "rEtRy-AfTeR": "120" } }), "retry-after", "120"],
    ] as const;
    for (const [error, header, value] of errors) {
      const response = await createInterceptor().middleware(new Request("http://test/"), async () => { throw error; });
      expect(response.headers.get(header)).toBe(value);
      expect(await response.json()).toMatchObject({ status: response.status });
    }
  });
  it.each([
    "Bearer auth-fixture",
    "alice@example.test",
    "------------------------------------",
    "123e4567-e89b-42d3-a456-426614174000?token=secret",
    " request-123 ",
    "test-request-id",
    "id",
  ])(
    "preserves public supplied correlation %j but logs only its digest",
    async (supplied) => {
      const entries: LogEntry[] = [];
      const id = supplied.trim();
      const hash = createHash("sha256").update(id).digest("hex");
      const interceptor = createInterceptor(entries, id);
      const error = new Error("message-secret", {
        cause: new Error("cause-secret"),
      });
      const response = await interceptor.middleware(
        new Request("http://localhost/accounts?token=query-secret", {
          headers: { "x-request-id": supplied },
        }),
        async () => {
          throw error;
        },
      );
      expect(response.headers.get("x-request-id")).toBe(id);
      expect(await response.json()).toMatchObject({ requestId: id });
      expect(entries[0]?.context).toMatchObject({
        requestIdHash: hash,
        status: 500,
        category: "unhandled",
      });
      expect(entries[0]?.context).not.toHaveProperty("requestId");
      expect(entries[0]?.context).not.toHaveProperty("pathname");
      expect(JSON.stringify(entries)).not.toContain(id);
      expect(JSON.stringify(entries)).not.toContain("message-secret");
      expect(JSON.stringify(entries)).not.toContain("cause-secret");
      expect(JSON.stringify(entries)).not.toContain("query-secret");
    },
  );
  it.each(["", "   ", "x".repeat(129)])(
    "uses the injected public ID for empty or overlong header %j",
    async (supplied) => {
      const adapter = new InMemoryLoggerAdapter();
      const interceptor = new HttpErrorInterceptor(
        new Logger(adapter),
        () => "id",
      );
      const response = await interceptor.middleware(
        new Request("http://localhost/", {
          headers: { "x-request-id": supplied },
        }),
        async () => {
          throw new Error("error-secret");
        },
      );
      expect(response.headers.get("x-request-id")).toBe("id");
      expect(await response.json()).toMatchObject({ requestId: "id" });
      for (const entry of adapter.entries) {
        expect(entry.context?.requestIdHash).toBe(
          createHash("sha256").update("id").digest("hex"),
        );
        expect(entry.context).not.toHaveProperty("requestId");
        expect(entry.context).not.toHaveProperty("pathname");
      }
    },
  );

  it("accepts a trimmed 128-character public ID without emitting its text", async () => {
    const adapter = new InMemoryLoggerAdapter();
    const id = "x".repeat(128);
    const interceptor = new HttpErrorInterceptor(new Logger(adapter));
    const response = await interceptor.middleware(
      new Request("http://localhost/", {
        headers: { "x-request-id": ` ${id} ` },
      }),
      async () => new Response("ok"),
    );
    expect(response.headers.get("x-request-id")).toBe(id);
    expect(adapter.entries[0]?.context?.requestIdHash).toBe(
      createHash("sha256").update(id).digest("hex"),
    );
    expect(JSON.stringify(adapter.entries)).not.toContain(id);
  });

  it("preserves injected IDs and omits all raw path/method secrets without mutating the error", async () => {
    const adapter = new InMemoryLoggerAdapter();
    const interceptor = new HttpErrorInterceptor(
      new Logger(adapter),
      () => "generator-secret",
    );
    const cause = new Error("cause-secret");
    const error = new Error("message-secret", { cause });
    const request = new Request(
      "http://localhost/users/alice%40example.test?token=query-secret",
    );
    Object.defineProperty(request, "method", { value: "SECRET" });
    const response = await interceptor.middleware(request, async () => {
      throw error;
    });
    const id = response.headers.get("x-request-id");
    expect(id).toBe("generator-secret");
    for (const entry of adapter.entries) {
      expect(entry.context?.requestIdHash).toBe(
        createHash("sha256").update("generator-secret").digest("hex"),
      );
      expect(entry.context).not.toHaveProperty("requestId");
      expect(entry.context).not.toHaveProperty("pathname");
      expect(entry.context).not.toHaveProperty("method");
    }
    expect(JSON.stringify(adapter.entries)).not.toMatch(
      /generator-secret|message-secret|cause-secret|query-secret|alice/,
    );
    expect(error.cause).toBe(cause);
    expect(error.message).toBe("message-secret");
  });

  it("omits Bun error text and causes from framework logs", () => {
    const adapter = new InMemoryLoggerAdapter();
    const interceptor = new HttpErrorInterceptor(new Logger(adapter));
    const response = interceptor.handleBunError(
      new Error("bun-secret", { cause: new Error("cause-secret") }),
    );
    expect(response.status).toBe(500);
    expect(adapter.entries[0]?.context).toMatchObject({
      status: 500,
      category: "unhandled",
      requestId: response.headers.get("x-request-id"),
    });
    expect(JSON.stringify(adapter.entries)).not.toContain("secret");
  });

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
        requestIdHash: createHash("sha256")
          .update("generated-request-id")
          .digest("hex"),
        method: "POST",
        status: 500,
        category: "unhandled",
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

  it("invokes onError with the original error and requestId without leaking details or letting hook failures alter the response", async () => {
    const adapter = new InMemoryLoggerAdapter("error");
    const observed: Array<{ error: unknown; requestId: string }> = [];
    const boom = new Error("secret-db-password");
    const interceptor = new HttpErrorInterceptor(
      new Logger(adapter),
      () => "diag-id",
      undefined,
      (error, requestId) => {
        observed.push({ error, requestId });
        throw new Error("hook-boom");
      },
    );

    const response = await interceptor.middleware(
      new Request("http://localhost/boom"),
      async () => {
        throw boom;
      },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      instance: "/boom",
      code: "INTERNAL_SERVER_ERROR",
      requestId: "diag-id",
    });
    expect(observed).toEqual([{ error: boom, requestId: "diag-id" }]);
    expect(JSON.stringify(adapter.entries)).not.toContain("secret-db-password");
    expect(JSON.stringify(adapter.entries)).not.toContain("hook-boom");
  });

  it("swallows async rejections from onError without changing the 500 response", async () => {
    const interceptor = new HttpErrorInterceptor(
      new Logger(new InMemoryLoggerAdapter("error")),
      () => "async-diag-id",
      undefined,
      async () => {
        throw new Error("async-hook-failure");
      },
    );

    const response = await interceptor.middleware(
      new Request("http://localhost/async-boom"),
      async () => {
        throw new Error("private-failure");
      },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      requestId: "async-diag-id",
    });
  });
});
