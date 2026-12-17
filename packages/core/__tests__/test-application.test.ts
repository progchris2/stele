import { describe, expect, it, vi } from "vitest";
import type { Container } from "../DI/container";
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

async function acquireSingleton(
  container: Container,
  dispose: () => void | Promise<void>,
): Promise<void> {
  container.register("owned-service", () => ({}), { dispose });
  await container.resolve("owned-service");
}

function failingStopModule(stop: () => void | Promise<void>): ApplicationModule {
  return {
    name: "failing-stop",
    async getRouteHandlers() { return {}; },
    getResources() {
      return [{ name: "resource", async start() {}, async stop() { await stop(); } }];
    },
  };
}

describe("test application", () => {
  it("retains DI until delayed resource cleanup settles", async () => {
    vi.useFakeTimers();
    const release = Promise.withResolvers<void>();
    const dispose = vi.fn();
    try {
      const app = await createTestApplication({
        routes: [],
        modules: [failingStopModule(() => release.promise)],
        configureContainer: container => acquireSingleton(container, dispose),
      });
      const result = expect(app.close()).rejects.toBeInstanceOf(AggregateError);
      await vi.advanceTimersByTimeAsync(3001);
      expect(dispose).not.toHaveBeenCalled();
      release.resolve();
      await result;
      expect(dispose).toHaveBeenCalledOnce();
    } finally {
      release.resolve();
      vi.useRealTimers();
    }
  });

  it("disposes acquired singletons after close and failed callbacks", async () => {
    const dispose = vi.fn();
    const application = await createTestApplication({
      routes: [],
      configureContainer: (container) => acquireSingleton(container, dispose),
    });
    await application.close();
    await application.close();
    expect(dispose).toHaveBeenCalledTimes(1);

    const callbackError = new Error("callback failed");
    const callbackDispose = vi.fn();
    await expect(withTestApplication({
      routes: [],
      configureContainer: (container) => acquireSingleton(container, callbackDispose),
    }, () => { throw callbackError; })).rejects.toBe(callbackError);
    expect(callbackDispose).toHaveBeenCalledTimes(1);
  });

  it("disposes acquisitions when container configuration fails", async () => {
    const failure = new Error("configuration failed");
    const dispose = vi.fn();
    const events: string[] = [];
    await expect(createTestApplication({
      modules: [lifecycleModule(events)],
      async configureContainer(container) {
        await acquireSingleton(container, dispose);
        throw failure;
      },
    })).rejects.toBe(failure);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);
  });

  it("disposes acquisitions when application resolution fails", async () => {
    const failure = new Error("app creation failed");
    const events: string[] = [];
    await expect(createTestApplication({
      modules: [lifecycleModule(events)],
      async configureContainer(container) {
        await acquireSingleton(container, () => { events.push("dispose"); });
        container.register("app", () => { throw failure; });
      },
    })).rejects.toBe(failure);
    expect(events).toEqual(["start", "stop", "dispose"]);
  });

  it("continues DI cleanup after module stop fails", async () => {
    const failure = new Error("stop failed");
    const events: string[] = [];
    const application = await createTestApplication({
      routes: [],
      modules: [failingStopModule(() => { events.push("stop"); throw failure; })],
      configureContainer: (container) => acquireSingleton(container, () => { events.push("dispose"); }),
    });
    await expect(application.close()).rejects.toMatchObject({ errors: [failure] });
    await application.close();
    expect(events).toEqual(["stop", "dispose"]);
  });

  it("preserves module and DI errors when close fails", async () => {
    const stopError = new Error("stop failed");
    const disposeError = new Error("dispose failed");
    const application = await createTestApplication({
      routes: [],
      modules: [failingStopModule(() => { throw stopError; })],
      configureContainer: (container) => acquireSingleton(container, () => { throw disposeError; }),
    });
    const error = await application.close().catch((error: unknown) => error);
    expect(error).toBeInstanceOf(AggregateError);
    const aggregate = error as AggregateError;
    expect(aggregate.errors).toHaveLength(2);
    expect(aggregate.errors[0].errors).toEqual([stopError]);
    expect(aggregate.errors[1].errors).toEqual([disposeError]);
    expect(aggregate.cause).toBe(aggregate.errors[0]);
  });

  it("preserves creation and rollback failures including their causes", async () => {
    const creationError = new Error("creation failed");
    const stopError = new Error("stop failed");
    const disposeError = new Error("dispose failed");
    const error = await createTestApplication({
      modules: [failingStopModule(() => { throw stopError; })],
      async configureContainer(container) {
        await acquireSingleton(container, () => { throw disposeError; });
        container.register("app", () => { throw creationError; });
      },
    }).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(AggregateError);
    const aggregate = error as AggregateError;
    expect(aggregate.cause).toBe(creationError);
    expect(aggregate.errors[0]).toBe(creationError);
    const cleanup = aggregate.errors[1] as AggregateError;
    expect(cleanup.errors[0].errors).toEqual([stopError]);
    expect(cleanup.errors[1].errors).toEqual([disposeError]);
    expect(cleanup.cause).toBe(cleanup.errors[0]);
  });

  it("preserves configuration and callback errors when DI cleanup fails", async () => {
    for (const phase of ["configuration", "callback"] as const) {
      const failure = new Error(phase);
      const disposeError = new Error("dispose failed");
      const options = {
        routes: [],
        async configureContainer(container: Container) {
          await acquireSingleton(container, () => { throw disposeError; });
          if (phase === "configuration") throw failure;
        },
      };
      const operation = phase === "configuration"
        ? createTestApplication(options)
        : withTestApplication(options, () => { throw failure; });
      const error = await operation.catch((error: unknown) => error);
      expect(error).toBeInstanceOf(AggregateError);
      const aggregate = error as AggregateError;
      expect(aggregate.cause).toBe(failure);
      expect(aggregate.errors[0]).toBe(failure);
      expect(aggregate.errors[1].errors).toEqual([disposeError]);
    }
  });

  it("coalesces concurrent close through DI disposal and closes immediately", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const stop = vi.fn(async () => {});
    const dispose = vi.fn(() => gate);
    const application = await createTestApplication({
      routes: [],
      modules: [failingStopModule(stop)],
      configureContainer: (container) => acquireSingleton(container, dispose),
    });
    const first = application.close();
    expect(application.close()).toBe(first);
    await expect(application.fetch(new Request("http://test/"))).rejects.toThrow("Test application is closed");
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
    expect(application.close()).toBe(first);
    release();
    await first;
    await application.close();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
  it.each(["typed", "unknown", "double-next", "short"] as const)("encloses configured public middleware: %s", async (mode) => {
    const adapter = new InMemoryLoggerAdapter();
    await withTestApplication({
      routes: [{ method: "GET", path: "/", handle: () => new Response("handler") }],
      logger: new Logger(adapter),
      async configureContainer(container) {
        const router = await container.resolve<import("../router/router").Router>("router");
        router.use(async (_request, next) => {
          if (mode === "typed") throw HttpException.unauthorized();
          if (mode === "unknown") throw new Error("private message");
          if (mode === "short") return new Response("short");
          await next();
          return next();
        });
      },
    }, async (application) => {
      const response = await application.fetch(new Request("http://test/", { headers: { "x-request-id": "harness-id" } }));
      expect(response.headers.get("x-request-id")).toBe("harness-id");
      if (mode === "short") {
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("short");
      } else {
        expect(response.status).toBe(mode === "typed" ? 401 : 500);
        expect(response.headers.get("content-type")).toBe("application/problem+json");
        expect(await response.json()).toMatchObject({ status: response.status, requestId: "harness-id" });
      }
      expect(adapter.entries.filter((entry) => entry.message === "HTTP request")).toHaveLength(1);
    });
  });

  it("keeps router-generated errors ordinary JSON outside the typed exception contract", async () => {
    await withTestApplication({
      routes: [{ method: "GET", path: "/exists", handle: () => new Response("ok") }],
      logger: new Logger(new InMemoryLoggerAdapter()),
    }, async (application) => {
      const malformed = new Request("http://test/");
      Object.defineProperty(malformed, "url", { value: "not-an-absolute-url" });
      const badRequest = await application.fetch(malformed);
      expect(badRequest.status).toBe(400);
      expect(badRequest.headers.get("content-type")).toContain("application/json");
      expect(badRequest.headers.get("x-request-id")).toBeTruthy();
      expect(await badRequest.json()).toEqual({ error: "Bad Request" });
      for (const [path, method, status] of [["/missing", "GET", 404], ["/exists", "POST", 405]] as const) {
        const response = await application.fetch(new Request(`http://test${path}`, { method }));
        expect(response.status).toBe(status);
        expect(response.headers.get("content-type")).toContain("application/json");
        expect(response.headers.get("x-request-id")).toBeTruthy();
        expect(await response.json()).toHaveProperty("error");
        if (status === 405) expect(response.headers.get("allow")).toBe("GET, HEAD");
      }
    });
  });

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
