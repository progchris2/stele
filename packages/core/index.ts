// Stele — public API
// HTTP kernel and compatibility aliases
export { Kernel, createKernelApp, Server, createServerApp, trackResponseWork } from "./kernel";
export type { KernelApp, KernelOptions, ServerApp, ServerOptions } from "./kernel";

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
} from "./router/definitions";
export { IRouter } from "./router/definitions";
export { Router } from "./router/router";

// Modules
export type { ApplicationModule } from "./modules/application-module";
export { CompositeApplicationModule } from "./modules/composite-application-module";
export { HealthModule } from "./modules/health-module";
export type { HealthModuleOptions } from "./modules/health-module";

// Resources / Lifecycle
export type {
  LifecycleResource,
  DatabaseConnection,
  RedisClient,
  QueueConsumer,
  ScheduledTask,
} from "./resources/lifecycle";

// DI
export { Container, ContainerTimeoutError } from "./DI/container";
export type { ContainerOptions, Provider, ProviderOptions } from "./DI/container";
export {
  createApplicationContainer,
} from "./DI/application-container";
export type {
  ApplicationServices,
  ApplicationContainerOptions,
} from "./DI/application-container";

// Services
export { ConfigService } from "./services/config.service";
export type { ConfigSource } from "./services/config.service";

export { Logger } from "./services/logger/logger";
export { createLogger } from "./services/logger/logger.factory";
export { InMemoryLoggerAdapter } from "./services/logger/in-memory-logger.adapter";
export { PinoLoggerAdapter } from "./services/logger/logger.adapter";
export type {
  LogContext,
  LogEntry,
  LogLevel,
  LoggerContract,
} from "./services/logger/logger.contract";

export { metrics, routeLabel } from "./services/metrics";
export { withDeadline } from "./services/deadline";
export type { HealthProbe } from "./services/readiness";

// HTTP
export { HttpException } from "./http/http.exception";
export type {
  HttpErrorHeaders,
  HttpErrorOptions,
  ProblemDetails,
} from "./http/http.exception";
export { HttpErrorInterceptor } from "./http/http-error.interceptor";
export type { RequestContext } from "./http/http-error.interceptor";

// Testing
export {
  createTestApplication,
  withTestApplication,
} from "./testing/test-application";
export type {
  TestApplication,
  TestApplicationOptions,
} from "./testing/test-application";
