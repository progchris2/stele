export type ContainerOptions = Readonly<{
  /** Total wait per public root resolve; does not cancel factories or bound dependencies separately. */
  acquisitionTimeoutMs?: number;
  /** Wait per public dispose attempt; actual cleanup retains ownership after timeout. */
  disposeTimeoutMs?: number;
}>;

export class ContainerTimeoutError extends Error {
  constructor(readonly operation: "acquisition" | "disposal", readonly timeoutMs: number) {
    super(`Container ${operation} deadline exceeded after ${timeoutMs} ms`);
    this.name = "ContainerTimeoutError";
  }
}

function validateTimeout(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647)) {
    throw new RangeError(`${name} must be a positive safe integer no greater than 2147483647`);
  }
}

function bounded<T>(work: Promise<T>, milliseconds: number, operation: "acquisition" | "disposal", onTimeout?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout?.();
      reject(new ContainerTimeoutError(operation, milliseconds));
    }, milliseconds);
    // Both handlers remain attached after timeout: late failure is always observed.
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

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
  /** Actual cleanup outcome, without a deadline; undefined when no disposal is retained. */
  readonly pendingDisposal: Promise<void> | undefined;
};

export class Container {
  private readonly entries = new Map<string, Entry>();
  private readonly singletons = new Map<string, Promise<unknown>>();
  private readonly disposers: Array<() => void | Promise<void>> = [];
  private readonly acquisitions = new Set<Promise<unknown>>();
  private disposeOperation: Promise<void> | undefined;
  private disposeWait: Promise<void> | undefined;
  private disposeSettled = false;
  private readonly acquisitionTimeoutMs: number | undefined;
  private readonly disposeTimeoutMs: number | undefined;

  constructor(options: ContainerOptions = {}) {
    validateTimeout(options.acquisitionTimeoutMs, "acquisitionTimeoutMs");
    validateTimeout(options.disposeTimeoutMs, "disposeTimeoutMs");
    this.acquisitionTimeoutMs = options.acquisitionTimeoutMs;
    this.disposeTimeoutMs = options.disposeTimeoutMs;
  }

  /**
   * Actual cleanup/quiescence, not the bounded public wait. After a timeout this
   * remains retained (even once settled) until dispose() reports it and reopens.
   */
  get pendingDisposal(): Promise<void> | undefined {
    return this.disposeOperation;
  }
  private readonly dependencies = new Map<Promise<unknown>, Set<Promise<unknown>>>();

  forServices<Services>(): ServiceContainer<Services> {
    const pending = () => this.pendingDisposal;
    return {
      register: (key, provider, options) =>
        this.register(key, provider as Provider<unknown>, options as ProviderOptions<unknown>),
      resolve: (key) => this.resolve(key),
      has: (key) => this.has(key),
      dispose: () => this.dispose(),
      get pendingDisposal() { return pending(); },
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
    const work = this.resolveWithPath<T>(key, []);
    return this.acquisitionTimeoutMs === undefined
      ? work
      : bounded(work, this.acquisitionTimeoutMs, "acquisition");
  }

  dispose(): Promise<void> {
    if (this.disposeWait) return this.disposeWait;
    if (!this.disposeOperation) {
      this.disposeSettled = false;
      const operation = Promise.resolve().then(() => this.disposeInternal());
      this.disposeOperation = operation;
      operation.then(
        () => { this.disposeSettled = true; },
        () => { this.disposeSettled = true; },
      );
    }
    const operation = this.disposeOperation;
    let timedOut = false;
    const wait = this.disposeTimeoutMs === undefined || this.disposeSettled
      ? operation
      : bounded(operation, this.disposeTimeoutMs, "disposal", () => { timedOut = true; });
    const publicWait = wait.then(
      () => { this.finishDisposal(operation); },
      (error) => {
        // Timeout is a public outcome, never permission to reuse owned resources.
        if (!timedOut) this.finishDisposal(operation);
        else if (this.disposeWait === publicWait) this.disposeWait = undefined;
        throw error;
      },
    );
    this.disposeWait = publicWait;
    return publicWait;
  }

  private finishDisposal(operation: Promise<void>): void {
    if (this.disposeOperation === operation) {
      // Reopening and releasing the shared wait must be one state transition.
      this.disposeWait = undefined;
      this.disposeOperation = undefined;
    }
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