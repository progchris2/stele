import type { ApplicationModule } from "./application-module";
import type { Handler } from "../router/definitions";
import type { LifecycleResource } from "../resources/lifecycle";
import { withDeadline } from "../services/deadline";

export class CompositeApplicationModule implements ApplicationModule {
  readonly name = "application";
  private readonly pendingCleanup = new Set<Promise<void>>();
  private readonly lateCleanupErrors: unknown[] = [];
  private started = false;
  private startOperation: Promise<void> | undefined;
  private readonly startChecks = new Set<() => void>();
  private stopOperation: Promise<void> | undefined;

  constructor(
    private readonly modules: readonly ApplicationModule[],
    private startedResources: LifecycleResource[] = [],
  ) {}

  async getRouteHandlers(check: () => void = () => undefined): Promise<Record<string, Handler>> {
    const handlers: Record<string, Handler> = {};

    for (const module of this.modules) {
      check();
      const moduleHandlers = await module.getRouteHandlers();
      check();

      for (const [key, handler] of Object.entries(moduleHandlers)) {
        if (handlers[key]) {
          throw new Error(
            `Duplicate route handler key "${key}" from module "${module.name}"`,
          );
        }

        handlers[key] = handler;
      }
    }

    return handlers;
  }

  getResources(): readonly LifecycleResource[] {
    return this.modules.flatMap((module) => [...module.getResources()]);
  }

  hasPendingCleanup(): boolean {
    return this.pendingCleanup.size > 0;
  }

  async start(check: () => void = () => undefined): Promise<void> {
    if (this.stopOperation) return this.stopOperation.then(() => this.start(check));
    if (this.startOperation) {
      // Joining callers constrain the shared acquisition, not just their own wait.
      this.startChecks.add(check);
      return this.startOperation;
    }
    if (this.started) return Promise.resolve();
    if (this.hasPendingCleanup()) {
      throw new Error("Cannot start while previous resource cleanup is still active");
    }
    this.startChecks.add(check);
    const operation = Promise.resolve().then(() => this.startInternal(() => {
      for (const startupCheck of this.startChecks) startupCheck();
    })).finally(() => {
      this.startChecks.clear();
      this.startOperation = undefined;
    });
    this.startOperation = operation;
    return operation;
  }

  private async startInternal(check: () => void): Promise<void> {
    try {
      for (const resource of this.getResources()) {
        check();
        // start() can acquire resources before rejecting; it must also be stopped.
        this.startedResources.push(resource);
        await resource.start();
        check();
      }
      this.started = true;
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      try {
        await this.stopInternal();
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      if (rollbackErrors.length > 0) {
        throw new AggregateError(
          [error, ...rollbackErrors],
          "Failed to start and roll back application resources",
          { cause: error },
        );
      }
      throw error;
    }
  }

  stop(): Promise<void> {
    if (this.stopOperation) return this.stopOperation;
    const starting = this.startOperation;
    const operation = Promise.resolve().then(async () => {
      // The start caller receives startup/rollback errors; stop still completes cleanup.
      await starting?.catch(() => undefined);
      await this.stopInternal();
    }).finally(() => {
      this.stopOperation = undefined;
    });
    this.stopOperation = operation;
    return operation;
  }

  private async stopInternal(): Promise<void> {
    this.started = false;
    if (this.hasPendingCleanup()) {
      throw new Error("Cannot complete shutdown while previous resource cleanup is still active");
    }
    const errors: unknown[] = this.lateCleanupErrors.splice(0);
    const deadline = Date.now() + 12_000;

    for (const resource of [...this.startedResources].reverse()) {
      try {
        const cleanup = Promise.resolve().then(() => resource.stop());
        this.pendingCleanup.add(cleanup);
        let timedOut = false;
        const settled = () => { this.pendingCleanup.delete(cleanup); };
        void cleanup.then(settled, (error: unknown) => {
          settled();
          if (timedOut) this.lateCleanupErrors.push(error);
        });
        try {
          await withDeadline(() => cleanup, Math.max(1, Math.min(3_000, deadline - Date.now())));
        } catch (error) {
          timedOut = this.pendingCleanup.has(cleanup);
          throw error;
        }
      } catch (error) {
        errors.push(error);
      }
    }

    this.startedResources = [];

    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        "Failed to stop one or more application resources",
      );
    }
  }
}
