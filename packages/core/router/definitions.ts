export type ApiResponse = Response | Promise<Response>;

export type RouteContext<T = unknown> = {
  method: string;
  pathname: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body?: T;
};

export type Handler = (req: Request, ctx: RouteContext) => ApiResponse;
export type Middleware = (
  req: Request,
  next: () => Promise<Response>,
) => Promise<Response>;

export type Route = {
  method: string;
  path: string;
  handle: Handler;
};

export abstract class IRouter {
  abstract use(middleware: Middleware): void;
  abstract addRoute(method: string, path: string, handler: Handler): void;
  abstract handleRequest(req: Request): ApiResponse;
}

export type HandlerRegistry = Record<string, Handler>;

export type RouteData =
  | null
  | string
  | number
  | boolean
  | RouteData[]
  | { [key: string]: RouteData };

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
