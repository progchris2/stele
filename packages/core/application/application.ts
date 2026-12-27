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
};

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
  private withdrawn = false;
  private readonly memory = new Set<AbortController>();
  private stopping: Promise<void> | undefined;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly options: ApplicationOptions = {}) {
    super();
    if (new.target === Application)
      throw new TypeError("Extend Application to define an application");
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
      !!this.runtime?.resources.hasPendingCleanup()
    );
  }

  protected acceptsTraffic(): boolean {
    return true;
  }
  async ready(): Promise<boolean> {
    return this.runtime?.readiness.check() ?? false;
  }

  /** Start in memory, without binding a socket. */
  start(): Promise<void> {
    return this.open(false);
  }

  listen(port?: number): Promise<void> {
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
    this.withdrawn = false;
    const cancelled = new Error("Application startup withdrawn");
    let timer: ReturnType<typeof setTimeout>;
    const expiry = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.withdrawn = true;
        reject(new Error("Application startup deadline exceeded"));
      }, this.options.startupTimeoutMs ?? 30_000);
    });
    // The acquisition remains owned until rollback finishes, even if the
    // service settles after the caller's deadline.
    this.acquisition = Promise.resolve()
      .then(async () => {
        if (this.withdrawn) return;
        const runtime = (this.runtime = await this.build(port));
        const check = () => {
          if (this.withdrawn) throw cancelled;
        };
        try {
          await runtime.resources.start(check);
          check();
          if (listen) await runtime.kernel.start();
          check();
          this.running = true;
        } catch (error) {
          try {
            await this.release(runtime);
          } catch (rollback) {
            throw new AggregateError(
              [error, rollback],
              "Application startup and rollback failed",
              { cause: rollback },
            );
          }
          if (error !== cancelled) throw error;
        }
      })
      .finally(() => {
        clearTimeout(timer);
        this.acquisition = undefined;
        this.starting = undefined;
      });
    this.starting = Promise.race([this.acquisition, expiry]);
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
      () => this.running && this.acceptsTraffic(),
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
    return {
      configService,
      logger,
      drain,
      graph,
      readiness,
      router: new HttpRouter(routes),
      catalog: new RouteCatalog(entries),
    };
  }

  private async build(port?: number): Promise<Runtime> {
    const { configService, logger, drain, graph, readiness, router, catalog } =
      await this.compile();
    const requestedPort = port ?? configService.getNumber("PORT", 4444);
    if (
      !Number.isInteger(requestedPort) ||
      requestedPort < 0 ||
      requestedPort > 65535
    )
      throw new RangeError("Invalid HTTP port");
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
      return { container, resources, readiness, kernel, app, catalog, drain };
    } catch (error) {
      await container.dispose();
      throw error;
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.runtime || !this.running || this.stopping)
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
    this.withdrawn = true;
    const starting = this.acquisition;
    this.stopping = Promise.resolve()
      .then(async () => {
        if (starting)
          await withDeadline(
            () => starting.catch(() => undefined),
            this.options.shutdownTimeoutMs ?? 10_000,
          );
        if (this.runtime) await this.release(this.runtime);
      })
      .finally(() => {
        this.stopping = undefined;
      });
    this.runtime?.drain.abort();
    return this.stopping;
  }

  private async release(runtime: Runtime) {
    runtime.drain.abort();
    const errors: unknown[] = [];
    try {
      await runtime.kernel.stop();
    } catch (error) {
      errors.push(error);
      if (runtime.kernel.hasPendingWork() !== false)
        throw new AggregateError(errors, "HTTP drain incomplete", {
          cause: error,
        });
    }
    const pending = [...this.inFlight, ...runtime.readiness.work];
    if (pending.length) {
      try {
        await withDeadline(
          () => Promise.all(pending),
          this.options.shutdownTimeoutMs ?? 10_000,
        );
      } catch (error) {
        for (const controller of this.memory) controller.abort(error);
        throw new AggregateError(
          [...errors, error],
          "Application work still pending",
          { cause: error },
        );
      }
    }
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
