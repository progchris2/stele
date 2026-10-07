import type { ApplicationModule } from "./application-module";
import type { Handler } from "../router/definitions";
import type { LifecycleResource } from "../resources/lifecycle";
import {
  BoundedProbe,
  Readiness,
  type HealthProbe,
} from "../services/readiness";

export type HealthModuleOptions = Readonly<{
  readinessProbes?: readonly HealthProbe[];
  startupProbes?: readonly HealthProbe[];
  probeBudgetMs?: number;
  probeCacheMs?: number;
  /** Application-owned admission state; defaults to dependency-only readiness. */
  isReady?: () => boolean;
}>;

export class HealthModule implements ApplicationModule {
  readonly name = "health";
  private readonly readiness: Readiness;
  private readonly startupProbes: readonly HealthProbe[];
  private readonly probeBudgetMs: number;

  constructor(options: HealthModuleOptions = {}) {
    this.probeBudgetMs = options.probeBudgetMs ?? 750;
    this.startupProbes = options.startupProbes ?? [];
    this.readiness = new Readiness(
      options.readinessProbes ?? [],
      this.probeBudgetMs,
      options.probeCacheMs,
      options.isReady,
    );
  }

  getResources(): readonly LifecycleResource[] {
    if (this.startupProbes.length === 0) {
      return [];
    }

    return [
      {
        name: "health-startup-validation",
        start: async () => {
          const results = await Promise.all(
            this.startupProbes.map((probe) =>
              new BoundedProbe(probe, this.probeBudgetMs, 0).check(),
            ),
          );

          if (!results.every(Boolean)) {
            throw new Error("Startup health validation failed");
          }
        },
        stop: async () => {},
      },
    ];
  }

  async getRouteHandlers(): Promise<Record<string, Handler>> {
    return {
      "health.live": this.readiness.live,
      "health.ready": this.readiness.ready,
    };
  }
}
