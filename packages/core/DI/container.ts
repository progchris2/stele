export type Provider<T> = (container: Container) => T | Promise<T>;

export type ProviderOptions = {
  singleton?: boolean;
};

type Registration = Readonly<{
  provider: Provider<unknown>;
  singleton: boolean;
}>;

type SingletonEntry = Readonly<{
  registration: Registration;
  value: unknown;
}>;

type PendingEntry = Readonly<{
  registration: Registration;
  promise: Promise<unknown>;
}>;

export class Container {
  private readonly providers = new Map<string, Registration>();
  private readonly singletons = new Map<string, SingletonEntry>();
  private readonly pendingSingletons = new Map<string, PendingEntry>();

  register<T>(
    key: string,
    provider: Provider<T>,
    options: ProviderOptions = {},
  ): void {
    const registration: Registration = {
      provider: provider as Provider<unknown>,
      singleton: options.singleton !== false,
    };

    this.providers.set(key, registration);
    this.singletons.delete(key);
    this.pendingSingletons.delete(key);
  }

  has(key: string): boolean {
    return this.providers.has(key);
  }

  async resolve<T>(key: string): Promise<T> {
    const registration = this.providers.get(key);
    if (!registration) {
      throw new Error(`No provider registered for "${key}"`);
    }

    if (!registration.singleton) {
      return (await registration.provider(this)) as T;
    }

    const singleton = this.singletons.get(key);
    if (singleton?.registration === registration) {
      return singleton.value as T;
    }

    const pending = this.pendingSingletons.get(key);
    if (pending?.registration === registration) {
      return (await pending.promise) as T;
    }

    const promise = Promise.resolve().then(() => registration.provider(this));
    const pendingEntry: PendingEntry = { registration, promise };
    this.pendingSingletons.set(key, pendingEntry);

    try {
      const value = await promise;
      if (this.providers.get(key) === registration) {
        this.singletons.set(key, { registration, value });
      }
      return value as T;
    } finally {
      if (this.pendingSingletons.get(key) === pendingEntry) {
        this.pendingSingletons.delete(key);
      }
    }
  }
}
