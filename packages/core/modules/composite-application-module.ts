import type { ApplicationModule } from "@stele/modules/application-module";
import type { Handler } from "@stele/router/definitions";
import type { LifecycleResource } from "@stele/resources/lifecycle";
import { withDeadline } from "@stele/services/deadline";

export class CompositeApplicationModule implements ApplicationModule {
  readonly name = "application";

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
    if (this.startedResources.length > 0) {
      return;
    }

    try {
      for (const resource of this.getResources()) {
        // start() can acquire resources before rejecting; it must also be stopped.
        this.startedResources.push(resource);
        await resource.start();
      }
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      try {
        await this.stop();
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

  async stop(): Promise<void> {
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
