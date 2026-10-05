import type { Handler } from "@stele/router/definitions";
import type { LifecycleResource } from "@stele/resources/lifecycle";

export interface ApplicationModule {
  readonly name: string;
  getRouteHandlers(): Promise<Record<string, Handler>>;
  getResources(): readonly LifecycleResource[];
}
