import { Metrics } from "./metrics-registry";
import { legacyLabels } from "./legacy-route-label";
export { Metrics };
export { routeLabel } from "./legacy-route-label";

/** @deprecated Use kernel.metrics or inject a Metrics instance. */
export const metrics = Object.assign(new Metrics(), {
  hashing: 0,
  hashRejected: 0,
});
for (const label of legacyLabels) metrics.registerRoute(label);
