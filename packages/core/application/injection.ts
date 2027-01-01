import {
  BufferedResponse,
  getResponseWork,
  trackResponseWork,
} from "../http/response-work";
import { Provider, Token, type Dependency } from "./providers";
import { ConfigService } from "../services/config.service";
import { Logger } from "../services/logger";
import { Metrics } from "../services/metrics-registry";
import {
  Guard,
  HttpContext,
  Middleware,
  Probe,
  RouteGroup,
  Service,
  type Component,
} from "./components";

export class ServiceOverride<T extends Service = Service> {
  declare private readonly bindingBrand: void;
  constructor(
    readonly service: Component<T>,
    readonly replacement: Component<NoInfer<T>>,
  ) {
    if (
      typeof service !== "function" ||
      !(service.prototype instanceof Service) ||
      Object.is(service, ConfigService) ||
      typeof replacement !== "function" ||
      !(replacement.prototype instanceof service)
    ) {
      throw new TypeError("Expected a Service and a subclass replacement");
    }
    Object.freeze(this);
  }
}

// The plan is compiled once. Request affinity and caching are independent:
// a transient that reads HttpContext still creates one instance per injection.
type Plan<T = unknown> = {
  request: boolean;
  requiresHttpContext: boolean;
  read(owner: Resolution): T;
};

export type RouteBinding<T> = {
  type: Component<T>;
  plan: Plan<T>;
  instance: T | undefined;
};

class Resolution {
  private readonly cache = new Map<Dependency, unknown>();
  readonly services: Service[] = [];
  readonly managed = new Set<Service>();

  constructor(
    readonly borrowed: ReadonlySet<Service>,
    readonly context?: HttpContext,
    private readonly singletons?: ReadonlySet<Service>,
  ) {}

  cached<T>(key: Dependency, create: (owner: Resolution) => T): T {
    if (!this.cache.has(key)) this.cache.set(key, create(this));
    return this.cache.get(key) as T;
  }

  own<T>(instance: T): T {
    if (
      instance instanceof Service &&
      !this.borrowed.has(instance) &&
      !this.singletons?.has(instance) &&
      !this.managed.has(instance)
    ) {
      Injection.method(instance, "start");
      Injection.method(instance, "stop");
      this.managed.add(instance);
      this.services.push(instance);
    }
    return instance;
  }
}

// Acquire dependencies only when their consumer is reached.
class ScopedResolution extends Resolution {
  protected started = 0;

  async get<T>(binding: RouteBinding<T>): Promise<T> {
    const instance = binding.plan.read(this);
    // Include a service in rollback even if its own start() rejects.
    while (this.started < this.services.length)
      await this.services[this.started++]!.start();
    return instance;
  }

  protected async stop() {
    const errors: unknown[] = [];
    while (this.started) {
      try {
        await this.services[--this.started]!.stop();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(
        errors,
        this.context
          ? "Failed to stop request services"
          : "Failed to stop operation services",
      );
  }

  protected async rollback(error: unknown): Promise<never> {
    try {
      await this.stop();
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        this.context
          ? "Request and cleanup failed"
          : "Operation and cleanup failed",
        { cause: cleanup },
      );
    }
    throw error;
  }
}

export class OperationScope extends ScopedResolution {
  async run<T>(work: () => Promise<T>): Promise<T> {
    let result: T;
    try {
      result = await work();
    } catch (error) {
      return this.rollback(error);
    }
    if (this.started) await this.stop();
    return result;
  }
}

export class RequestScope extends ScopedResolution {
  async run(dispatch: () => Promise<Response>): Promise<Response> {
    let response: Response;
    try {
      response = await dispatch();
    } catch (error) {
      return this.rollback(error);
    }
    if (!this.started) return response;
    const pending = BufferedResponse.owns(this.context!.request, response)
      ? undefined
      : getResponseWork(response);
    if (pending)
      return trackResponseWork(
        response,
        pending.then(() => this.stop()),
      );
    await this.stop();
    return response;
  }
}

// Graphs are scoped to one application run. Insertion order is dependency order.
export class Injection {
  // Avoid accepting callback fields or executing a getter while inspecting a component.
  static method(instance: object, name: string) {
    if (typeof name !== "string" || name === "constructor")
      throw new TypeError("Expected a method name");
    if (!Object.hasOwn(instance, name)) {
      for (
        let proto = Object.getPrototypeOf(instance);
        proto && proto !== Object.prototype;
        proto = Object.getPrototypeOf(proto)
      ) {
        const property = Object.getOwnPropertyDescriptor(proto, name);
        if (!property) continue;
        if (typeof property.value === "function") return property.value;
        break;
      }
    }
    throw new TypeError(
      `Unknown class method ${instance.constructor.name}.${name}`,
    );
  }

