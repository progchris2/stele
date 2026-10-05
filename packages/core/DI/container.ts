export type Provider<T> = (container: Container) => T | Promise<T>;

export type ProviderOptions = {
  singleton?: boolean;
};

export class Container {
  private readonly providers = new Map<string, Provider<unknown>>();
  private readonly singletons = new Map<string, unknown>();
  private readonly singletonKeys = new Set<string>();

  register<T>(
    key: string,
    provider: Provider<T>,
    options: ProviderOptions = {},
  ) {
    this.providers.set(key, provider as Provider<unknown>);

    if (options.singleton !== false) {
      this.singletonKeys.add(key);
    } else {
      this.singletonKeys.delete(key);
      this.singletons.delete(key);
    }
  }

  has(key: string): boolean {
    return this.providers.has(key) || this.singletons.has(key);
  }

  async resolve<T>(key: string): Promise<T> {
    if (this.singletons.has(key)) {
      return this.singletons.get(key) as T;
    }

    const provider = this.providers.get(key);
    if (!provider) {
      throw new Error(`No provider registered for "${key}"`);
    }

    const value = await provider(this);

    if (this.singletonKeys.has(key)) {
      this.singletons.set(key, value);
    }

    return value as T;
  }
}
