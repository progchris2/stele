import { bufferedSize } from "../http/request-body";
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
import { revokeUpgrade } from "./upgrade";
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
  /** Maximum request body size in bytes for this route (default: 16_384, capped by server maxRequestBodyBytes). */
  maxBodyBytes?: number;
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
    for (const type of scope.middleware) graph.prepare(type, Middleware);
    for (const type of scope.guards) graph.prepare(type, Guard);
  }

  constructor(
    private readonly graph: Injection,
    private readonly routes: Route[],
    private readonly entries: Registration[],
    private readonly scopes: (Module | RouteGroup)[],
    private readonly prefix: string,
    private readonly draining: AbortSignal,
    private readonly serverMaxBodyBytes: number,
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
    const controller = this.graph.prepare(type, Controller);
    const invoke = Injection.method(
      controller.instance ?? Object.create(type.prototype),
      action,
    ) as (ctx: HttpContext) => unknown;
    const scopes = [...this.scopes, options];
    const middleware = scopes
      .flatMap((scope) => scope.middleware ?? [])
      .map((t) => this.graph.prepare(t, Middleware));
    const guards = scopes
      .flatMap((scope) => scope.guards ?? [])
      .map((t) => this.graph.prepare(t, Guard));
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
    const maxBodyBytes = options.maxBodyBytes ?? Math.min(16_384, this.serverMaxBodyBytes);
    if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) {
      throw new RangeError("maxBodyBytes must be a positive safe integer");
    }
    const draining = this.draining;
    const { responseSchema, ...metadata } = options.docs ?? {};
    const docs: OperationInfo = {
      ...structuredClone(metadata),
      ...(responseSchema ? { responseSchema } : {}),
    };
    this.entries.push({
      info: Object.freeze({
        method,
        path: fullPath,
        controller: type.name,
        action,
        middleware: Object.freeze(middleware.map((layer) => layer.type.name)),
        guards: Object.freeze(guards.map((guard) => guard.type.name)),
        validated: Object.freeze(Object.keys(schemas ?? {})),
        ...(options.maxBodyBytes !== undefined ? { maxBodyBytes } : {}),
      }),
      docs,
      ...(schemas ? { schemas, bodyRequired } : {}),
    });
    const scoped =
      controller.plan.request ||
      middleware.some((item) => item.plan.request) ||
      guards.some((item) => item.plan.request);
    const graph = this.graph;
    const direct =
      !scoped && middleware.length === 0 && guards.length === 0 && !schemas;
    this.routes.push({
      method,
      path: fullPath,
      ...(options.maxBodyBytes !== undefined
        ? { maxBodyBytes: options.maxBodyBytes }
        : {}),
      async handle(request: Request, raw: RouteContext) {
        const boundedRequest = enforceRouteBodyLimit(request, maxBodyBytes);
        const ctx = new HttpContext(
          boundedRequest,
          raw.params,
          raw.query,
          requestIdFor(request),
          raw.pathname,
          draining,
          raw.clientIp,
        );
        if (direct) {
          return BufferedResponse.encode(
            await invoke.call(controller.instance, ctx),
            request,
          );
        }
        const scope = scoped ? graph.request(ctx) : undefined;
        const dispatch = async (index: number): Promise<Response> => {
          const binding = middleware[index];
          if (binding) {
            const layer = binding.instance ?? (await scope!.get(binding));
            const next = new Continuation(() => dispatch(index + 1));
            try {
              const response = await layer.handle(ctx, next);
              if (!(response instanceof Response))
                throw new TypeError("Middleware must return a Response");
              const downstream = await next.close();
              // An outer layer can still return the saved controller response.
              if (downstream && downstream !== response) revokeUpgrade(request);
              return downstream
                ? transferResponseWork(downstream, response)
                : response;
            } catch (error) {
              const downstream = await next.close();
              revokeUpgrade(request);
              if (downstream) await getResponseWork(downstream);
              throw error;
            }
          }
          for (const item of guards) {
            const guard = item.instance ?? (await scope!.get(item));
            if ((await guard.allows(ctx)) !== true)
              throw HttpException.forbidden();
          }
          if (schemas)
            Object.assign(
              ctx.validated,
              await validateInputs(
                schemas,
                boundedRequest,
                raw,
                bodyRequired,
                maxBodyBytes,
              ),
            );
          const instance =
            controller.instance ?? (await scope!.get(controller));
          if (!controller.instance) Injection.method(instance, action);
          return BufferedResponse.encode(
            await invoke.call(instance, ctx),
            middleware.length === 0 ? request : undefined,
          );
        };
        return scope ? scope.run(() => dispatch(0)) : dispatch(0);
      },
    });
  }
}

function enforceRouteBodyLimit(
  request: Request,
  maxBodyBytes: number,
): Request {
  const size = bufferedSize(request);
  const declared = Number(request.headers.get("content-length"));
  if (
    (size !== undefined && size > maxBodyBytes) ||
    (Number.isSafeInteger(declared) && declared > maxBodyBytes)
  ) {
    throw HttpException.payloadTooLarge({
      code: "PAYLOAD_TOO_LARGE",
      detail: "The request body exceeds the route limit.",
    });
  }
  // Leave native JSON, text and multipart readers intact for admitted bytes.
  if (size !== undefined) return request;
  const body = request.body;
  if (!body) return request;
  const reader = body.getReader();
  const { signal } = request;
  let total = 0;
  let detach = () => {};
  const limited = new ReadableStream<Uint8Array>({
    start(controller) {
      const abort = () => {
        controller.error(signal.reason);
        void reader.cancel(signal.reason).catch(() => undefined);
      };
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      detach = () => signal.removeEventListener("abort", abort);
    },
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (signal.aborted) return;
        if (chunk.done) {
          detach();
          controller.close();
          return;
        }
        total += chunk.value.byteLength;
        if (total > maxBodyBytes) {
          throw HttpException.payloadTooLarge({
            code: "PAYLOAD_TOO_LARGE",
            detail: "The request body exceeds the route limit.",
          });
        }
        controller.enqueue(chunk.value);
      } catch (error) {
        detach();
        controller.error(error);
        void reader.cancel(error).catch(() => undefined);
      }
    },
    cancel(reason) {
      detach();
      return reader.cancel(reason);
    },
  });
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
    body: limited,
  });
}
