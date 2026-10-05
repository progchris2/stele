import { HttpErrorInterceptor } from "@stele/http/http-error.interceptor";
import { ConfigService } from "@stele/services/config.service";
import { createLogger, type Logger } from "@stele/services/logger";
import type { ServerApp } from "@stele/server";
import { Container } from "@stele/DI/container";
import type { Handler } from "@stele/router/definitions";
import { Router } from "@stele/router/router";
import { RoutesLoader } from "@stele/router/routes-loader";

export type ApplicationServices = {
  routesFilePaths: string[];
  routesLoader: RoutesLoader;
  router: Router;
  app: ServerApp;
  routeHandlers: Record<string, Handler>;
  configService: ConfigService;
  logger: Logger;
  httpErrorInterceptor: HttpErrorInterceptor;
};

export type ApplicationContainerOptions = Readonly<{
  configService?: ConfigService;
  logger?: Logger;
}>;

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
    () => routeHandlers,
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
      } satisfies ServerApp;
    },
  );

  return container;
}
