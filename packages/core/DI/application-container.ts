import { HttpErrorInterceptor } from "../http/http-error.interceptor";
import { ConfigService } from "../services/config.service";
import { createLogger, type Logger } from "../services/logger";
import type { KernelApp } from "../kernel";
import { Container } from "./container";
import type { Handler } from "../router/definitions";
import { Router } from "../router/router";
import { RoutesLoader } from "../router/routes-loader";

export type ApplicationServices = {
  routesFilePaths: string[];
  routesLoader: RoutesLoader;
  router: Router;
  app: KernelApp;
  routeHandlers: Record<string, Handler>;
  configService: ConfigService;
  logger: Logger;
  httpErrorInterceptor: HttpErrorInterceptor;
};

export type ApplicationContainerOptions = Readonly<{
  configService?: ConfigService;
  logger?: Logger;
  /** Optional application-owned admission; omitted means dependency-only readiness. */
  isReady?: () => boolean;
}>;

export function withApplicationAdmission(
  handlers: Record<string, Handler>,
  isReady?: () => boolean,
): Record<string, Handler> {
  const ready = handlers["health.ready"];
  if (!isReady || !ready) return handlers;
  const unavailable = () => Response.json({ status: "unavailable" }, {
    status: 503, headers: { "Cache-Control": "no-store" },
  });
  return {
    ...handlers,
    "health.ready": async (request, context) => {
      if (!isReady()) return unavailable();
      const response = await ready(request, context);
      return isReady() ? response : unavailable();
    },
  };
}

export function createApplicationContainer(
  routesFilePaths?: string[],
  routeHandlers: Record<string, Handler> = {},
  options: ApplicationContainerOptions = {},
) {
  const container = new Container();

  container.register<ApplicationServices["configService"]>(
    "configService",
    () => options.configService ?? new ConfigService(),
    { singleton: true },
  );
  container.register<ApplicationServices["logger"]>(
    "logger",
    async (currentContainer) => {
      if (options.logger) return options.logger;

      const configService =
        await currentContainer.resolve<ApplicationServices["configService"]>(
          "configService",
        );
      return createLogger(configService);
    },
  );
  container.register<ApplicationServices["httpErrorInterceptor"]>(
    "httpErrorInterceptor",
    async (currentContainer) => {
      const logger =
        await currentContainer.resolve<ApplicationServices["logger"]>("logger");
      return new HttpErrorInterceptor(logger);
    },
  );
  container.register<ApplicationServices["routesFilePaths"]>(
    "routesFilePaths",
    async (currentContainer) => {
      if (routesFilePaths) {
        return routesFilePaths;
      }

      const configService =
        await currentContainer.resolve<ApplicationServices["configService"]>(
          "configService",
        );
      return configService.getList("ROUTES_FILE", [
        "src/conf/routes/routes.yml",
      ]);
    },
  );
  container.register<ApplicationServices["routeHandlers"]>(
    "routeHandlers",
    () => withApplicationAdmission(routeHandlers, options.isReady),
  );

  container.register<ApplicationServices["routesLoader"]>(
    "routesLoader",
    async (currentContainer) => {
      const resolvedRoutesFilePaths =
        await currentContainer.resolve<ApplicationServices["routesFilePaths"]>(
          "routesFilePaths",
        );
      const routeHandlers =
        await currentContainer.resolve<ApplicationServices["routeHandlers"]>(
          "routeHandlers",
        );

      return new RoutesLoader(resolvedRoutesFilePaths, routeHandlers);
    },
  );
  container.register<ApplicationServices["router"]>(
    "router",
    async (currentContainer) => {
      const routesLoader =
        await currentContainer.resolve<ApplicationServices["routesLoader"]>(
          "routesLoader",
        );
      const routes = await routesLoader.load();
      return new Router(routes);
    },
  );
  container.register<ApplicationServices["app"]>(
    "app",
    async (currentContainer) => {
      const router =
        await currentContainer.resolve<ApplicationServices["router"]>("router");
      const interceptor = await currentContainer.resolve<
        ApplicationServices["httpErrorInterceptor"]
      >("httpErrorInterceptor");

      router.use(interceptor.middleware);

      return {
        fetch(req: Request) {
          return router.handleRequest(req);
        },
      } satisfies KernelApp;
    },
  );

  return container;
}