  private readonly borrowed = new Set<Service>();
  private readonly run = new Resolution(this.borrowed);
  private readonly providers = new Map<Dependency, Provider>();
  private readonly plans = new Map<Dependency, Plan>();
  private readonly compiling = new Set<Dependency>();
  private readonly overrides = new Map<
    Component<Service>,
    Component<Service>
  >();

  get services(): readonly Service[] {
    return this.run.services;
  }

  request(ctx: HttpContext): RequestScope {
    return new RequestScope(this.borrowed, ctx, this.run.managed);
  }

  operation(): OperationScope {
    return new OperationScope(this.borrowed, undefined, this.run.managed);
  }

  constructor(
    config: ConfigService,
    overrides: readonly ServiceOverride[] = [],
    providers: readonly Provider[] = [],
    defaults: { logger?: Logger; metrics?: Metrics } = {},
  ) {
    this.borrowed.add(config);
    this.plans.set(ConfigService, {
      request: false,
      requiresHttpContext: false,
      read: () => config,
    });
    this.plans.set(HttpContext, {
      request: true,
      requiresHttpContext: true,
      read: (owner) => owner.context!,
    });
    for (const binding of overrides) {
      if (!(binding instanceof ServiceOverride))
        throw new TypeError("Expected a ServiceOverride");
      if (this.overrides.has(binding.service))
        throw new Error("Duplicate override for " + binding.service.name);
      this.overrides.set(binding.service, binding.replacement);
    }
    for (const provider of providers) {
      if (!(provider instanceof Provider))
        throw new TypeError("Expected a provider");
      if (this.providers.has(provider.key))
        throw new Error("Duplicate provider for " + provider.key.name);
      if ((provider.key === Logger && this.overrides.has(Logger)) ||
          (provider.key === Metrics && this.overrides.has(Metrics)))
        throw new TypeError("Duplicate override for " + provider.key.name);
      this.providers.set(provider.key, provider);
      if (
        provider.source.kind === "value" &&
        provider.source.instance instanceof Service
      )
        this.borrowed.add(provider.source.instance);
    }
    if (defaults.logger && !this.providers.has(Logger) && !this.overrides.has(Logger)) {
      this.plans.set(Logger, {
        request: false,
        requiresHttpContext: false,
        read: () => defaults.logger!,
      });
    }
    if (defaults.metrics && !this.providers.has(Metrics) && !this.overrides.has(Metrics)) {
      this.plans.set(Metrics, {
        request: false,
        requiresHttpContext: false,
        read: () => defaults.metrics!,
      });
    }
    for (const key of this.providers.keys()) this.compile(key);
  }

  private dependency(
    name: string,
    deps: readonly Dependency[],
    index: number,
  ): Plan {
    const key = deps[index];
    if (
      !Object.hasOwn(deps, index) ||
      !(key instanceof Token || (typeof key === "function" && key.prototype))
    )
      throw new TypeError(
        `${name}[${index}]: expected a Service class, registered class or token`,
      );
    if (this.providers.has(key) || this.plans.has(key))
      return this.compile(key);
    if (typeof key === "function" && key.prototype instanceof Service)
      return this.component(key as Component<Service>, Service);
    throw new Error(`${name}[${index}]: missing provider for ${key.name}`);
  }

