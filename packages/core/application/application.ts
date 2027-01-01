import {
  createHttpContainer,
  type HttpApplication,
} from "../DI/http-container";
import { CompositeApplicationModule } from "../modules/composite-application-module";
import type { Route } from "../router/definitions";
import { Router as HttpRouter } from "../router/router";
import {
  HttpTransport,
  type HttpTransportOptions,
} from "../transport";
import type { ErrorFormatter, ErrorHook } from "../http/http-error.interceptor";
import { ConfigService } from "../services/config.service";
import {
  Logger,
  InMemoryLoggerAdapter as MemoryLog,
  PinoLoggerAdapter,
  createLogger,
  type LogLevel,
} from "../services/logger";
import { Metrics } from "../services/metrics-registry";
import { booleanProbe, Readiness } from "../services/readiness";
import { withDeadline } from "../services/deadline";
import { BufferedResponse, getResponseWork } from "../http/response-work";
import type { HttpSecurityPolicyOptions } from "../http/security-policy";
import type { RateLimitOptions, RateLimitRule } from "../http/rate-limit";
import type { Provider } from "./providers";
import { Injection, type ServiceOverride } from "./injection";
import { RouteCatalog, type Registration } from "./catalog";
import { GroupRouter } from "./router";
import { OperationDispatcher } from "./operation-dispatch";
import type { TransportDefinition } from "./transport-contract";
import { compileTransports } from "./transport-registry";
import { TransportRuntime } from "./transport-runtime";
import { registerUpgrade } from "./upgrade";
import {
  Module,
  Service,
  RouteGroup,
  Probe,
  type Component,
} from "./components";

export class InMemoryLoggerAdapter extends MemoryLog {
  constructor(level?: LogLevel) {
    super(level);
  }
}

export abstract class QuotaStore extends Service {
  abstract consume(
    client: string,
    rule: RateLimitRule,
  ): number | Promise<number>;
}

export type ApplicationOptions = Readonly<{
  config?: ConfigService;
  overrides?: readonly ServiceOverride[];
  logger?: InMemoryLoggerAdapter | PinoLoggerAdapter;
  health?: boolean;
  probeBudgetMs?: number;
  probeCacheMs?: number;
  startupTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  transport?: HttpTransportOptions;
  /** Additional adapters created for each execution, including memory mode. */
  transports?: readonly TransportDefinition[];
  /** Bind HTTP and metrics on listen() (default true). Does not affect fetch(). */
  httpListen?: boolean;
  formatError?: ErrorFormatter;
  onError?: ErrorHook;
  security?: HttpSecurityPolicyOptions;
  rateLimit?: Omit<RateLimitOptions, "store"> & {
    store?: Component<QuotaStore>;
    excludeHealth?: boolean;
  };
}>;

type Runtime = {
  drain: AbortController;
  catalog: RouteCatalog;
  container: ReturnType<typeof createHttpContainer>;
  resources: CompositeApplicationModule;
  readiness: Readiness;
  kernel: HttpTransport;
  app: HttpApplication;
  transports: TransportRuntime | undefined;
};

function validateListeners(
  definitions: readonly TransportDefinition[],
  http: boolean,
  requestedPort: number,
  configService: ConfigService,
) {
  const metrics = http ? configService.getNumber("METRICS_PORT", 0) : 0;
  if (!Number.isInteger(metrics) || metrics < 0 || metrics > 65535)
    throw new RangeError("Invalid METRICS_PORT");
  if (metrics && metrics === requestedPort)
    throw new Error("HTTP and metrics ports conflict");
  let listener = http;
  for (const { endpoint } of definitions) {
    if (endpoint.kind === "http") {
      if (!http) throw new Error("HTTP transport requires an HTTP server");
      if (!endpoint.upgrade)
        throw new Error("HTTP transport requires an upgrade declaration");
    }
    if (endpoint.kind !== "listener") continue;
    listener = true;
    if (
      endpoint.port &&
      (endpoint.port === requestedPort || endpoint.port === metrics)
    )
      throw new Error(`Conflicting listener port ${endpoint.port}`);
  }
  if (!listener) throw new Error("Expected at least one listener");
}

