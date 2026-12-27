import { Logger } from "../services/logger/logger";
import { Metrics } from "../services/metrics-registry";
import {
  type CheckedDependencies,
  Controller,
  Guard,
  HttpContext,
  Middleware,
  Module,
  Probe,
  RouteGroup,
  Service,
  Validator,
} from "./components";

/** Two ports can have the same diagnostic name and still be distinct keys. */
export class Token<T> {
  declare private readonly result: T;
  constructor(readonly name: string) {
    if (typeof name !== "string" || !name.trim())
      throw new TypeError("Expected a non-empty token name");
    Object.freeze(this);
  }
}

type Constructor<T> = new (...args: any[]) => T;
export type Dependency<T = unknown> = Token<T> | Constructor<T>;
export type Dependencies<Args extends readonly unknown[]> = {
  readonly [I in keyof Args]: Dependency<Args[I]>;
};

type Result<K> =
  K extends Token<infer T> ? T : K extends Constructor<infer T> ? T : never;
type Inputs<
  Args extends readonly unknown[],
  D extends readonly Dependency[],
> = [] extends Args
  ? [dependencies?: D & CheckedDependencies<NoInfer<D>>]
  : [dependencies: D & CheckedDependencies<NoInfer<D>>];

// Framework classes have their own construction rules and share the same cache.
const reserved = [
  Service,
  Controller,
  Guard,
  Middleware,
  Module,
  Probe,
  RouteGroup,
  Validator,
] as const;
export type FrameworkComponent = InstanceType<(typeof reserved)[number]>;
type ProviderKey<K> = K extends
  Constructor<FrameworkComponent> | typeof HttpContext
  ? never
  : K;
type Scope = "singleton" | "request" | "transient";

type Source =
  | { kind: "value"; instance: unknown }
  | { kind: "bind"; implementation: Constructor<unknown> }
  | { kind: "factory"; create: (...args: any[]) => unknown };

// Exported as a type only from stele-core. Definitions survive application restarts.
export class Provider {
  declare private readonly providerBrand: void;
  readonly dependencies: readonly Dependency[];
  constructor(
    readonly key: Dependency,
    readonly source: Readonly<Source>,
    dependencies: readonly Dependency[] = [],
    readonly scope: Scope = "singleton",
  ) {
    if (
      !(key instanceof Token) &&
      (typeof key !== "function" ||
        !key.prototype ||
        key === HttpContext ||
        (reserved.some((base) => key === base || key.prototype instanceof base) &&
          !(source.kind === "value" && (key === Logger || key === Metrics))))
    )
      throw new TypeError("Expected a token or a plain class as provider key");
    if (source.kind !== "value") {
      const fn = source.kind === "bind" ? source.implementation : source.create;
      if (typeof fn !== "function" || (source.kind === "bind" && !fn.prototype))
        throw new TypeError(
          `${key.name}: invalid ${source.kind} implementation`,
        );
      if (!Array.isArray(dependencies) || fn.length > dependencies.length)
        throw new TypeError(
          `${key.name}: missing dependencies for ${source.kind}`,
        );
    }
    this.dependencies = Object.freeze([...dependencies]);
    Object.freeze(source);
    Object.freeze(this);
  }

  instantiate(args: unknown[]): unknown {
    const source = this.source;
    if (source.kind === "value") return source.instance;
    if (source.kind === "bind") {
      const instance = new source.implementation(...args);
      if (!(instance instanceof source.implementation))
        throw new TypeError(
          `Invalid instance of ${source.implementation.name}`,
        );
      return instance;
    }
    const { create } = source;
    const instance = create(...args);
    if (instance instanceof Promise) {
      // A rejected async factory must not escape as an unhandled rejection.
      void instance.catch(() => {});
      throw new TypeError(`${this.key.name}: factories must be synchronous`);
    }
    return instance;
  }
}

// Scope selection returns a new definition so a provider can be reused by several apps.
export class ScopedProvider extends Provider {
  private withScope(scope: Scope): ScopedProvider {
    return new ScopedProvider(this.key, this.source, this.dependencies, scope);
  }

  /** Shared per application run unless a dependency requires a request. */
  singleton(): ScopedProvider {
    return this.withScope("singleton");
  }

  /** One result per request, created on first use. */
  request(): ScopedProvider {
    return this.withScope("request");
  }

  /** Resolve independently at each injection site. */
  transient(): ScopedProvider {
    return this.withScope("transient");
  }
}

export function bind<
  K extends Dependency,
  C extends Constructor<Result<NoInfer<K>>>,
  const D extends Dependencies<ConstructorParameters<C>>,
>(
  key: K & ProviderKey<K>,
  implementation: C,
  ...[dependencies]: Inputs<ConstructorParameters<C>, D>
): ScopedProvider {
  return new ScopedProvider(
    key,
    { kind: "bind", implementation },
    dependencies,
  );
}

export function value<K extends Dependency>(
  key: K & (K extends typeof Logger | typeof Metrics ? K : ProviderKey<K>),
  instance: Result<NoInfer<K>>,
): Provider {
  return new Provider(key, { kind: "value", instance });
}

type ArgumentsOf<D extends readonly Dependency[]> = {
  -readonly [I in keyof D]: Result<D[I]>;
};

export function factory<
  K extends Dependency,
  const D extends readonly Dependency[] = [],
>(
  key: K & ProviderKey<K>,
  create: (...args: ArgumentsOf<NoInfer<D>>) => Result<NoInfer<K>>,
  dependencies?: D & CheckedDependencies<NoInfer<D>>,
): ScopedProvider {
  return new ScopedProvider(key, { kind: "factory", create }, dependencies);
}
