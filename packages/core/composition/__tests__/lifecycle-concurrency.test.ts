import { describe, expect, it, vi } from "vitest";
import { CompositeApplicationModule } from "../../modules/composite-application-module";
import { createApplicationComposition } from "../application.composition";
import type { Application } from "../types";
import type { LifecycleResource } from "../../resources/lifecycle";
import { ConfigService } from "../../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

for (const mode of ["composite", "composition"] as const) {
  describe(`${mode} lifecycle concurrency (LIFE-01)`, () => {
    async function create(resource: LifecycleResource) {
      const module = { name: "test", getResources: () => [resource], getRouteHandlers: async () => ({}) };
      const serverStart = vi.fn(async () => undefined);
      const serverStop = vi.fn(async () => undefined);
      const factory = vi.fn(() => ({ start: serverStart, stop: serverStop }));
      const application = mode === "composite"
        ? new CompositeApplicationModule([module])
        : await createApplicationComposition({
          configService: new ConfigService({}),
          logger: new Logger(new InMemoryLoggerAdapter("error")),
          additionalModules: [module], serverFactory: factory,
        }).resolve<Application>("application");
      return { application, factory, serverStart, serverStop };
    }

    it("makes concurrent starts wait for one acquisition", async () => {
      const entered = deferred();
      const release = deferred();
      const resource = {
        name: "connection",
        start: vi.fn(async () => { entered.resolve(); await release.promise; }),
        stop: vi.fn(async () => undefined),
      };
      const { application, factory } = await create(resource);
      const first = application.start();
      await entered.promise;
      let secondDone = false;
      const second = application.start().then(() => { secondDone = true; });
      try {
        await Promise.resolve();
        await Promise.resolve();
        expect(secondDone).toBe(false);
      } finally {
        release.resolve();
        await Promise.allSettled([first, second]);
        await application.stop();
      }
      expect(resource.start).toHaveBeenCalledOnce();
      expect(resource.stop).toHaveBeenCalledOnce();
      if (mode === "composition") expect(factory).toHaveBeenCalledOnce();
    });

    it("shares startup failure and performs rollback only once", async () => {
      const entered = deferred();
      const release = deferred();
      const original = new Error("acquisition failed");
      const resource = {
        name: "connection",
        start: vi.fn(async () => { entered.resolve(); await release.promise; throw original; }),
        stop: vi.fn(async () => undefined),
      };
      const { application, factory } = await create(resource);
      const first = application.start();
      await entered.promise;
      const second = application.start();
      const outcomes = Promise.allSettled([first, second]);
      release.resolve();
      expect(await outcomes).toEqual([
        { status: "rejected", reason: original },
        { status: "rejected", reason: original },
      ]);
      expect(resource.start).toHaveBeenCalledOnce();
      expect(resource.stop).toHaveBeenCalledOnce();
      expect(factory).not.toHaveBeenCalled();
      await application.stop();
      expect(resource.stop).toHaveBeenCalledOnce();
    });

    it("waits for startup before stopping and leaves no late acquisition", async () => {
      const entered = deferred();
      const release = deferred();
      const events: string[] = [];
      const resource = {
        name: "connection",
        start: vi.fn(async () => { entered.resolve(); await release.promise; events.push("started"); }),
        stop: vi.fn(async () => { events.push("stopped"); }),
      };
      const { application, serverStop } = await create(resource);
      const starting = application.start();
      await entered.promise;
      let stopped = false;
      const stopping = application.stop().then(() => { stopped = true; });
      try {
        await Promise.resolve();
        await Promise.resolve();
        expect(stopped).toBe(false);
        expect(resource.stop).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await Promise.allSettled([starting, stopping]);
        await application.stop();
      }
      expect(events).toEqual(["started", "stopped"]);
      expect(resource.stop).toHaveBeenCalledOnce();
      if (mode === "composition") expect(serverStop).toHaveBeenCalledOnce();
    });

    it("coalesces concurrent stops and starts again only after cleanup", async () => {
      const entered = deferred();
      const release = deferred();
      const resource = {
        name: "connection",
        start: vi.fn(async () => undefined),
        stop: vi.fn(async () => { entered.resolve(); await release.promise; }),
      };
      const { application } = await create(resource);
      await application.start();
      const first = application.stop();
      await entered.promise;
      const second = application.stop();
      const restarting = application.start();
      try {
        await Promise.resolve();
        expect(resource.start).toHaveBeenCalledOnce();
      } finally {
        release.resolve();
        await Promise.all([first, second, restarting]);
      }
      expect(resource.stop).toHaveBeenCalledOnce();
      expect(resource.start).toHaveBeenCalledTimes(2);
      await application.stop();
      expect(resource.stop).toHaveBeenCalledTimes(2);
    });
  });
}
