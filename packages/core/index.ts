// Stele 1.0 — application components are classes, configuration is data.
export {
  Application,
  QuotaStore,
  InMemoryLoggerAdapter,
} from "./application/application";
export type { ApplicationOptions } from "./application/application";
export {
  operation,
  OperationError,
  OperationHandler,
  OperationPolicy,
  streamOperation,
  StreamHandler,
  UpgradeHandshake,
} from "./application/transport-contract";
export type {
  Access,
  OperationBinding,
  OperationContext,
  OperationErrorCode,
  OperationMeta,
  OperationStream,
  Peer,
  Principal,
  SessionGrant,
  SessionMetrics,
  StreamAccess,
  StreamBinding,
  TransportDefinition,
  TransportHost,
  TransportInstance,
  UpgradeAdapter,
  UpgradeOptions,
} from "./application/transport-contract";
export {
  Controller,
  Guard,
  HttpContext,
  Middleware,
  Module,
  Next,
  Probe,
  RouteGroup,
  Service,
  Validator,
} from "./application/components";
export type { Component, Inject } from "./application/components";
export type {
  RouteCatalog,
  RouteInfo,
  ApiInfo,
  OperationInfo,
  OpenApiDocument,
  SecuritySchemeObject,
} from "./application/catalog";
export {
  STELE_EXTENSION_API_VERSION,
  assertCoreCompatibility,
  isCompatibleCoreVersion,
} from "./application/extension";
export type { ExtensionManifest } from "./application/extension";
export { Token, bind, factory, value } from "./application/providers";
export type { Provider } from "./application/providers";
export { ServiceOverride } from "./application/injection";
export { Router } from "./application/router";
export type { RouteOptions } from "./application/router";
export type { RouteParams } from "./router/definitions";
export { HttpException } from "./http/http.exception";
export type { HttpErrorOptions, ProblemDetails } from "./http/http.exception";
export type { ErrorFormatter, ErrorHook } from "./http/http-error.interceptor";
export type { HttpSecurityPolicyOptions } from "./http/security-policy";
export type { HttpTransportOptions } from "./transport";
export type { RateLimitRule } from "./http/rate-limit";
export type {
  StandardSchemaV1,
  ValidationSchemas,
  ValidatedInputs,
} from "./http/validation";
export { ConfigService } from "./services/config.service";
export { Logger, PinoLoggerAdapter } from "./services/logger";
export { Metrics } from "./services/metrics-registry";
export type { LogContext, LogEntry, LogLevel } from "./services/logger";
