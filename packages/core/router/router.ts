import type {
  Handler,
  IRouter,
  MatchResult,
  Middleware,
  Route,
  RouteContext,
  RouteRecord,
} from "./definitions";

function parseRequestUrl(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

export class Router implements IRouter {
  private routes: RouteRecord[] = [];
  private middlewares: Middleware[] = [];

  constructor(routes: Route[] = []) {
    for (const route of routes) {
      this.addRoute(route.method, route.path, route.handle);
    }
  }

  use(middleware: Middleware) {
    this.middlewares.push(middleware);
  }

  addRoute(method: string, path: string, handler: Handler) {
    const normalizedMethod = method.trim().toUpperCase();
    const segments = this.splitPath(path);
    this.validateWildcard(path, segments);

    const sameMethodRoutes = this.routes.filter(
      (route) => route.method === normalizedMethod,
    );
    const duplicate = sameMethodRoutes.find(
      (route) =>
        this.routePattern(route.segments, true) ===
        this.routePattern(segments, true),
    );
    if (duplicate) {
      throw new Error(`Duplicate route "${normalizedMethod} ${path}"`);
    }

    const pattern = this.routePattern(segments, false);
    const collision = sameMethodRoutes.find(
      (route) => this.routePattern(route.segments, false) === pattern,
    );
    if (collision) {
      throw new Error(
        `Route collision "${normalizedMethod} ${path}" conflicts with "${collision.method} ${collision.path}"`,
      );
    }

    this.routes.push({
      method: normalizedMethod,
      path,
      handle: handler,
      segments,
    });
    this.routes.sort((left, right) => this.compareSpecificity(left, right));
  }

  async handleRequest(req: Request): Promise<Response> {
    const composed = this.compose(this.middlewares, async (request) => {
      const url = parseRequestUrl(request.url);
      if (!url) {
        return Response.json({ error: "Bad Request" }, { status: 400 });
      }
      const match =
        this.matchRoute(request.method, url.pathname) ??
        (request.method.toUpperCase() === "HEAD"
          ? this.matchRoute("GET", url.pathname)
          : null);

      if (!match) {
        const allowedMethods = this.getAllowedMethods(url.pathname);

        if (allowedMethods.length > 0) {
          return Response.json(
            { error: "Method Not Allowed" },
            {
              status: 405,
              headers: {
                Allow: allowedMethods.join(", "),
              },
            },
          );
        }

        return Response.json({ error: "Not found" }, { status: 404 });
      }

      const context: RouteContext = {
        method: request.method,
        pathname: url.pathname,
        params: match.params,
        query: url.searchParams,
        body: undefined,
      };

      return match.route.handle(request, context);
    });

    const response = await composed(req);
    if (req.method.toUpperCase() !== "HEAD") {
      return response;
    }

    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  private splitPath(path: string) {
    return path.split("/").filter(Boolean);
  }

  private routePattern(segments: string[], preserveParameterNames: boolean) {
    return segments
      .map((segment) => {
        if (preserveParameterNames || !segment.startsWith(":")) {
          return segment.startsWith("*") && !preserveParameterNames
            ? "*"
            : segment;
        }
        return segment.endsWith("?") ? ":?" : ":";
      })
      .join("/");
  }

  private matchRoute(method: string, pathname: string): MatchResult {
    const requestMethod = method.toUpperCase();
    const requestSegments = this.splitPath(pathname);

    for (const route of this.routes) {
      if (route.method !== requestMethod) {
        continue;
      }

      const params = this.matchSegments(route.segments, requestSegments);
      if (params) {
        return { route, params };
      }
    }

    return null;
  }

  private getAllowedMethods(pathname: string) {
    const allowedMethods = new Set<string>();
    const requestSegments = this.splitPath(pathname);

    for (const route of this.routes) {
      if (this.matchSegments(route.segments, requestSegments)) {
        allowedMethods.add(route.method);
      }
    }

    if (allowedMethods.has("GET")) {
      allowedMethods.add("HEAD");
    }

    return [...allowedMethods].sort((left, right) => {
      if (left === right) return 0;
      return left < right ? -1 : 1;
    });
  }

  private matchSegments(routeSegments: string[], requestSegments: string[]) {
    return this.matchSegmentsRecursive(
      routeSegments,
      requestSegments,
      0,
      0,
      {},
    );
  }

  private matchSegmentsRecursive(
    routeSegments: string[],
    requestSegments: string[],
    routeIndex: number,
    requestIndex: number,
    params: Record<string, string>,
  ): Record<string, string> | null {
    if (routeIndex >= routeSegments.length) {
      return requestIndex >= requestSegments.length ? params : null;
    }

    const rawRouteSegment = routeSegments[routeIndex];

    if (typeof rawRouteSegment !== "string") {
      return null;
    }

    if (rawRouteSegment.startsWith("*")) {
      const paramName = rawRouteSegment.slice(1);
      return {
        ...params,
        [paramName]: requestSegments.slice(requestIndex).join("/"),
      };
    }

    const isOptional = rawRouteSegment.endsWith("?");
    const routeSegment = isOptional
      ? rawRouteSegment.slice(0, -1)
      : rawRouteSegment;
    const requestSegment = requestSegments[requestIndex];

    if (!routeSegment) {
      return null;
    }

    if (routeSegment.startsWith(":")) {
      const paramName = routeSegment.slice(1);

      if (typeof requestSegment === "string") {
        const withValue = this.matchSegmentsRecursive(
          routeSegments,
          requestSegments,
          routeIndex + 1,
          requestIndex + 1,
          {
            ...params,
            [paramName]: requestSegment,
          },
        );

        if (withValue) {
          return withValue;
        }
      }

      if (isOptional) {
        return this.matchSegmentsRecursive(
          routeSegments,
          requestSegments,
          routeIndex + 1,
          requestIndex,
          params,
        );
      }

      return null;
    }

    if (typeof requestSegment === "string" && routeSegment === requestSegment) {
      return this.matchSegmentsRecursive(
        routeSegments,
        requestSegments,
        routeIndex + 1,
        requestIndex + 1,
        params,
      );
    }

    if (isOptional) {
      return this.matchSegmentsRecursive(
        routeSegments,
        requestSegments,
        routeIndex + 1,
        requestIndex,
        params,
      );
    }

    return null;
  }

  private validateWildcard(path: string, segments: string[]): void {
    const wildcardIndexes = segments
      .map((segment, index) => (segment.startsWith("*") ? index : -1))
      .filter((index) => index >= 0);
    if (wildcardIndexes.length === 0) return;

    const wildcardIndex = wildcardIndexes[0];
    if (wildcardIndex === undefined) return;
    const wildcard = segments[wildcardIndex];
    if (
      wildcard === undefined ||
      wildcardIndexes.length > 1 ||
      wildcardIndex !== segments.length - 1 ||
      wildcard.length === 1
    ) {
      throw new Error(`Route wildcard must be named and terminal in "${path}"`);
    }
  }

  private compareSpecificity(left: RouteRecord, right: RouteRecord): number {
    const length = Math.max(left.segments.length, right.segments.length);
    for (let index = 0; index < length; index += 1) {
      const difference =
        this.segmentSpecificity(right.segments[index]) -
        this.segmentSpecificity(left.segments[index]);
      if (difference !== 0) return difference;
    }
    return right.segments.length - left.segments.length;
  }

  private segmentSpecificity(segment?: string): number {
    if (!segment) return 0;
    if (segment.startsWith("*")) return 1;
    if (segment.startsWith(":")) return 2;
    return 3;
  }

  private compose(middlewares: Middleware[], handler: Handler) {
    return function run(req: Request): Promise<Response> {
      let index = -1;

      const dispatch = (i: number): Promise<Response> => {
        if (i <= index) {
          throw new Error("next() called multiple times");
        }
        index = i;

        const fn = middlewares[i];
        if (!fn) {
          const url = parseRequestUrl(req.url);
          if (!url) {
            return Promise.resolve(
              Response.json({ error: "Bad Request" }, { status: 400 }),
            );
          }
          return Promise.resolve(
            handler(req, {
              method: req.method,
              pathname: url.pathname,
              params: {},
              query: url.searchParams,
              body: undefined,
            }),
          );
        }

        return fn(req, () => dispatch(i + 1));
      };

      return dispatch(0);
    };
  }
}