  private compile(key: Dependency): Plan {
    const existing = this.plans.get(key);
    if (existing) return existing;
    if (this.compiling.has(key))
      throw new Error(
        "Circular dependency: " +
          [...this.compiling, key].map((k) => k.name).join(" -> "),
      );
    this.compiling.add(key);
    try {
      const provider = this.providers.get(key);
      const type = key as Component<object>;
      const deps = provider ? provider.dependencies : (type.inject ?? []);
      if (!Array.isArray(deps) || (!provider && type.length > deps.length))
        throw new Error(
          `${type.name}: declare constructor dependencies in static inject`,
        );
      const name = provider ? key.name : type.name + ".inject";
      const inputs: Plan[] = [];
      for (let i = 0; i < deps.length; i++)
        inputs.push(this.dependency(name, deps, i));

      const request =
        provider?.scope === "request" || inputs.some((input) => input.request);
      const requiresHttpContext = inputs.some(
        (input) => input.requiresHttpContext,
      );
      const create = (owner: Resolution) => {
        const args = inputs.map((input) => input.read(owner));
        return owner.own(
          provider ? provider.instantiate(args) : this.construct(type, args),
        );
      };
      if (request && !provider) {
        // Check prototype contracts at registration without constructing a fake context.
        if (type.prototype instanceof Middleware)
          Injection.method(Object.create(type.prototype), "handle");
        if (type.prototype instanceof Guard)
          Injection.method(Object.create(type.prototype), "allows");
      }
      let read: Plan["read"];
      if (provider?.scope === "transient") read = create;
      else if (request) read = (owner) => owner.cached(key, create);
      else {
        const instance = create(this.run);
        read = () => instance;
      }
      const plan = { request, requiresHttpContext, read };
      this.plans.set(key, plan);
      return plan;
    } finally {
      this.compiling.delete(key);
    }
  }

  private construct(type: Component<object>, args: unknown[]) {
    const instance = new type(...args);
    if (!(instance instanceof type))
      throw new TypeError(`Invalid instance of ${type.name}`);
    if (instance instanceof RouteGroup) Injection.method(instance, "register");
    if (instance instanceof Middleware) Injection.method(instance, "handle");
    if (instance instanceof Guard) Injection.method(instance, "allows");
    if (instance instanceof Probe) Injection.method(instance, "check");
    return instance;
  }

  private component<Base extends object, T extends Base>(
    type: Component<T>,
    base: abstract new (...args: any[]) => Base,
  ): Plan<T> {
    if (typeof type !== "function" || !(type.prototype instanceof base))
      throw new TypeError(`Expected a class extending ${base.name}`);
    if (type.prototype instanceof Service) {
      const replacement = this.overrides.get(type as Component<Service>);
      if (replacement) return this.component(replacement as Component<T>, base);
    }
    return this.compile(type) as Plan<T>;
  }

  prepare<Base extends object, T extends Base>(
    type: Component<T>,
    base: abstract new (...args: any[]) => Base,
  ): RouteBinding<T> {
    const plan = this.component(type, base);
    return {
      type,
      plan,
      instance: plan.request ? undefined : plan.read(this.run),
    };
  }

  prepareOperation<T extends Service>(type: Component<T>): RouteBinding<T> {
    const binding = this.prepare(type, Service);
    if (binding.plan.requiresHttpContext)
      throw new Error(
        `${type.name} requires HttpContext and cannot handle operations`,
      );
    return binding;
  }

  get<T extends object>(
    type: Component<T>,
    base: abstract new (...args: any[]) => T,
  ): T {
    const plan = this.component(type, base);
    if (plan.request)
      throw new Error(
        `${type.name} requires request scope but is needed at startup`,
      );
    return plan.read(this.run);
  }
}
