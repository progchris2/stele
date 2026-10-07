import { describe, expect, it, vi } from "vitest";
import { ContainerTimeoutError } from "../../DI/container";
import { ConfigService } from "../../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";
import { createApplicationComposition } from "../application.composition";
import type { Application } from "../types";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("composition DI budgets", () => {
  for (const rollback of [false, true]) {
    for (const fails of [false, true]) {
      it(`${rollback ? "rollback" : "stop"} retains cleanup and reports late ${fails ? "failure" : "success"} exactly once`, async () => {
        const entered = gate();
        const release = gate();
        const cleanupError = new Error("late cleanup failure");
        const startupError = new Error("startup failed");
        const service = {};
        const fresh = vi.fn(() => ({}));
        const dispose = vi.fn(async (owned: unknown) => {
          expect(owned).toBe(service);
          entered.resolve();
          await release.promise;
          expect(owned).toBe(service);
          if (fails) throw cleanupError;
        });
        const moduleStop = vi.fn(async () => {
          // Module cleanup retains access to DI before container disposal begins.
          expect(await container.resolve("owned")).toBe(service);
        });
        const serverStop = vi.fn(async () => undefined);
        const serverFactory = vi.fn(() => ({
          start: async () => { if (rollback) throw startupError; },
          stop: serverStop,
        }));
        const container = createApplicationComposition({
          containerOptions: { disposeTimeoutMs: 10 },
          configService: new ConfigService({}),
          logger: new Logger(new InMemoryLoggerAdapter("error")),
          additionalModules: [{ name: "test", getResources: () => [{ name: "resource", start: async () => undefined, stop: moduleStop }], getRouteHandlers: async () => ({}) }],
          serverFactory,
        });
        container.register("owned", () => service, { dispose });
        container.register("fresh", fresh);
        await container.resolve("owned");
        const application = await container.resolve<Application>("application");
        if (!rollback) await application.start();
        const outcome = (rollback ? application.start() : application.stop()).catch((error: AggregateError) => error);
        try {
          await entered.promise;
          const timeout = await outcome;
          expect(timeout).toBeInstanceOf(AggregateError);
          if (timeout instanceof AggregateError) {
            expect(timeout.errors[0]).toBeInstanceOf(ContainerTimeoutError);
            if (rollback) expect(timeout.cause).toBe(startupError);
          }
          await expect(application.start()).rejects.toThrow("service cleanup");
          await expect(container.resolve("fresh")).rejects.toThrow("disposing");
          await expect(application.stop()).rejects.toThrow("Failed to stop");
          expect(dispose).toHaveBeenCalledOnce();
          release.resolve();
          await container.pendingDisposal?.catch(() => undefined);
          await expect(application.start()).rejects.toThrow("service cleanup");
          await expect(container.resolve("fresh")).rejects.toThrow("disposing");
          expect(fresh).not.toHaveBeenCalled();
          if (fails) {
            const failure = await application.stop().catch((error: AggregateError) => error);
            expect(failure).toBeInstanceOf(AggregateError);
            if (failure instanceof AggregateError) expect(failure.errors[0].errors).toEqual([cleanupError]);
          } else await application.stop();
          expect(container.pendingDisposal).toBeUndefined();
          await container.resolve("fresh");
          expect(fresh).toHaveBeenCalledOnce();
          expect(dispose).toHaveBeenCalledOnce();
          expect(moduleStop).toHaveBeenCalledOnce();
          expect(serverStop).toHaveBeenCalledOnce();
        } finally {
          release.resolve();
          await outcome;
          await application.stop().catch(() => undefined);
        }
      });
    }
  }
});
