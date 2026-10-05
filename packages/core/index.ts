// Stele — public API
// Server
export { Server, createServerApp } from "@stele/server";
export type { ServerApp, ServerOptions } from "@stele/server";

// Router
export type {
  Handler,
  Middleware,
  Route,
  RouteContext,
  RouteConfig,
  RoutesDocument,
  ApiResponse,
  HandlerRegistry,
} from "@stele/router/definitions";
export { IRouter } from "@stele/router/definitions";
export { Router } from "@stele/router/router";

// Modules
export type { ApplicationModule } from "@stele/modules/application-module";
export { CompositeApplicationModule } from "@stele/modules/composite-application-module";

// Resources / Lifecycle
export type {
  LifecycleResource,
  DatabaseConnection,
  RedisClient,
  QueueConsumer,
  ScheduledTask,
} from "@stele/resources/lifecycle";

// DI
export { Container } from "@stele/DI/container";
export type { Provider, ProviderOptions } from "@stele/DI/container";
export {
  createApplicationContainer,
} from "@stele/DI/application-container";
export type {
  ApplicationServices,
  ApplicationContainerOptions,
} from "@stele/DI/application-container";

// Services
export { ConfigService } from "@stele/services/config.service";
export type { ConfigSource } from "@stele/services/config.service";

export { Logger } from "@stele/services/logger/logger";
export { createLogger } from "@stele/services/logger/logger.factory";
export { InMemoryLoggerAdapter } from "@stele/services/logger/in-memory-logger.adapter";
export { PinoLoggerAdapter } from "@stele/services/logger/logger.adapter";
export type {
  LogContext,
  LogEntry,
  LogLevel,
  LoggerContract,
} from "@stele/services/logger/logger.contract";

export { metrics, routeLabel } from "@stele/services/metrics";
export { withDeadline } from "@stele/services/deadline";

// HTTP
export { HttpErrorInterceptor } from "@stele/http/http-error.interceptor";
export type { RequestContext } from "@stele/http/http-error.interceptor";
