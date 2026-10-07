import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createApplicationComposition } from "../composition/application.composition";
import type { Application } from "../composition/types";
import { Kernel, type KernelOptions } from "../kernel";
import { ConfigService } from "../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../services/logger";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Application drain test deadline")), 2_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to allocate port"));
        return;
      }
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

it("retains module and DI resources until the actual Kernel handler finishes after timeout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "stele-application-drain-"));
  const entered = gate();
  const release = gate();
  const finished = gate();
  const events: string[] = [];
  const service = { closed: false };
  const dispose = vi.fn(async () => { service.closed = true; events.push("DI"); });
  const moduleStop = vi.fn(async () => { events.push("module"); });
  const serverFactory = vi.fn((options: KernelOptions) => new Kernel({
    ...options, shutdownTimeoutMs: 50,
  }));
  let application: Application | undefined;
  let request: Promise<unknown> | undefined;
  try {
    const port = await availablePort();
    const routes = join(dir, "routes.yml");
    await writeFile(routes, "routes:\n  - method: GET\n    path: /slow\n    handlerKey: slow\n");
    const container = createApplicationComposition({
      configService: new ConfigService({
        HOST: "127.0.0.1", PORT: String(port), METRICS_PORT: "0", ROUTES_FILE: routes,
      }),
      logger: new Logger(new InMemoryLoggerAdapter("error")),
      serverFactory,
      additionalModules: [{
        name: "slow",
        getResources: () => [{ name: "owned", start: async () => undefined, stop: moduleStop }],
        getRouteHandlers: async () => {
          await container.resolve("service");
          return { slow: async () => {
            entered.release();
            try {
              await release.promise;
              expect(service.closed).toBe(false);
              return new Response(null, { status: 204 });
            } finally {
              finished.release();
            }
          } };
        },
      }],
    });
    container.register("service", () => service, { dispose });
    application = await container.resolve<Application>("application");
    await bounded(application.start());
    request = fetch(`http://127.0.0.1:${port}/slow`).then(
      (response) => response.text(),
      () => undefined,
    );
    await bounded(entered.promise);
    await expect(bounded(application.stop())).rejects.toThrow("Failed to stop");
    expect(moduleStop).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    await expect(application.start()).rejects.toThrow("previous server stop");
    expect(serverFactory).toHaveBeenCalledOnce();
    await expect(bounded(application.stop())).rejects.toThrow("Failed to stop");
    expect(moduleStop).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    expect(service.closed).toBe(false);
    await expect(application.start()).rejects.toThrow("previous server stop");
    expect(serverFactory).toHaveBeenCalledOnce();
    release.release();
    await bounded(finished.promise);
    await bounded(request);
    await bounded(application.stop());
    await application.stop();
    expect(moduleStop).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledExactlyOnceWith(service);
    expect(events).toEqual(["module", "DI"]);
    expect(serverFactory).toHaveBeenCalledOnce();
    await bounded(application.start());
    expect(serverFactory).toHaveBeenCalledTimes(2);
    await bounded(application.stop());
    await application.stop();
    expect(moduleStop).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["module", "DI", "module", "DI"]);
  } finally {
    release.release();
    await bounded(request ?? Promise.resolve());
    try {
      await bounded(application?.stop() ?? Promise.resolve());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}, 10_000);
