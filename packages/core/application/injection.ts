import { ConfigService } from "../services/config.service";
import {
  Guard,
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

  private readonly instances = new Map<Component<object>, object>();
  private readonly resolving = new Set<Component<object>>();
  readonly services: Service[] = [];
  private readonly overrides = new Map<
    Component<Service>,
    Component<Service>
  >();

  constructor(
    config: ConfigService,
    overrides: readonly ServiceOverride[] = [],
  ) {
    this.instances.set(ConfigService, config);
    for (const binding of overrides) {
      if (!(binding instanceof ServiceOverride))
        throw new TypeError("Expected a ServiceOverride");
      if (this.overrides.has(binding.service))
        throw new Error("Duplicate override for " + binding.service.name);
      this.overrides.set(binding.service, binding.replacement);
    }
  }

  get<T extends object>(
    type: Component<T>,
    base: abstract new (...args: any[]) => T,
  ): T {
    if (typeof type !== "function" || !(type.prototype instanceof base)) {
      throw new TypeError(`Expected a class extending ${base.name}`);
    }
    if (type.prototype instanceof Service) {
      const replacement = this.overrides.get(type as Component<Service>);
      if (replacement) return this.get(replacement as Component<T>, base);
    }
    const cached = this.instances.get(type);
    if (cached) return cached as T;
    if (this.resolving.has(type)) {
      throw new Error(
        "Circular dependency: " +
          [...this.resolving, type].map((t) => t.name).join(" -> "),
      );
    }
    this.resolving.add(type);
    try {
      const deps = type.inject ?? [];
      if (!Array.isArray(deps) || type.length > deps.length) {
        throw new Error(
          `${type.name}: declare constructor dependencies in static inject`,
        );
      }
      const args: Service[] = [];
      for (let i = 0; i < deps.length; i++) {
        const dep = deps[i];
        if (
          !Object.hasOwn(deps, i) ||
          typeof dep !== "function" ||
          !(dep.prototype instanceof Service)
        ) {
          throw new TypeError(
            `${type.name}.inject[${i}]: expected a Service class`,
          );
        }
        args.push(this.get(dep, Service));
      }
      const instance = new type(...args);
      if (!(instance instanceof type))
        throw new TypeError(`Invalid instance of ${type.name}`);
      if (instance instanceof RouteGroup)
        Injection.method(instance, "register");
      if (instance instanceof Middleware) Injection.method(instance, "handle");
      if (instance instanceof Guard) Injection.method(instance, "allows");
      if (instance instanceof Probe) Injection.method(instance, "check");
      if (instance instanceof Service) {
        Injection.method(instance, "start");
        Injection.method(instance, "stop");
      }
      this.instances.set(type, instance);
      if (instance instanceof Service) this.services.push(instance);
      return instance;
    } finally {
      this.resolving.delete(type);
    }
  }
}
