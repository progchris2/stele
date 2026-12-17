// Legacy composition for the source-only regression suites.
import {
  createHttpContainer,
  type HttpOptions,
  type HttpServices,
} from "./http-container";
export type { HttpApplication, DispatchOptions } from "./http-container";
import type { Handler } from "../router/definitions";
import { Router } from "../router/router";
import { RoutesLoader } from "../router/routes-loader";

export type ApplicationServices = HttpServices & {
  routesFilePaths: string[];
  routesLoader: RoutesLoader;
  routeHandlers: Record<string, Handler>;
};

export type ApplicationContainerOptions = HttpOptions &
  Readonly<{
    /** Optional application-owned admission; omitted means dependency-only readiness. */
    isReady?: () => boolean;
  }>;

export function withApplicationAdmission(
  handlers: Record<string, Handler>,
  isReady?: () => boolean,
): Record<string, Handler> {
  const ready = handlers["health.ready"];
  if (!isReady || !ready) return handlers;
  const unavailable = () =>
    Response.json(
      { status: "unavailable" },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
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
  const container = createHttpContainer(options);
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
  return container;
}
