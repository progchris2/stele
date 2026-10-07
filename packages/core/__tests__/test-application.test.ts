import { describe, expect, it } from "vitest";
import { HttpException } from "../http/http.exception";
import { HttpErrorInterceptor } from "../http/http-error.interceptor";
import type { ApplicationModule } from "../modules/application-module";
import type { LifecycleResource } from "../resources/lifecycle";
import { InMemoryLoggerAdapter, Logger } from "../services/logger";
import {
  createTestApplication,
  withTestApplication,
} from "../testing/test-application";

function lifecycleModule(events: string[]): ApplicationModule {
  const resource: LifecycleResource = {
    name: "test-resource",
    async start() {
      events.push("start");
    },
    async stop() {
      events.push("stop");
    },
  };

  return {
    name: "test-module",
    async getRouteHandlers() {
      return {};
    },
    getResources() {
      return [resource];
    },
  };
}

describe("test application", () => {
  it("uses the production router pipeline with DI overrides", async () => {
    const logger = new Logger(new InMemoryLoggerAdapter("error"));
    const application = await createTestApplication({
      routes: [
        {
          method: "GET",
          path: "/accounts/:id",
          handle: () => {
            throw new HttpException({
              status: 404,
              code: "ACCOUNT_NOT_FOUND",
            });
          },
        },
      ],
      configureContainer(container) {
        container.register("httpErrorInterceptor", () =>
          new HttpErrorInterceptor(logger, () => "test-request-id"),
        );
      },
    });

    try {
      const response = await application.fetch(
        new Request("http://test/accounts/42"),
      );

      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toBe(
        "application/problem+json",
      );
      expect(await response.json()).toEqual({
        type: "about:blank",
        title: "Not Found",
        status: 404,
        instance: "/accounts/42",
        code: "ACCOUNT_NOT_FOUND",
        requestId: "test-request-id",
      });
    } finally {
      await application.close();
    }
  });

  it("closes resources after successful and failed test callbacks", async () => {
    const successfulEvents: string[] = [];
    const result = await withTestApplication(
      {
        modules: [lifecycleModule(successfulEvents)],
        routes: [
          { method: "GET", path: "/", handle: () => new Response("ok") },
        ],
      },
      async (application) => {
        const response = await application.fetch(
          new Request("http://test/"),
        );
        return response.text();
      },
    );

    expect(result).toBe("ok");
    expect(successfulEvents).toEqual(["start", "stop"]);

    const failedEvents: string[] = [];
    const failure = new Error("assertion failed");
    await expect(
      withTestApplication(
        {
          modules: [lifecycleModule(failedEvents)],
          routes: [],
        },
        () => {
          throw failure;
        },
      ),
    ).rejects.toBe(failure);
    expect(failedEvents).toEqual(["start", "stop"]);
  });

  it("rolls back resources when application creation fails", async () => {
    const events: string[] = [];
    const handler = () => new Response("ok");

    await expect(
      createTestApplication({
        modules: [lifecycleModule(events)],
        routes: [
          { method: "GET", path: "/users/:id", handle: handler },
          { method: "GET", path: "/users/:name", handle: handler },
        ],
      }),
    ).rejects.toThrow("Route collision");
    expect(events).toEqual(["start", "stop"]);
  });

  it("closes once and rejects requests after close", async () => {
    const events: string[] = [];
    const application = await createTestApplication({
      modules: [lifecycleModule(events)],
      routes: [],
    });

    await Promise.all([application.close(), application.close()]);

    expect(events).toEqual(["start", "stop"]);
    await expect(
      application.fetch(new Request("http://test/")),
    ).rejects.toThrow("Test application is closed");
  });
});
