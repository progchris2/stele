import { HttpException } from "../http/http.exception";
import { BufferedResponse, withoutResponseBody } from "../http/response-work";
import type {
  Handler,
  RouteHandler,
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

type DynamicRoute = RouteRecord & { fixedLength: boolean };

export class Router implements IRouter {
  private readonly patterns = new Map<string, RouteRecord>();
  private readonly exact = new Map<string, Map<string, RouteRecord>>();
  private readonly dynamic = new Map<string, DynamicRoute[]>();
  private readonly unsorted = new Set<string>();
  private middlewares: Middleware[] = [];

  constructor(routes: Route[] = []) {
    for (const route of routes) {
      this.addRoute(route.method, route.path, route.handle);
    }
  }

  use(middleware: Middleware) {
    this.middlewares.push(middleware);
  }

  addRoute<const Path extends string>(
    method: string,
    path: Path,
    handler: RouteHandler<NoInfer<Path>>,
  ) {
    const normalizedMethod = method.trim().toUpperCase();
    const segments = this.splitPath(path);
    this.validateWildcard(path, segments);
    const names = new Set<string>();
    for (const segment of segments) {
      if (!segment.startsWith(":") && !segment.startsWith("*")) continue;
      const name = segment.startsWith(":")
        ? segment.slice(1).replace(/\?$/, "")
        : segment.slice(1);
      if (!name || names.has(name))
        throw new Error(`Invalid or repeated route parameter in "${path}"`);
      names.add(name);
    }

    const key = normalizedMethod + " " + this.routePattern(segments);
    const collision = this.patterns.get(key);
    if (collision && collision.segments.join("/") === segments.join("/")) {
      throw new Error(`Duplicate route "${normalizedMethod} ${path}"`);
    }
    if (collision) {
      throw new Error(
        `Route collision "${normalizedMethod} ${path}" conflicts with "${collision.method} ${collision.path}"`,
      );
    }

    const record = {
      method: normalizedMethod,
      path,
      handle: handler as Handler,
      segments,
    };
    this.patterns.set(key, record);
    if (
      segments.some(
        (s) => s.startsWith(":") || s.startsWith("*") || s.endsWith("?"),
      )
    ) {
      const routes = this.dynamic.get(normalizedMethod) ?? [];
      const fixedLength = !segments.some(
        (segment) => segment.startsWith("*") || segment.endsWith("?"),
      );
      routes.push({ ...record, fixedLength });
      this.dynamic.set(normalizedMethod, routes);
      this.unsorted.add(normalizedMethod);
    } else {
      const key = segments.join("/");
      const methods = this.exact.get(key) ?? new Map<string, RouteRecord>();
      methods.set(normalizedMethod, record);
      this.exact.set(key, methods);
    }
  }

  *routePatterns(): Iterable<string> {
    for (const route of this.patterns.values()) yield route.path;
  }

  matches(method: "GET" | "HEAD", path: string): boolean {
    return this.lookup(method, path).route !== null;
  }

  private lookup(method: string, path: string) {
    // Canonical paths already have the exact lookup key. Split only on
    // misses or when empty segments have to be normalized.
    let segments: string[] | undefined;
    let exact: Map<string, RouteRecord> | undefined;
    if (this.exact.size) {
      if (path.startsWith("/") && !path.endsWith("/") && !path.includes("//")) {
        exact = this.exact.get(path.slice(1));
      } else {
        segments = this.splitPath(path);
        exact = this.exact.get(segments.join("/"));
      }
    }
    const direct = exact?.get(method);
    if (direct) return { route: direct, params: {} };
    segments ??= this.splitPath(path);
    let match = this.matchDynamic(method, segments);
    if (!match && method === "HEAD") {
      const get = exact?.get("GET");
      match = get ? { route: get, params: {} } : this.matchDynamic("GET", segments);
    }
    return match ?? { route: null, segments, exact };
  }

  async handleRequest(
    req: Request,
    options: {
      onMatch?: ((pattern: string) => void) | undefined;
      problemDetails?: boolean;
      clientIp?: string | undefined;
    } = {},
  ): Promise<Response> {
    const dispatch = (request: Request) => {
      const url = parseRequestUrl(request.url);
      if (!url) {
        return Response.json({ error: "Bad Request" }, { status: 400 });
      }
      const match = this.lookup(request.method.toUpperCase(), url.pathname);
      if (!match.route) {
        const allowedMethods = this.getAllowedMethods(match.segments, match.exact);

        if (options.problemDetails) {
          if (allowedMethods.length) {
            throw new HttpException({
              status: 405,
              code: "METHOD_NOT_ALLOWED",
              headers: { Allow: allowedMethods.join(", ") },
            });
          }
          throw new HttpException({ status: 404, code: "NOT_FOUND" });
        }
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

      options.onMatch?.(match.route.path);
      const context: RouteContext = {
        method: request.method,
        pathname: url.pathname,
        params: match.params,
        query: url.searchParams,
        body: undefined,
      };
      if (options.clientIp !== undefined) context.clientIp = options.clientIp;

      return match.route.handle(request, context);
    };

    const response = await (this.middlewares.length
      ? this.compose(this.middlewares, async (request) => dispatch(request))(req)
      : dispatch(req));
    // Global middleware can modify even a downstream controller's headers.
    if (this.middlewares.length) BufferedResponse.expose(response);
    return req.method.toUpperCase() === "HEAD"
      ? withoutResponseBody(response)
      : response;
  }

  private splitPath(path: string) {
    const parts: string[] = [];
    let start = 0;
    for (;;) {
      const slash = path.indexOf("/", start);
      if (slash < 0) break;
      if (slash > start) parts.push(path.slice(start, slash));
      start = slash + 1;
    }
    if (start < path.length) parts.push(path.slice(start));
    return parts;
  }

  private routePattern(segments: string[]) {
    return segments
      .map((segment) => {
        if (segment.startsWith("*")) return "*";
        if (segment.startsWith(":")) return segment.endsWith("?") ? ":?" : ":";
        return segment;
      })
      .join("/");
  }

  private matchDynamic(name: string, segments: string[]): MatchResult {
    const routes = this.dynamic.get(name);
    if (!routes) return null;
    if (this.unsorted.delete(name)) {
      routes.sort((left, right) => this.compareSpecificity(left, right));
    }
    for (const route of routes) {
      const params = this.matchSegments(route, segments);
      if (params) return { route, params };
    }
    return null;
  }

  private getAllowedMethods(
    segments: string[],
    exact?: Map<string, RouteRecord>,
  ) {
    const allowedMethods = new Set(exact?.keys());
    for (const [method, routes] of this.dynamic) {
      if (
        !allowedMethods.has(method) &&
        routes.some((route) => this.matchSegments(route, segments))
      ) {
        allowedMethods.add(method);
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

  private matchSegments(route: DynamicRoute, input: string[]) {
    const pattern = route.segments;
    if (route.fixedLength) return this.matchRequired(pattern, input);
    return this.matchVariable(pattern, input);
  }

  private matchRequired(pattern: string[], input: string[]) {
    if (pattern.length !== input.length) return null;
    let params: Record<string, string> | undefined;
    for (let i = 0; i < pattern.length; i++) {
      const segment = pattern[i]!;
      if (!segment.startsWith(":")) {
        if (segment !== input[i]) return null;
        continue;
      }
      // Capture own properties even for names like "__proto__". Delay
      // allocation until the first matching parameter.
      const name = segment.slice(1);
      if (!params) params = { [name]: input[i]! };
      else {
        Object.defineProperty(params, name, {
          value: input[i],
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
    return params ?? {};
  }

  private matchVariable(pattern: string[], input: string[]) {
    // At most (pattern.length + 1) * (input.length + 1) states. Which earlier
    // values were captured cannot affect whether the remaining suffix matches.
    const first = pattern[0];
    if (first && !first.startsWith(":") && !first.startsWith("*") &&
        !first.endsWith("?") && first !== input[0]) return null;

    let visited: Set<number> | undefined;
    const params = new Map<string,string>();
    const visit = (i: number, j: number): boolean => {
      const segment = pattern[i];
      if (segment === undefined) return j === input.length;
      const optional = segment.endsWith("?");
      if (optional) visited ??= new Set();
      if (visited) {
        const key = i * (input.length + 1) + j;
        if (visited.has(key)) return false;
        visited.add(key);
      }
      if (segment.startsWith("*")) {
        params.set(segment.slice(1), input.slice(j).join("/"));
        return true;
      }
      const token = optional ? segment.slice(0, -1) : segment;
      if (!token) return false;
      const value = input[j];
      if (value !== undefined) {
        if (token.startsWith(":")) {
          const name = token.slice(1);
          params.set(name, value);
          if (visit(i + 1, j + 1)) return true;
          params.delete(name);
        } else if (token === value && visit(i + 1, j + 1)) return true;
      }
      return optional && visit(i + 1, j);
    };
    return visit(0, 0) ? Object.fromEntries(params) : null;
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
    // Optional literals can tie when skipped. A stable pattern order makes
    // resolution independent of file and module registration order.
    return left.path < right.path ? -1 : left.path === right.path ? 0 : 1;
  }

  private segmentSpecificity(segment?: string): number {
    if (!segment) return 5;
    if (segment.startsWith("*")) return 1;
    if (segment.startsWith(":")) return segment.endsWith("?") ? 2 : 3;
    return 4;
  }

  private compose(
    middlewares: Middleware[],
    handler: (req: Request) => Promise<Response>,
  ) {
    return function run(req: Request): Promise<Response> {
      let index = -1;

      const dispatch = (i: number): Promise<Response> => {
        if (i <= index) {
          throw new Error("next() called multiple times");
        }
        index = i;

        const fn = middlewares[i];
        if (!fn) {
          return handler(req);
        }

        return fn(req, () => dispatch(i + 1));
      };

      return dispatch(0);
    };
  }
}
