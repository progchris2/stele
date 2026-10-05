import { describe, expect, it } from "vitest";
import { HttpErrorInterceptor } from "@stele/http/http-error.interceptor";
import {
  InMemoryLoggerAdapter,
  Logger,
  type LogEntry,
} from "@stele/services/logger";

describe("HttpErrorInterceptor", () => {
  it("propagates the request id on successful responses", async () => {
    const interceptor = new HttpErrorInterceptor(
      new Logger(new InMemoryLoggerAdapter("error")),
    );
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

  it("returns a safe JSON response and logs an unexpected error", async () => {
    const entries: LogEntry[] = [];
    const interceptor = new HttpErrorInterceptor(
      new Logger(
        new InMemoryLoggerAdapter("error", (entry) => entries.push(entry)),
      ),
      () => "generated-request-id",
    );

    const response = await interceptor.middleware(
      new Request("http://localhost/chat", { method: "POST" }),
      async () => {
        throw new Error("database password leaked");
      },
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-request-id")).toBe("generated-request-id");
    expect(await response.json()).toEqual({
      error: "Internal Server Error",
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

  it("provides the same JSON fallback to Bun.serve.error", async () => {
    const interceptor = new HttpErrorInterceptor(
      new Logger(new InMemoryLoggerAdapter("error")),
      () => "bun-error-id",
    );

    const response = interceptor.handleBunError(new Error("Bun failure"));

    expect(response.status).toBe(500);
    expect(response.headers.get("x-request-id")).toBe("bun-error-id");
    expect(await response.json()).toEqual({
      error: "Internal Server Error",
      code: "INTERNAL_SERVER_ERROR",
      requestId: "bun-error-id",
    });
  });
});
