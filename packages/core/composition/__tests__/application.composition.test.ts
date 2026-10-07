import { describe, expect, it, vi } from "vitest";
import type { Application, ApplicationCompositionOptions } from "../types";
import { ConfigService } from "../../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";
import { createApplicationComposition } from "../application.composition";
import { KernelOptions } from "../../kernel";
import { CompositeApplicationModule } from "../../modules/composite-application-module";



function testOptions() {
  return {
    configService: new ConfigService({}),
    logger: new Logger(new InMemoryLoggerAdapter("error")),
  };
}


async function createRouteHandlers(
  options: ApplicationCompositionOptions = {},
) {
  const container = createApplicationComposition({
    ...options,
    configService: options.configService ?? new ConfigService(),
  });
  const modules =
    await container.resolve<CompositeApplicationModule>("applicationModules");
  return modules.getRouteHandlers();
}


describe("Application composition", () => {
  it("has no application-specific route handlers by default", async () => {
    expect(await createRouteHandlers(testOptions())).toEqual({});
  });

  it("builds route handlers from explicitly supplied modules", async () => {
    const handler = vi.fn(async () => Response.json({ hello: "world" }));
    const handlers = await createRouteHandlers({
      ...testOptions(),
      additionalModules: [{
        name: "hello",
        getRouteHandlers: async () => ({ "hello.get": handler }),
        getResources: () => [],
      }],
    });
    expect(handlers).toEqual({ "hello.get": handler });
  });

  it("rolls back started resources when the server fails to start", async () => {
    const resourceStart = vi.fn(async () => undefined);
    const resourceStop = vi.fn(async () => undefined);
    const serverStop = vi.fn(async () => undefined);
    const container = createApplicationComposition({
      ...testOptions(),
      additionalModules: [
        {
          name: "test-module",
          async getRouteHandlers() {
            return {};
          },
          getResources() {
            return [
              {
                name: "test-resource",
                start: resourceStart,
                stop: resourceStop,
              },
            ];
          },
        },
      ],
      serverFactory: () => ({
        async start() {
          throw new Error("port unavailable");
        },
        stop: serverStop,
      }),
    });
    const application = await container.resolve<Application>("application");

    await expect(application.start()).rejects.toThrow("port unavailable");

    expect(resourceStart).toHaveBeenCalledOnce();
    expect(resourceStop).toHaveBeenCalledOnce();
    expect(serverStop).toHaveBeenCalledOnce();
  });

  it("stops the same injected resource when handler construction fails", async () => {
    const original = new Error("handler constructor failed");
    const resource = {
      name: "owned-resource",
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
    };
    const serverFactory = vi.fn(() => ({
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
    }));
    const container = createApplicationComposition({
      ...testOptions(),
      additionalModules: [
        {
          name: "failing-handlers",
          getRouteHandlers: async () => {
            throw original;
          },
          getResources: () => [resource],
        },
      ],
      serverFactory,
    });
    const application = await container.resolve<Application>("application");
    await expect(application.start()).rejects.toBe(original);
    expect(resource.start).toHaveBeenCalledOnce();
    expect(resource.stop).toHaveBeenCalledOnce();
    expect(serverFactory).not.toHaveBeenCalled();
    await application.stop();
    expect(resource.stop).toHaveBeenCalledOnce();
  });

  it("closes DI services after server and module resources even when shutdown fails", async () => {
    const events: string[] = [];
    const serverError = new Error("server cleanup failed");
    const moduleError = new Error("module cleanup failed");
    const serviceError = new Error("service cleanup failed");
    const service = {};
    const dispose = vi.fn(async () => { events.push("service"); throw serviceError; });
    const container = createApplicationComposition({
      ...testOptions(),
      additionalModules: [{
        name: "owned",
        getRouteHandlers: async () => { await container.resolve("service"); return {}; },
        getResources: () => [{
          name: "module-resource", start: async () => undefined,
          stop: async () => { events.push("module"); throw moduleError; },
        }],
      }],
      serverFactory: () => ({
        start: async () => undefined,
        stop: async () => { events.push("server"); throw serverError; },
        hasPendingWork: () => false,
      }),
    });
    container.register("service", () => service, { dispose });
    const application = await container.resolve<Application>("application");
    await application.start();
    const error = await application.stop().catch((error: unknown) => error);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors[0]).toBe(serverError);
    expect((error as AggregateError).errors[1].errors).toContain(moduleError);
    expect((error as AggregateError).errors[2].errors).toContain(serviceError);
    expect(events).toEqual(["server", "module", "service"]);
    expect(dispose).toHaveBeenCalledExactlyOnceWith(service);
    await application.stop();
    expect(events).toEqual(["server", "module", "service"]);
  });

  it("disposes acquired DI services when handler construction fails", async () => {
    const original = new Error("handler construction failed");
    const service = {};
    const dispose = vi.fn();
    const container = createApplicationComposition({
      ...testOptions(),
      additionalModules: [{
        name: "failing",
        getResources: () => [],
        getRouteHandlers: async () => { await container.resolve("service"); throw original; },
      }],
    });
    container.register("service", () => service, { dispose });
    const application = await container.resolve<Application>("application");
    await expect(application.start()).rejects.toBe(original);
    expect(dispose).toHaveBeenCalledExactlyOnceWith(service);
    await application.stop();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it.each([true, undefined])("retains dependencies after failed stop with pending work %s", async (pendingWork) => {
    const events: string[] = [];
    let busy = true;
    const stop = vi.fn(async () => {
      events.push("server");
      if (busy) throw new Error("drain timeout");
    });
    const dispose = vi.fn(async () => { events.push("DI"); });
    const resourceStop = vi.fn(async () => { events.push("module"); });
    const serverFactory = vi.fn(() => ({
      start: async () => undefined,
      stop,
      ...(pendingWork === undefined ? {} : { hasPendingWork: () => busy }),
    }));
    const container = createApplicationComposition({
      ...testOptions(), serverFactory,
      additionalModules: [{
        name: "retained",
        getRouteHandlers: async () => { await container.resolve("service"); return {}; },
        getResources: () => [{ name: "resource", start: async () => undefined, stop: resourceStop }],
      }],
    });
    const serviceFactory = vi.fn(() => ({}));
    container.register("service", serviceFactory, { dispose });
    const application = await container.resolve<Application>("application");
    await application.start();
    const retainedService = await container.resolve("service");
    await expect(application.stop()).rejects.toThrow("Failed to stop");
    await expect(application.start()).rejects.toThrow("previous server stop");
    expect(events).toEqual(["server"]);
    expect(serverFactory).toHaveBeenCalledOnce();
    const earlyRetry = application.stop();
    expect(application.stop()).toBe(earlyRetry);
    const restarting = application.start();
    const outcomes = await Promise.allSettled([earlyRetry, restarting]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);
    if (outcomes[0]?.status === "rejected" && outcomes[1]?.status === "rejected") {
      expect(outcomes[1].reason).toBe(outcomes[0].reason);
    }
    expect(resourceStop).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    expect(await container.resolve("service")).toBe(retainedService);
    expect(serviceFactory).toHaveBeenCalledOnce();
    expect(serverFactory).toHaveBeenCalledOnce();
    busy = false;
    await expect(application.start()).rejects.toThrow("previous server stop");
    await application.stop();
    await application.stop();
    expect(events).toEqual(["server", "server", "server", "module", "DI"]);
    expect(stop).toHaveBeenCalledTimes(3);
    expect(resourceStop).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    await application.start();
    expect(serverFactory).toHaveBeenCalledTimes(2);
    expect(await container.resolve("service")).not.toBe(retainedService);
    expect(serviceFactory).toHaveBeenCalledTimes(2);
    await application.stop();
    await application.stop();
    expect(resourceStop).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(4);
  });

  it.each([true, undefined, false])("handles startup rollback with pending work %s", async (pendingWork) => {
    const original = new Error("startup failed");
    const rollbackError = new Error("rollback timeout");
    const events: string[] = [];
    let busy = true;
    const dispose = vi.fn(async () => { events.push("DI"); });
    const resourceStop = vi.fn(async () => { events.push("module"); });
    const serverFactory = vi.fn(() => ({
      start: async () => { throw original; },
      stop: async () => { events.push("server"); if (busy) throw rollbackError; },
      ...(pendingWork === undefined ? {} : { hasPendingWork: () => pendingWork && busy }),
    }));
    const container = createApplicationComposition({
      ...testOptions(), serverFactory,
      additionalModules: [{
        name: "rollback",
        getRouteHandlers: async () => { await container.resolve("service"); return {}; },
        getResources: () => [{ name: "resource", start: async () => undefined, stop: resourceStop }],
      }],
    });
    container.register("service", () => ({}), { dispose });
    const application = await container.resolve<Application>("application");
    const failure = await application.start().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).cause).toBe(original);
    expect((failure as AggregateError).errors).toEqual([rollbackError]);
    if (pendingWork !== false) {
      expect(events).toEqual(["server"]);
      await expect(application.start()).rejects.toThrow("previous server stop");
      expect(serverFactory).toHaveBeenCalledOnce();
      busy = false;
      await application.stop();
      expect(events).toEqual(["server", "server", "module", "DI"]);
    } else {
      expect(events).toEqual(["server", "module", "DI"]);
    }
    await application.stop();
    expect(resourceStop).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("starts and stops the composed server idempotently", async () => {
    const start = vi.fn(async () => undefined);
    const stop = vi.fn(async () => undefined);
    const serverFactory = vi.fn((_options: KernelOptions) => ({ start, stop }));
    const container = createApplicationComposition({
      ...testOptions(),
      serverFactory,
    });
    const application = await container.resolve<Application>("application");

    await application.start();
    await application.start();
    await application.stop();
    await application.stop();

    expect(serverFactory).toHaveBeenCalledOnce();
    expect(serverFactory.mock.calls[0]?.[0].routeHandlers).toEqual({});
    expect(serverFactory.mock.calls[0]?.[0].routesFilePaths).toEqual([
      "src/conf/routes/routes.yml",
    ]);
    expect(start).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });
});
