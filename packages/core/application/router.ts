import type { Route, RouteContext } from "../router/definitions";
import { HttpException } from "../http/http.exception";
import { requestIdFor } from "../http/http-error.interceptor";
import { validateInputs } from "../http/validation";
import {
  BufferedResponse,
  getResponseWork,
  transferResponseWork,
} from "../http/response-work";
import type { Registration, OperationInfo } from "./catalog";
import { Injection } from "./injection";
import {
  Controller,
  Guard,
  HttpContext,
  Middleware,
  Next,
  Validator,
  type Component,
  type CheckedInjection,
  type Module,
  type RouteGroup,
} from "./components";

export type RouteOptions<V extends Validator = Validator> = Readonly<{
  middleware?: readonly Component<Middleware>[];
  guards?: readonly Component<Guard>[];
  validator?: Component<V>;
  docs?: OperationInfo;
}>;

type CheckedOptions<O extends RouteOptions> = CheckedInjection<
  | (O extends { validator: infer V } ? V : never)
  | (O extends { middleware: readonly (infer M)[] } ? M : never)
  | (O extends { guards: readonly (infer G)[] } ? G : never)
>;

type Action<C, P extends string, V extends Validator> = {
  [K in keyof C]: C[K] extends (ctx: HttpContext<P, V>) => unknown ? K : never;
}[keyof C] &
  string;

class Continuation extends Next {
  private closed = false;
  private pending?: Promise<Response | undefined>;

  constructor(private readonly invoke: () => Promise<Response>) {
    super();
  }

  run() {
    if (this.closed || this.pending)
      throw new Error("next.run() is only allowed once during handle()");
    const operation = this.invoke();
    // Keep ownership even if a middleware forgets to await next.run().
    // The original promise still propagates exceptions to the middleware.
    this.pending = operation.catch(() => undefined);
    return operation;
  }

  close() {
    this.closed = true;
    return this.pending;
  }
}

export abstract class Router {
  get<
    const P extends string,
    C extends Controller,
    V extends Validator = Validator,
    T extends Component<C> = Component<C>,
    const O extends RouteOptions<V> = RouteOptions<V>,
  >(
    path: P,
    controller: Component<C> & T & CheckedInjection<NoInfer<T>>,
    action: Action<NoInfer<C>, NoInfer<P>, NoInfer<V>>,
    options?: RouteOptions<V> & O & CheckedOptions<NoInfer<O>>,
  ): void {
    this.register("GET", path, controller, action, options);
  }
  post<
    const P extends string,
    C extends Controller,
    V extends Validator = Validator,
    T extends Component<C> = Component<C>,
    const O extends RouteOptions<V> = RouteOptions<V>,
  >(
    path: P,
    controller: Component<C> & T & CheckedInjection<NoInfer<T>>,
    action: Action<NoInfer<C>, NoInfer<P>, NoInfer<V>>,
    options?: RouteOptions<V> & O & CheckedOptions<NoInfer<O>>,
  ): void {
    this.register("POST", path, controller, action, options);
  }
  put<
    const P extends string,
    C extends Controller,
    V extends Validator = Validator,
    T extends Component<C> = Component<C>,
    const O extends RouteOptions<V> = RouteOptions<V>,
  >(
    path: P,
    controller: Component<C> & T & CheckedInjection<NoInfer<T>>,
    action: Action<NoInfer<C>, NoInfer<P>, NoInfer<V>>,
    options?: RouteOptions<V> & O & CheckedOptions<NoInfer<O>>,
  ): void {
    this.register("PUT", path, controller, action, options);
  }
  patch<
    const P extends string,
    C extends Controller,
    V extends Validator = Validator,
    T extends Component<C> = Component<C>,
    const O extends RouteOptions<V> = RouteOptions<V>,
  >(
    path: P,
    controller: Component<C> & T & CheckedInjection<NoInfer<T>>,
    action: Action<NoInfer<C>, NoInfer<P>, NoInfer<V>>,
    options?: RouteOptions<V> & O & CheckedOptions<NoInfer<O>>,
  ): void {
    this.register("PATCH", path, controller, action, options);
  }
  delete<
    const P extends string,
    C extends Controller,
    V extends Validator = Validator,
    T extends Component<C> = Component<C>,
    const O extends RouteOptions<V> = RouteOptions<V>,
  >(
    path: P,
    controller: Component<C> & T & CheckedInjection<NoInfer<T>>,
    action: Action<NoInfer<C>, NoInfer<P>, NoInfer<V>>,
    options?: RouteOptions<V> & O & CheckedOptions<NoInfer<O>>,
  ): void {
    this.register("DELETE", path, controller, action, options);
  }
  head<
    const P extends string,
    C extends Controller,
    V extends Validator = Validator,
    T extends Component<C> = Component<C>,
    const O extends RouteOptions<V> = RouteOptions<V>,
  >(
    path: P,
    controller: Component<C> & T & CheckedInjection<NoInfer<T>>,
    action: Action<NoInfer<C>, NoInfer<P>, NoInfer<V>>,
    options?: RouteOptions<V> & O & CheckedOptions<NoInfer<O>>,
  ): void {
    this.register("HEAD", path, controller, action, options);
  }
  options<
    const P extends string,
    C extends Controller,
    V extends Validator = Validator,
    T extends Component<C> = Component<C>,
    const O extends RouteOptions<V> = RouteOptions<V>,
  >(
    path: P,
    controller: Component<C> & T & CheckedInjection<NoInfer<T>>,
    action: Action<NoInfer<C>, NoInfer<P>, NoInfer<V>>,
    options?: RouteOptions<V> & O & CheckedOptions<NoInfer<O>>,
  ): void {
    this.register("OPTIONS", path, controller, action, options);
  }

