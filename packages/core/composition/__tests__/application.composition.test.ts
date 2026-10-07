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
