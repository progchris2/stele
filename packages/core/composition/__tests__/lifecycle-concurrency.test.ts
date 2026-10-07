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

    it("shares failed startup while stop waits for rollback without duplicate cleanup", async () => {
      const entered = deferred();
      const release = deferred();
      const cleanupEntered = deferred();
      const cleanupRelease = deferred();
      const original = new Error("acquisition failed");
      const resource = {
        name: "connection",
        start: vi.fn(async () => { entered.resolve(); await release.promise; throw original; }),
        stop: vi.fn(async () => { cleanupEntered.resolve(); await cleanupRelease.promise; }),
      };
      const { application, factory, serverStop } = await create(resource);
      const first = application.start();
      const second = application.start();
      let startsDone = false;
      const starts = Promise.allSettled([first, second]).then((outcomes) => {
        startsDone = true;
        return outcomes;
      });
      let stopDone = false;
      const stopping = application.stop().then(() => { stopDone = true; });
      const settled = Promise.allSettled([starts, stopping]);
      try {
        await entered.promise;
        expect(resource.stop).not.toHaveBeenCalled();
        expect(stopDone).toBe(false);
        release.resolve();
        await cleanupEntered.promise;
        await Promise.resolve();
        expect(startsDone).toBe(false);
        expect(stopDone).toBe(false);
        expect(resource.stop).toHaveBeenCalledOnce();
        cleanupRelease.resolve();
        const outcomes = await starts;
        expect(outcomes).toEqual([
          { status: "rejected", reason: original },
          { status: "rejected", reason: original },
        ]);
        for (const outcome of outcomes) {
          if (outcome.status === "rejected") expect(outcome.reason).toBe(original);
        }
        await stopping;
        expect(stopDone).toBe(true);
        expect(resource.start).toHaveBeenCalledOnce();
        expect(resource.stop).toHaveBeenCalledOnce();
        expect(factory).not.toHaveBeenCalled();
        expect(serverStop).not.toHaveBeenCalled();
        await application.stop();
        expect(resource.stop).toHaveBeenCalledOnce();
      } finally {
        release.resolve();
        cleanupRelease.resolve();
        await settled;
        await application.stop();
      }
    });

    it("allows an explicit startup retry after failed startup cleanup completes", async () => {
      const cleanupEntered = deferred();
      const cleanupRelease = deferred();
      const original = new Error("acquisition failed");
      const events: string[] = [];
      const resource = {
        name: "connection",
        start: vi.fn(async () => {
          events.push("start");
          if (events.length === 1) throw original;
        }),
        stop: vi.fn(async () => {
          events.push("cleanup entered");
          cleanupEntered.resolve();
          await cleanupRelease.promise;
          events.push("cleanup finished");
        }),
      };
      const { application, factory, serverStart, serverStop } = await create(resource);
      let startupDone = false;
      const starting = Promise.allSettled([application.start()]).then((outcomes) => {
        startupDone = true;
        return outcomes;
      });
      try {
        await cleanupEntered.promise;
        await Promise.resolve();
        expect(startupDone).toBe(false);
        expect(resource.start).toHaveBeenCalledOnce();
        expect(factory).not.toHaveBeenCalled();
        cleanupRelease.resolve();
        const [outcome] = await starting;
        expect(outcome?.status).toBe("rejected");
        if (outcome?.status === "rejected") expect(outcome.reason).toBe(original);
        expect(events).toEqual(["start", "cleanup entered", "cleanup finished"]);
        await application.start();
        expect(events).toEqual(["start", "cleanup entered", "cleanup finished", "start"]);
        expect(resource.start).toHaveBeenCalledTimes(2);
        expect(resource.stop).toHaveBeenCalledOnce();
        if (mode === "composition") {
          expect(factory).toHaveBeenCalledOnce();
          expect(serverStart).toHaveBeenCalledOnce();
        }
        await application.stop();
        expect(resource.stop).toHaveBeenCalledTimes(2);
        if (mode === "composition") expect(serverStop).toHaveBeenCalledOnce();
      } finally {
        cleanupRelease.resolve();
        await starting;
        await application.stop();
      }
    });

    it("rejects restart during failed stop but allows an explicit retry after closure", async () => {
      const cleanupEntered = deferred();
      const cleanupRelease = deferred();
      const original = new Error("cleanup failed after closure");
      const events: string[] = [];
      let cleanupAttempts = 0;
      const resource = {
        name: "connection",
        start: vi.fn(async () => { events.push("start"); }),
        stop: vi.fn(async () => {
          cleanupAttempts += 1;
          events.push("cleanup entered");
          cleanupEntered.resolve();
          await cleanupRelease.promise;
          events.push("closed");
          if (cleanupAttempts === 1) throw original;
        }),
      };
      const { application, factory, serverStart, serverStop } = await create(resource);
      let pending: Promise<unknown> = Promise.resolve();
      try {
        await application.start();
        const stopping = application.stop();
        const concurrentStop = application.stop();
        const restarting = application.start();
        let operationsDone = false;
        const outcomes = Promise.allSettled([stopping, concurrentStop, restarting]).then((results) => {
          operationsDone = true;
          return results;
        });
        pending = outcomes;
        await cleanupEntered.promise;
        await Promise.resolve();
        expect(operationsDone).toBe(false);
        expect(resource.start).toHaveBeenCalledOnce();
        expect(resource.stop).toHaveBeenCalledOnce();
        cleanupRelease.resolve();
        const results = await outcomes;
        expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "rejected"]);
        const failure = results[0];
        if (failure?.status === "rejected") {
          expect(failure.reason).toBeInstanceOf(AggregateError);
          const resourceFailure = mode === "composition" ? failure.reason.errors[0] : failure.reason;
          expect(resourceFailure).toBeInstanceOf(AggregateError);
          expect(resourceFailure.errors).toEqual([original]);
          expect(resourceFailure.errors[0]).toBe(original);
          for (const result of results) {
            if (result.status === "rejected") expect(result.reason).toBe(failure.reason);
          }
        }
        expect(events).toEqual(["start", "cleanup entered", "closed"]);
        expect(resource.start).toHaveBeenCalledOnce();
        await application.start();
        expect(events).toEqual(["start", "cleanup entered", "closed", "start"]);
        expect(resource.start).toHaveBeenCalledTimes(2);
        expect(resource.stop).toHaveBeenCalledOnce();
        if (mode === "composition") {
          expect(factory).toHaveBeenCalledTimes(2);
          expect(serverStart).toHaveBeenCalledTimes(2);
          expect(serverStop).toHaveBeenCalledOnce();
        }
        await application.stop();
        expect(resource.stop).toHaveBeenCalledTimes(2);
        if (mode === "composition") expect(serverStop).toHaveBeenCalledTimes(2);
      } finally {
        cleanupRelease.resolve();
        await pending;
        await application.stop();
      }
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
