import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { HttpErrorInterceptor } from "../http/http-error.interceptor";
import { HttpException } from "../http/http.exception";
import { Router } from "../router/router";
import { ConfigService } from "../services/config.service";
import { createLogger } from "../services/logger";

const generatedId = "123e4567-e89b-42d3-a456-426614174000";
const suppliedId = "123e4567-e89b-42d3-a456-426614174001";
const secrets = [
  "auth-fixture",
  "cookie-fixture",
  "set-cookie-fixture",
  "query-fixture",
  "password-fixture",
  "alice@example.test",
  "message-fixture",
  "cause-fixture",
  "stack-fixture",
];

describe("OBS-02 HTTP logs", () => {
  it.each(["production", "development"])(
    "correlates real HTTP errors without sensitive bodies or error text in %s",
    async (environment) => {
      const chunks: string[] = [];
      const destination = new Writable({
        write(chunk, _encoding, callback) {
          chunks.push(chunk.toString());
          callback();
        },
      });
      const logger = createLogger(
        new ConfigService({ NODE_ENV: environment, NO_COLOR: "1" }),
        { destination },
      );
      const interceptor = new HttpErrorInterceptor(logger, () => generatedId);
      const cause = new Error("cause-fixture");
      const error = new Error("message-fixture", { cause });
      error.stack = "stack-fixture";
      const router = new Router();
      router.use(interceptor.middleware);
      router.addRoute("POST", "/accounts", async (request) => {
        await request.json();
        throw error;
      });
      router.addRoute("POST", "/reset/:token", async () => {
        throw error;
      });
      router.addRoute("POST", "/phone/:number", async () => {
        throw error;
      });
      router.addRoute("POST", "/rejected", async () => {
        throw new HttpException({
          status: 401,
          code: "message-fixture",
          detail: "alice@example.test",
          cause,
          headers: { "set-cookie": "set-cookie-fixture" },
        });
      });
      router.addRoute(
        "POST",
        "/success",
        async () =>
          new Response("alice@example.test", {
            headers: { "set-cookie": "set-cookie-fixture" },
          }),
      );
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => router.handleRequest(request),
      });
      try {
        for (const [path, status] of [
          ["accounts", 500],
          ["rejected", 401],
          ["success", 200],
        ] as const) {
          const response = await fetch(
            `http://127.0.0.1:${server.port}/${path}?token=query-fixture`,
            {
              method: "POST",
              headers: {
                "x-request-id": suppliedId,
                Authorization: "Bearer auth-fixture",
                Cookie: "cookie-fixture",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                password: "password-fixture",
                user: { email: "alice@example.test" },
              }),
            },
          );
          expect(response.status).toBe(status);
          expect(response.headers.get("x-request-id")).toBe(suppliedId);
          if (status !== 200)
            expect(await response.json()).toMatchObject({
              requestId: suppliedId,
            });
          else await response.text();
        }
        const invalidResponse = await fetch(
          `http://127.0.0.1:${server.port}/accounts?token=query-fixture`,
          {
            method: "POST",
            headers: {
              "x-request-id": "Bearer auth-fixture",
              "content-type": "application/json",
            },
            body: "{}",
          },
        );
        expect(invalidResponse.status).toBe(500);
        expect(invalidResponse.headers.get("x-request-id")).toBe(
          "Bearer auth-fixture",
        );
        expect(await invalidResponse.json()).toMatchObject({
          requestId: "Bearer auth-fixture",
        });
        for (const path of [
          "/reset/token-secret-ABC123",
          "/phone/15551234567",
        ]) {
          const response = await fetch(
            `http://127.0.0.1:${server.port}${path}`,
            { method: "POST" },
          );
          expect(response.status).toBe(500);
          expect(response.headers.get("x-request-id")).toBe(generatedId);
          expect(await response.json()).toMatchObject({
            requestId: generatedId,
            instance: path,
          });
        }
        const output = chunks.join("");
        expect(output).not.toContain("token-secret-ABC123");
        expect(output).not.toContain("15551234567");
        expect(output).toContain(
          createHash("sha256").update("Bearer auth-fixture").digest("hex"),
        );
        for (const secret of secrets) expect(output).not.toContain(secret);
        expect(output).toContain(suppliedId);
        expect(output).toContain("POST");
        expect(output).not.toContain("/accounts");
        expect(output).toContain("500");
        expect(output).toContain("401");
        if (environment === "production") {
          const entries = chunks.map((chunk) => JSON.parse(chunk));
          expect(
            entries.find((entry) => entry.msg === "http_error"),
          ).toMatchObject({
            requestId: suppliedId,
            method: "POST",
            status: 500,
            category: "unhandled",
          });
          expect(
            entries.find((entry) => entry.msg === "http_rejected"),
          ).toMatchObject({
            requestId: suppliedId,
            status: 401,
            category: "http_exception",
          });
          expect(
            entries.filter((entry) => entry.requestId === generatedId),
          ).toHaveLength(4);
          for (const entry of entries)
            expect(entry).not.toHaveProperty("pathname");
          const hashedEntries = entries.filter(
            (entry) =>
              entry.requestIdHash ===
              createHash("sha256").update("Bearer auth-fixture").digest("hex"),
          );
          expect(hashedEntries).toHaveLength(2);
          for (const entry of hashedEntries)
            expect(entry).not.toHaveProperty("requestId");
          expect(
            entries.find(
              (entry) =>
                entry.msg === "http_error" && entry.requestId === generatedId,
            ),
          ).toMatchObject({
            method: "POST",
            status: 500,
          });
        }
        expect(error.cause).toBe(cause);
        expect(error.message).toBe("message-fixture");
        expect(error.stack).toBe("stack-fixture");
      } finally {
        await server.stop(true);
        destination.end();
      }
    },
  );
});
