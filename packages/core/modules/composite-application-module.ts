import type { ApplicationModule } from "./application-module";
import type { Handler } from "../router/definitions";
import type { LifecycleResource } from "../resources/lifecycle";
import { withDeadline } from "../services/deadline";

export class CompositeApplicationModule implements ApplicationModule {
  readonly name = "application";
  private started = false;
  private startOperation: Promise<void> | undefined;
  private stopOperation: Promise<void> | undefined;

  constructor(
    private readonly modules: readonly ApplicationModule[],
    private startedResources: LifecycleResource[] = [],
  ) {}

  async getRouteHandlers(): Promise<Record<string, Handler>> {
    const handlers: Record<string, Handler> = {};

    for (const module of this.modules) {
      const moduleHandlers = await module.getRouteHandlers();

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

  async start(): Promise<void> {
    if (this.stopOperation) return this.stopOperation.then(() => this.start());
    if (this.startOperation) return this.startOperation;
    if (this.started) return Promise.resolve();
    const operation = Promise.resolve().then(() => this.startInternal()).finally(() => {
      this.startOperation = undefined;
    });
    this.startOperation = operation;
    return operation;
  }

  private async startInternal(): Promise<void> {
    try {
      for (const resource of this.getResources()) {
        // start() can acquire resources before rejecting; it must also be stopped.
        this.startedResources.push(resource);
        await resource.start();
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
    const errors: unknown[] = [];
    const deadline = Date.now() + 12_000;

    for (const resource of [...this.startedResources].reverse()) {
      try {
        await withDeadline(() => resource.stop(), Math.max(1, Math.min(3_000, deadline - Date.now())));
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
