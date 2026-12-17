// Kept for legacy regression tests and historical qualification scripts.
// The released Application uses HttpTransport directly and has no YAML loader.
import { HttpTransport } from "./transport";
import { createApplicationContainer } from "./DI/application-container";
import type {
  HttpSecurityPolicy,
  HttpSecurityPolicyOptions,
} from "./http/security-policy";
import type { Handler } from "./router/definitions";
import type { ConfigService } from "./services/config.service";
import type { Logger } from "./services/logger";
import { Metrics } from "./services/metrics-registry";
import type { RateLimitOptions } from "./http/rate-limit";

export { trackResponseWork } from "./http/response-work";

export type KernelApp = {
  fetch: (req: Request) => Promise<Response>;
};

/** @deprecated Use KernelApp. */
export type ServerApp = KernelApp;

export type KernelOptions = {
  port?: number;
  routesFilePaths?: string[];
  routeHandlers?: Record<string, Handler>;
  configService?: ConfigService;
  logger?: Logger;
  httpSecurityPolicy?: HttpSecurityPolicy;
  /** Render router 404/405 using the application Problem Details boundary. */
  problemDetails?: boolean;
  metrics?: Metrics;
  rateLimit?: RateLimitOptions;
  httpSecurityPolicyOptions?: HttpSecurityPolicyOptions;
  /** Graceful HTTP drain budget; does not cancel non-cooperative handlers. */
  shutdownTimeoutMs?: number;
};

export async function createKernelApp(
  routesFilePaths?: string[],
  routeHandlers: Record<string, Handler> = {},
) {
  const container = createApplicationContainer(routesFilePaths, routeHandlers);
  return container.resolve<KernelApp>("app");
}

/** @deprecated Use KernelOptions. */
export type ServerOptions = KernelOptions;

// Compatibility aliases share the implementation; no second lifecycle is introduced.
export { Kernel as Server, createKernelApp as createServerApp };

export class Kernel extends HttpTransport {
  constructor(options: KernelOptions = {}) {
    const { routesFilePaths, routeHandlers, ...config } = options;
    super(options, () =>
      createApplicationContainer(routesFilePaths, routeHandlers, config),
    );
  }
}