  protected abstract register(
    method: string,
    path: string,
    type: Component<Controller>,
    action: string,
    options?: RouteOptions,
  ): void;
}

export class GroupRouter extends Router {
  private open = true;

  close() {
    this.open = false;
  }

  static validateScope(graph: Injection, scope: Module | RouteGroup) {
    for (const type of scope.middleware) graph.get(type, Middleware);
    for (const type of scope.guards) graph.get(type, Guard);
  }

  constructor(
    private readonly graph: Injection,
    private readonly routes: Route[],
    private readonly entries: Registration[],
    private readonly scopes: (Module | RouteGroup)[],
    private readonly prefix: string,
    private readonly draining: AbortSignal,
  ) {
    super();
    GroupRouter.validateScope(graph, scopes[scopes.length - 1]!);
    if (typeof prefix !== "string" || (prefix && !prefix.startsWith("/"))) {
      throw new TypeError("Expected a route group prefix starting with /");
    }
  }

  protected register(
    method: string,
    path: string,
    type: Component<Controller>,
    action: string,
    options: RouteOptions = {},
  ) {
    if (!this.open) throw new Error("Route registration is closed");
    if (typeof path !== "string" || !path.startsWith("/"))
      throw new TypeError("Expected a route path starting with /");
    if (!options || typeof options !== "object" || Array.isArray(options))
      throw new TypeError("Invalid route options");
    const controller = this.graph.get(type, Controller);
    const invoke = Injection.method(controller, action) as (
      ctx: HttpContext,
    ) => unknown;
    const scopes = [...this.scopes, options];
    const middleware = scopes
      .flatMap((scope) => scope.middleware ?? [])
      .map((t) => this.graph.get(t, Middleware));
    const guards = scopes
      .flatMap((scope) => scope.guards ?? [])
      .map((t) => this.graph.get(t, Guard));
    const validator =
      options.validator === undefined
        ? undefined
        : this.graph.get(options.validator, Validator);
    const fullPath =
      (this.prefix.replace(/\/+$/, "") + path).replace(/\/+$/, "") || "/";
    const segments = fullPath.split("/").filter(Boolean);
    if (
      segments.length > 128 ||
      segments.some((segment) =>
        segment.startsWith(":")
          ? !/^:[A-Za-z_][A-Za-z0-9_-]*\??$/.test(segment)
          : segment.startsWith("*")
            ? !/^\*[A-Za-z_][A-Za-z0-9_-]*$/.test(segment)
            : !/^[^{}?#\s\\]+\??$/.test(segment) ||
              segment === "." ||
              segment === "..",
      )
    )
      throw new TypeError("Invalid route path " + fullPath);
    const schemas = validator?.schemas;
    if (
      validator &&
      (!schemas ||
        !Object.keys(schemas).length ||
        Object.entries(schemas).some(
          ([where, schema]) =>
            !["params", "query", "body", "headers"].includes(where) ||
            schema?.["~standard"]?.version !== 1 ||
            typeof schema["~standard"].validate !== "function",
        ))
    )
      throw new TypeError("Invalid Standard Schema validator");
    const bodyRequired = validator?.bodyRequired ?? false;
    if (typeof bodyRequired !== "boolean" || (bodyRequired && !schemas?.body))
      throw new TypeError(
        "bodyRequired needs a body schema and a boolean flag",
      );
    const draining = this.draining;
    const docs = structuredClone(options.docs ?? {});
    this.entries.push({
      info: Object.freeze({
        method,
        path: fullPath,
        controller: type.name,
        action,
        middleware: Object.freeze(
          middleware.map((layer) => layer.constructor.name),
        ),
        guards: Object.freeze(guards.map((guard) => guard.constructor.name)),
        validated: Object.freeze(Object.keys(schemas ?? {})),
      }),
      docs,
      ...(schemas ? { schemas, bodyRequired } : {}),
    });
    const direct = middleware.length === 0 && guards.length === 0 && !schemas;
    this.routes.push({
      method,
      path: fullPath,
      async handle(request: Request, raw: RouteContext) {
        const ctx = new HttpContext(
          request,
          raw.params,
          raw.query,
          requestIdFor(request),
          raw.pathname,
          draining,
        );
        if (direct) {
          return BufferedResponse.encode(
            await invoke.call(controller, ctx),
            request,
          );
        }
        const dispatch = async (index: number): Promise<Response> => {
          const layer = middleware[index];
          if (layer) {
            const next = new Continuation(() => dispatch(index + 1));
            try {
              const response = await layer.handle(ctx, next);
              if (!(response instanceof Response))
                throw new TypeError("Middleware must return a Response");
              const downstream = await next.close();
              return downstream
                ? transferResponseWork(downstream, response)
                : response;
            } catch (error) {
              const downstream = await next.close();
              if (downstream) await getResponseWork(downstream);
              throw error;
            }
          }
          for (const guard of guards) {
            if ((await guard.allows(ctx)) !== true)
              throw HttpException.forbidden();
          }
          if (schemas)
            Object.assign(
              ctx.validated,
              await validateInputs(schemas, request, raw, bodyRequired),
            );
          return BufferedResponse.encode(
            await invoke.call(controller, ctx),
            middleware.length === 0 ? request : undefined,
          );
        };
        return dispatch(0);
      },
    });
  }
}
