export type Resolver = {
  resolve<T>(key: string): Promise<T>;
  has(key: string): boolean;
};

export type Provider<T> = (resolver: Resolver) => T | Promise<T>;

export type ProviderOptions<T = unknown> = {
  singleton?: boolean | undefined;
  /** Nettoie chaque singleton acquis, même si son provider a été remplacé. */
  dispose?: (instance: T) => void | Promise<void>;
};

type Entry = {
  provider: Provider<unknown>;
  options: ProviderOptions<unknown>;
};

export type TypedResolver<Services> = {
  resolve<Key extends keyof Services & string>(key: Key): Promise<Services[Key]>;
  has(key: keyof Services & string): boolean;
};

export type ServiceContainer<Services> = TypedResolver<Services> & {
  register<Key extends keyof Services & string>(
    key: Key,
    provider: (
      resolver: TypedResolver<Services>,
    ) => NoInfer<Services[Key]> | Promise<NoInfer<Services[Key]>>,
    options?: ProviderOptions<Services[Key]>,
  ): void;
  dispose(): Promise<void>;

};

export class Container {
  private readonly entries = new Map<string, Entry>();
  private readonly singletons = new Map<string, Promise<unknown>>();
  private readonly disposers: Array<() => void | Promise<void>> = [];
  private readonly acquisitions = new Set<Promise<unknown>>();
  private disposeOperation: Promise<void> | undefined;
  private readonly dependencies = new Map<Promise<unknown>, Set<Promise<unknown>>>();

  forServices<Services>(): ServiceContainer<Services> {
    return {
      register: (key, provider, options) =>
        this.register(key, provider as Provider<unknown>, options as ProviderOptions<unknown>),
      resolve: (key) => this.resolve(key),
      has: (key) => this.has(key),
      dispose: () => this.dispose(),
    };
  }

  register<T>(key: string, provider: Provider<T>, options: ProviderOptions<T> = {}): void {
    if (this.disposeOperation) throw new Error("Container is disposing");
    this.entries.set(key, {
      provider: provider as Provider<unknown>,
      options: options as ProviderOptions<unknown>,
    });
    this.singletons.delete(key);
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  resolve<T>(key: string): Promise<T> {
    if (this.disposeOperation) return Promise.reject(new Error("Container is disposing"));
    return this.resolveWithPath<T>(key, []);
  }

  dispose(): Promise<void> {
    if (this.disposeOperation) return this.disposeOperation;
    const operation = Promise.resolve().then(() => this.disposeInternal()).finally(() => {
      this.disposeOperation = undefined;
    });
    this.disposeOperation = operation;
    return operation;
  }

  private async disposeInternal(): Promise<void> {
    // Active factories may introduce further acquisitions through their resolver.
    while (this.acquisitions.size > 0) {
      await Promise.allSettled([...this.acquisitions]);
    }
    const disposers = this.disposers.splice(0).reverse();
    this.singletons.clear();

    const errors: unknown[] = [];
    for (const dispose of disposers) {
      try {
        await dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, "Errors while disposing container");
    }
  }

  private resolveWithPath<T>(key: string, path: readonly string[]): Promise<T> {
    if (path.includes(key)) {
      return Promise.reject(
        new Error(`Circular dependency: ${[...path, key].join(" -> ")}`),
      );
    }

    const entry = this.entries.get(key);
    if (!entry) {
      return Promise.reject(new Error(`No provider registered for "${key}"`));

    }

    const cached = this.singletons.get(key);
    if (cached) return cached as Promise<T>;

    const childPath = [...path, key];
    const resolver: Resolver = {
      resolve: <U>(dep: string) => {
        if (this.disposeOperation && !this.dependencies.has(pending)) {
          return Promise.reject(new Error("Container is disposing"));
        }
        const dependency = this.resolveWithPath<U>(dep, childPath);
        if (this.reaches(dependency, pending)) {
          return Promise.reject(new Error(`Circular dependency: ${[...childPath, dep].join(" -> ")}`));
        }
        this.dependencies.get(pending)?.add(dependency);
        return dependency;
      },
      has: (dep) => this.has(dep),
    };

    const pending = Promise.resolve().then(() => entry.provider(resolver)) as Promise<T>;

    this.dependencies.set(pending, new Set());
    // Transient factories can still acquire container-owned singleton dependencies.
    this.acquisitions.add(pending);
    const singleton = entry.options.singleton !== false;
    if (singleton) {
      this.singletons.set(key, pending);
    }
    pending.then(
      (instance) => {
        this.dependencies.delete(pending);
        this.acquisitions.delete(pending);
        const { dispose } = entry.options;
        if (singleton && dispose) this.disposers.push(() => dispose(instance));
      },
      () => {
        this.dependencies.delete(pending);
        this.acquisitions.delete(pending);
        // Ne pas mettre un échec en cache.
        if (this.singletons.get(key) === pending) this.singletons.delete(key);
      },
    );
    return pending;
  }

  private reaches(from: Promise<unknown>, target: Promise<unknown>): boolean {
    const visited = new Set<Promise<unknown>>();
    const queue = [from];
    while (queue.length > 0) {
      const current = queue.pop()!;
      if (current === target) return true;
      if (visited.has(current)) continue;
      visited.add(current);
      queue.push(...(this.dependencies.get(current) ?? []));
    }
    return false;
  }
}