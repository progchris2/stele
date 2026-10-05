import type { Handler } from "../router/definitions";
import type { LifecycleResource } from "../resources/lifecycle";

export interface ApplicationModule {
  readonly name: string;
  getRouteHandlers(): Promise<Record<string, Handler>>;
  getResources(): readonly LifecycleResource[];
}
