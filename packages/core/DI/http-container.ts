import {
  HttpErrorInterceptor,
  type ErrorFormatter,
  type ErrorHook,
} from "../http/http-error.interceptor";
import { withoutResponseBody } from "../http/response-work";
import {
  HttpSecurityPolicy,
  type HttpSecurityPolicyOptions,
} from "../http/security-policy";
import { ConfigService } from "../services/config.service";
import { createLogger, type Logger } from "../services/logger";
import { Container } from "./container";
import { Router } from "../router/router";

export type DispatchOptions = {
  onMatch?: (pattern: string) => void;
  rejection?: Error;
  clientIp?: string;
};

export type HttpApplication = {
  fetch(request: Request): Promise<Response>;
  dispatch(request: Request, options?: DispatchOptions): Promise<Response>;
};

export type HttpServices = {
  app: HttpApplication;
  router: Router;
  configService: ConfigService;
  logger: Logger;
  httpErrorInterceptor: HttpErrorInterceptor;
  httpSecurityPolicy: HttpSecurityPolicy;
};

export type HttpOptions = Readonly<{
  configService?: ConfigService;
  logger?: Logger;
  problemDetails?: boolean;
  formatError?: ErrorFormatter;
  onError?: ErrorHook;
  httpSecurityPolicy?: HttpSecurityPolicy;
  httpSecurityPolicyOptions?: HttpSecurityPolicyOptions;
}>;

export function createHttpContainer(options: HttpOptions) {
  const container = new Container();

  container.register<HttpServices["configService"]>(
    "configService",
    () => options.configService ?? new ConfigService(),
    { singleton: true },
  );
  container.register<HttpServices["logger"]>(
    "logger",
    async (currentContainer) => {
      if (options.logger) return options.logger;

      const configService =
        await currentContainer.resolve<HttpServices["configService"]>(
          "configService",
        );
      return createLogger(configService);
    },
  );
  container.register<HttpServices["httpSecurityPolicy"]>(
    "httpSecurityPolicy",
    async (currentContainer) => {
      if (options.httpSecurityPolicy) return options.httpSecurityPolicy;
      const config =
        await currentContainer.resolve<HttpServices["configService"]>(
          "configService",
        );
      return new HttpSecurityPolicy(
        options.httpSecurityPolicyOptions ?? {
          allowedOrigins: config.getList("CORS_ALLOWED_ORIGINS"),
          credentials: config.getBoolean("CORS_ALLOW_CREDENTIALS", false),
          allowedMethods: config.getList("CORS_ALLOWED_METHODS", [
            "GET",
            "HEAD",
            "POST",
            "PUT",
            "PATCH",
            "DELETE",
            "OPTIONS",
          ]),
          allowedHeaders: config.getList("CORS_ALLOWED_HEADERS", [
            "Content-Type",
            "Authorization",
            "X-Request-ID",
          ]),
          contentSecurityPolicy: config.get(
            "HTTP_CONTENT_SECURITY_POLICY",
            "default-src 'none'; frame-ancestors 'none'",
          ),
          permissionsPolicy: config.get(
            "HTTP_PERMISSIONS_POLICY",
            "camera=(), microphone=(), geolocation=()",
          ),
          strictTransportSecurity:
            config.get("HTTP_STRICT_TRANSPORT_SECURITY") ?? false,
        },
      );
    },
  );
  container.register<HttpServices["httpErrorInterceptor"]>(
    "httpErrorInterceptor",
    async (currentContainer) => {
      const logger =
        await currentContainer.resolve<HttpServices["logger"]>("logger");
      return new HttpErrorInterceptor(
        logger,
        undefined,
        options.formatError,
        options.onError,
      );
    },
  );
  container.register<HttpServices["app"]>("app", async (currentContainer) => {
    const router =
      await currentContainer.resolve<HttpServices["router"]>("router");
    const interceptor = await currentContainer.resolve<
      HttpServices["httpErrorInterceptor"]
    >("httpErrorInterceptor");
    const securityPolicy =
      await currentContainer.resolve<HttpServices["httpSecurityPolicy"]>(
        "httpSecurityPolicy",
      );

    async function dispatch(req: Request, context: DispatchOptions = {}) {
      // Enclose middleware, preflight and early quota errors in the same boundary.
      const intercepted = await interceptor.middleware(req, () => {
        if (context.rejection) throw context.rejection;
        const preflight = securityPolicy.admit(req);
        if (preflight) return Promise.resolve(preflight);
        return router.handleRequest(req, {
          onMatch: context.onMatch,
          clientIp: context.clientIp,
          problemDetails: options.problemDetails ?? false,
        });
      });
      const response = securityPolicy.decorateResponse(req, intercepted);
      return req.method.toUpperCase() === "HEAD"
        ? withoutResponseBody(response)
        : response;
    }
    return {
      fetch: (req: Request) => dispatch(req),
      dispatch,
    } satisfies HttpApplication;
  });

  return container;
}
