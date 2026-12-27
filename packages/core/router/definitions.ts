export type ApiResponse = Response | Promise<Response>;

export type RouteContext<T = unknown> = {
  method: string;
  pathname: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body?: T;
  clientIp?: string;
};

type SegmentParams<S extends string> = S extends `:${infer K}?`
  ? { [P in K]?: string }
  : S extends `:${infer K}` | `*${infer K}`
    ? { [P in K]: string }
    : {};

export type RouteParams<Path extends string> = string extends Path
  ? Record<string, string>
  : Path extends `${infer First}/${infer Rest}`
    ? SegmentParams<First> & RouteParams<Rest>
    : SegmentParams<Path>;

export type RouteHandler<Path extends string> = (
  request: Request,
  context: Omit<RouteContext, "params"> & { params: RouteParams<Path> },
) => ApiResponse;

/** Preserve literal inference until registration with the runtime router. */
export function defineRoute<const Path extends string>(route: {
  method: string;
  path: Path;
  handle: RouteHandler<NoInfer<Path>>;
}): Route & { path: Path } {
  return { ...route, handle: route.handle as Handler };
}

export type Handler = (req: Request, ctx: RouteContext) => ApiResponse;
export type Middleware = (
  req: Request,
  next: () => Promise<Response>,
) => Promise<Response>;

export type Route = {
  method: string;
  path: string;
  handle: Handler;
  maxBodyBytes?: number;
};

export abstract class IRouter {
  abstract use(middleware: Middleware): void;
  abstract addRoute(method: string, path: string, handler: Handler): void;
  abstract handleRequest(req: Request): ApiResponse;
}

export type HandlerRegistry = Record<string, Handler>;

export type RouteData =
  null | string | number | boolean | RouteData[] | { [key: string]: RouteData };

export type ResponseBranchConfig = {
  if: ConditionConfig;
  response: ResponseConfig;
};

export type ConditionConfig = {
  method?: string;
  pathname?: string;
  params?: Record<string, RouteData>;
  query?: Record<string, RouteData>;
};

export type ResponseConfig = {
  status?: number;
  body?: RouteData;
  json?: RouteData;
  text?: string;
  headers?: Record<string, string>;
  contentType?: string;
  when?: ResponseBranchConfig[];
};

export type RouteConfig = {
  method: string;
  path: string;
  handlerKey?: string;
  response?: ResponseConfig;
  status?: number;
  body?: RouteData;
  json?: RouteData;
  text?: string;
  headers?: Record<string, string>;
  contentType?: string;
  when?: ResponseBranchConfig[];
};

export type RoutesDocument = {
  routes?: RouteConfig[];
};

export type RouteRecord = Route & {
  segments: string[];
};

export type MatchResult = {
  route: RouteRecord;
  params: Record<string, string>;
} | null;
