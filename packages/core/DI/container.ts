export type Resolver = {
  resolve<T>(key: string): Promise<T>;
  has(key: string): boolean;
};

export type Provider<T> = (resolver: Resolver) => T | Promise<T>;

export type ProviderOptions<T = unknown> = {
  singleton?: boolean | undefined;
  /** Appelé par container.dispose(), uniquement pour les singletons déjà créés. */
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
    return this.resolveWithPath<T>(key, []);
  }

  async dispose(): Promise<void> {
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
      resolve: <U>(dep: string) => this.resolveWithPath<U>(dep, childPath),
      has: (dep) => this.has(dep),
    };

    const pending = Promise.resolve().then(() => entry.provider(resolver)) as Promise<T>;

    if (entry.options.singleton === false) return pending;

    this.singletons.set(key, pending);
    pending.then(
      (instance) => {
        // Ignorer si le provider a été ré-enregistré entre-temps.
        if (this.singletons.get(key) !== pending) return;
        const { dispose } = entry.options;
        if (dispose) this.disposers.push(() => dispose(instance));
      },
      () => {
        // Ne pas mettre un échec en cache.
        if (this.singletons.get(key) === pending) this.singletons.delete(key);
      },
    );
    return pending;
  }
}