export abstract class Application extends Module {
  readonly providers: readonly Provider[] = [];
  /** Configuration for selecting providers while initializing a subclass. */
  protected get providerConfig(): ConfigService {
    return this.options.config ?? new ConfigService();
  }
  readonly modules: readonly Component<Module>[] = [];
  private readonly registry = new Metrics();
  get metrics(): string {
    return this.registry.render();
  }
  private runtime: Runtime | undefined;
  private running = false;
  private listening = false;
  private starting: Promise<void> | undefined;
  private acquisition: Promise<void> | undefined;
  private lateStartupFailure: { error: unknown } | undefined;
  private withdrawn: "stop" | "failure" | undefined;
  private readonly memory = new Set<AbortController>();
  private stopping: Promise<void> | undefined;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly options: ApplicationOptions = {}) {
    super();
    if (new.target === Application)
      throw new TypeError("Extend Application to define an application");
    if (
      options.httpListen !== undefined &&
      typeof options.httpListen !== "boolean"
    )
      throw new TypeError("Expected a boolean httpListen");
    if (
      options.config !== undefined &&
      !(options.config instanceof ConfigService)
    )
      throw new TypeError("Expected ConfigService");
    if (
      options.logger !== undefined &&
      !(
        options.logger instanceof InMemoryLoggerAdapter ||
        options.logger instanceof PinoLoggerAdapter
      )
    ) {
      throw new TypeError("Expected a logger adapter class instance");
    }
    for (const [name, value] of [
      ["startupTimeoutMs", options.startupTimeoutMs],
      ["shutdownTimeoutMs", options.shutdownTimeoutMs],
      ["probeBudgetMs", options.probeBudgetMs],
      ["probeCacheMs", options.probeCacheMs],
    ] as const) {
      if (
        value !== undefined &&
        (!Number.isSafeInteger(value) ||
          value < (name === "probeCacheMs" ? 0 : 1) ||
          value > 2147483647)
      ) {
        throw new RangeError(`Invalid ${name}`);
      }
    }
  }

  get port(): number | undefined {
    return this.runtime?.kernel.port;
  }
  hasPendingWork(): boolean {
    return (
      !!this.acquisition ||
      !!this.runtime?.readiness.work.length ||
      this.inFlight.size > 0 ||
      !!this.runtime?.kernel.hasPendingWork() ||
      !!this.runtime?.transports?.hasPendingWork() ||
      !!this.runtime?.resources.hasPendingCleanup()
    );
  }

  protected acceptsTraffic(): boolean {
    return true;
  }
  private accepting(): boolean {
    return this.running && (this.runtime?.transports?.accepting() ?? true);
  }
  async ready(): Promise<boolean> {
    return this.runtime?.readiness.check() ?? false;
  }

  /** Start in memory, without binding a socket. */
  start(): Promise<void> {
    return this.open(false);
  }

  listen(port?: number): Promise<void> {
    if (port !== undefined && this.options.httpListen === false)
      return Promise.reject(
        new Error("Cannot specify an HTTP port with httpListen disabled"),
      );
    return this.open(true, port);
  }

  private open(listen: boolean, port?: number): Promise<void> {
    if (this.stopping) return this.stopping.then(() => this.open(listen, port));
    if (this.starting || this.running) {
      if (listen !== this.listening)
        return Promise.reject(
          new Error("Stop the application before changing mode"),
        );
      return this.starting ?? Promise.resolve();
    }
    if (this.runtime)
      return Promise.reject(
        new Error("Previous shutdown requires a successful stop retry"),
      );
    this.listening = listen;
    this.withdrawn = undefined;
    this.lateStartupFailure = undefined;
    const cancelled = new Error("Application startup withdrawn");
    const failure = Promise.withResolvers<never>();
    let earlyFailure: Error | undefined;
    const fail = (error: Error) => {
      if (earlyFailure) return;
      earlyFailure = error;
      this.withdrawn ??= "failure";
      failure.reject(error);
      this.runtime?.drain.abort(error);
    };
    const timer = setTimeout(
      () => fail(new Error("Application startup deadline exceeded")),
      this.options.startupTimeoutMs ?? 30_000,
    );
    // The acquisition remains owned until rollback finishes, even if the
    // service settles after the caller's deadline.
    this.acquisition = Promise.resolve()
      .then(async () => {
        if (this.withdrawn) return;
        const runtime = (this.runtime = await this.build(listen, port, fail));
        const check = () => {
          if (this.withdrawn) throw cancelled;
        };
        let opening = false;
        try {
          check();
          await runtime.resources.start(check);
          check();
          if (runtime.transports) {
            opening = true;
            await runtime.transports.open(listen ? "network" : "memory");
            opening = false;
            check();
          }
          if (listen && this.options.httpListen !== false)
            await runtime.kernel.start();
          check();
          runtime.transports?.activate();
          this.running = true;
        } catch (error) {
          // A failed open has already attempted reverse cleanup. Retain the
          // graph if an adapter still needs it until a stop retry.
          runtime.drain.abort();
          if (opening && runtime.transports?.hasPendingWork()) throw error;
          try {
            await this.release(runtime);
          } catch (rollback) {
            throw new AggregateError(
              [error, rollback],
              "Application startup and rollback failed",
              { cause: rollback },
            );
          }
          // TransportRuntime propagates the drain reason when open finishes
          // after stop(). An adapter's own AbortError is still a failure.
          const stoppedDuringOpen =
            opening &&
            this.withdrawn === "stop" &&
            error === runtime.drain.signal.reason;
          if (error !== cancelled && !stoppedDuringOpen) throw error;
        }
      })
      .catch((error: unknown) => {
        if (!earlyFailure) throw error;
        // start() already rejected. Keep any additional failure for stop(),
        // even if rollback disposed the runtime before stop() is called.
        if (error !== earlyFailure) this.lateStartupFailure = { error };
      })
      .finally(() => {
        clearTimeout(timer);
        this.acquisition = undefined;
        this.starting = undefined;
      });
    this.starting = Promise.race([this.acquisition, failure.promise]);
    return this.starting;
  }

  /** Compile metadata without starting services, running probes or binding sockets. */
  async inspect(): Promise<RouteCatalog> {
    if (this.runtime) return this.runtime.catalog;
    return withDeadline(
      async () => (await this.compile()).catalog,
      this.options.startupTimeoutMs ?? 30_000,
    );
  }

  private async compile() {
    Injection.method(this, "acceptsTraffic");
    const entries: Registration[] = [];
    const configService = this.options.config ?? new ConfigService();
    const logger = this.options.logger
      ? new Logger(this.options.logger)
      : createLogger(configService);
    const graph = new Injection(
      configService,
      this.options.overrides,
      this.providers,
      { logger, metrics: this.registry },
    );
    const drain = new AbortController();
    const serverMaxBodyBytes =
      this.options.transport?.maxRequestBodyBytes ??
      configService.getNumber("MAX_REQUEST_BODY_BYTES", 16_384);
    const routes: Route[] = [];
    const probes: Probe[] = [];
    const modules: Module[] = [
      this,
      ...this.modules.map((type) => graph.get(type, Module)),
    ];
    for (const module of modules) {
      if (module !== this && module instanceof Application)
        throw new TypeError("Expected a Module, received an Application");
      GroupRouter.validateScope(graph, module);
      for (const type of module.services) graph.prepare(type, Service);
      for (const type of module.probes) probes.push(graph.get(type, Probe));
      for (const type of module.groups) {
        const group = graph.get(type, RouteGroup);
        const scopes = module === this ? [this, group] : [this, module, group];
        const router = new GroupRouter(
          graph,
          routes,
          entries,
          scopes,
          group.prefix,
          drain.signal,
          serverMaxBodyBytes,
        );
        try {
          await group.register(router);
        } finally {
          router.close();
        }
      }
    }
    const readiness = new Readiness(
      probes.map((probe) => booleanProbe(() => probe.check())),
      this.options.probeBudgetMs,
      this.options.probeCacheMs,
      () => !drain.signal.aborted && this.accepting() && this.acceptsTraffic(),
    );
    if (this.options.health !== false) {
      for (const action of ["live", "ready"] as const) {
        const path = "/health/" + action;
        routes.push({ method: "GET", path, handle: readiness[action] });
        entries.push({
          info: Object.freeze({
            method: "GET",
            path,
            controller: "Readiness",
            action,
            middleware: Object.freeze([]),
            guards: Object.freeze([]),
            validated: Object.freeze([]),
          }),
          docs: {
            tags: ["Health"],
            responses:
              action === "live"
                ? { 200: "Live" }
                : { 200: "Ready", 503: "Unavailable" },
          },
        });
      }
    }
    for (const route of routes) {
      if (
        route.maxBodyBytes !== undefined &&
        route.maxBodyBytes > serverMaxBodyBytes
      ) {
        throw new RangeError(
          `Route ${route.method} ${route.path} maxBodyBytes (${route.maxBodyBytes}) exceeds server limit (${serverMaxBodyBytes})`,
        );
      }
    }
    const router = new HttpRouter(routes);
    const registry = compileTransports(this.options.transports ?? [], router);
    // Reserve against the complete HTTP surface, then install private routes
    // without adding handshakes to inspection or OpenAPI.
    for (const { endpoint } of registry.definitions) {
      if (endpoint.kind !== "http" || !endpoint.upgrade) continue;
      const internal: Route[] = [];
      const group = new GroupRouter(
        graph, internal, [], [this], "", drain.signal, serverMaxBodyBytes,
      );
      registerUpgrade(group, endpoint.path, endpoint.upgrade);
      group.close();
      for (const route of internal)
        router.addRoute(route.method, route.path, route.handle);
    }
    const dispatchers = new Map(
      registry.definitions.map((definition) => [
        definition.name,
        new OperationDispatcher(definition, graph, this.registry),
      ]),
    );
    return {
      configService,
      logger,
      drain,
      graph,
      readiness,
      router,
      registry,
      dispatchers,
      catalog: new RouteCatalog(entries),
    };
  }

  private async build(
    listen: boolean,
    port: number | undefined,
    fail: (error: Error) => void,
  ): Promise<Runtime> {
    const {
      configService,
      logger,
      drain,
      graph,
      readiness,
      router,
      catalog,
      registry,
      dispatchers,
    } = await this.compile();
    const http = this.options.httpListen !== false;
    const requestedPort = http
      ? (port ?? configService.getNumber("PORT", 4444))
      : 0;
    if (
      !Number.isInteger(requestedPort) ||
      requestedPort < 0 ||
      requestedPort > 65535
    )
      throw new RangeError("Invalid HTTP port");
    if (listen)
      validateListeners(registry.definitions, http, requestedPort, configService);
    const container = createHttpContainer({
      configService,
      problemDetails: true,
      logger,
      ...(this.options.formatError
        ? { formatError: this.options.formatError }
        : {}),
      ...(this.options.onError ? { onError: this.options.onError } : {}),
      ...(this.options.security
        ? { httpSecurityPolicyOptions: this.options.security }
        : {}),
    });
    container.register("router", () => router);
    try {
      const app = await container.resolve<HttpApplication>("app");
      const { store, excludeHealth, ...rule } = this.options.rateLimit ?? {};
      const quotaStore =
        store === undefined ? undefined : graph.get(store, QuotaStore);
      if (quotaStore) Injection.method(quotaStore, "consume");
      const rateLimit = this.options.rateLimit && {
        ...rule,
        limit: this.options.rateLimit.limit,
        windowMs: this.options.rateLimit.windowMs,
        ...(quotaStore ? { store: quotaStore } : {}),
      };
      const transports = registry.definitions.length
        ? new TransportRuntime(registry, dispatchers, drain.signal, (error) => {
            if (this.runtime?.drain !== drain || this.withdrawn) return;
            if (!this.running) return fail(error);
            void this.stop().catch(() => undefined);
            logger.error("Required transport failed, stopping application");
          })
        : undefined;
      const kernel = new HttpTransport(
        {
          ...(this.options.transport ?? {}),
          metrics: this.registry,
          port: requestedPort,
          ...(rateLimit ? { rateLimit } : {}),
          excludeHealth:
            this.options.health !== false && excludeHealth === true,
          ...(this.options.shutdownTimeoutMs !== undefined
            ? { shutdownTimeoutMs: this.options.shutdownTimeoutMs }
            : {}),
        },
        () => container,
        () => !drain.signal.aborted && this.accepting(),
        transports &&
          registry.definitions.some(
            ({ endpoint }) => endpoint.kind === "http" && endpoint.upgrade,
          )
          ? (path) => transports.upgradeFor(path)
          : undefined,
      );
      const resources = new CompositeApplicationModule([
        {
          name: "application",
          getResources: () =>
            graph.services.map((service) => ({
              name: service.constructor.name,
              start: () => service.start(),
              stop: () => service.stop(),
            })),
          getRouteHandlers: async () => ({}),
        },
      ]);
      return {
        container,
        resources,
        readiness,
        kernel,
        app,
        catalog,
        drain,
        transports,
      };
    } catch (error) {
      await container.dispose();
      throw error;
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.runtime || !this.accepting() || this.stopping)
      throw new Error("Application is not running");
    const abort = new AbortController();
    // Bun tees the body on an implicit copy. Keep a single owner so a
    // cancelled read reaches the original stream, even if it is stalled.
    const input = new Request(request, {
      body: request.body,
      signal: AbortSignal.any([request.signal, abort.signal]),
    });
    this.memory.add(abort);
    const response = this.runtime.app.fetch(input);
    const work = response.then(
      (value) =>
        BufferedResponse.release(input, value) ? undefined : getResponseWork(value),
      () => undefined,
    );
    this.inFlight.add(work);
    void work.then(() => {
      this.inFlight.delete(work);
      this.memory.delete(abort);
    });
    return response;
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.running = false;
    this.withdrawn ??= "stop";
    const starting = this.acquisition;
    const deadline = this.shutdownDeadline();
    this.stopping = Promise.resolve()
      .then(async () => {
        if (starting)
          await withDeadline(
            () => starting.catch(() => undefined),
            Math.max(0, deadline - performance.now()),
          );
        const late = this.lateStartupFailure;
        this.lateStartupFailure = undefined;
        if (this.runtime)
          await this.release(this.runtime, deadline, late ? [late.error] : []);
        else if (late) throw late.error;
      })
      .finally(() => {
        this.stopping = undefined;
      });
    this.runtime?.drain.abort();
    return this.stopping;
  }

  private shutdownDeadline() {
    return performance.now() + (this.options.shutdownTimeoutMs ?? 10_000);
  }

  private async release(
    runtime: Runtime,
    deadline = this.shutdownDeadline(),
    errors: unknown[] = [],
  ) {
    runtime.drain.abort();
    // Drain all channels concurrently. Only forced socket teardown has its
    // own safety window beyond the common deadline.
    const drains = [runtime.kernel.stop(deadline)];
    if (runtime.transports) drains.push(runtime.transports.close(deadline));
    const pending = [...this.inFlight, ...runtime.readiness.work];
    if (pending.length)
      drains.push(
        withDeadline(
          async () => {
            await Promise.all(pending);
          },
          Math.max(0, deadline - performance.now()),
        ).catch((error) => {
          for (const controller of this.memory) controller.abort(error);
          throw error;
        }),
      );
    for (const result of await Promise.allSettled(drains))
      if (result.status === "rejected") errors.push(result.reason);
    if (runtime.kernel.hasPendingWork() !== false)
      throw new AggregateError(errors, "HTTP drain incomplete", {
        cause: errors[0],
      });
    if (
      runtime.transports?.hasPendingWork() ||
      this.inFlight.size ||
      runtime.readiness.work.length
    )
      throw new AggregateError(errors, "Application work still pending", {
        cause: errors[0],
      });
    try {
      await runtime.resources.stop();
    } catch (error) {
      errors.push(error);
    }
    if (runtime.resources.hasPendingCleanup())
      throw new AggregateError(errors, "Module cleanup incomplete");
    try {
      await runtime.container.dispose();
    } catch (error) {
      errors.push(error);
    }
    this.runtime = undefined;
    if (errors.length)
      throw new AggregateError(errors, "Failed to stop application");
  }
}
