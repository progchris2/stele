import {Service} from "../application/components";

export type ConfigSource = Record<string, string | undefined>;

export class ConfigService extends Service {
  private readonly config = new Map<string, string>();

  constructor(private readonly source: ConfigSource = process.env) {
    super();
    this.loadConfig();
  }

  get(key: string): string | undefined;
  get(key: string, defaultValue: string): string;
  get(key: string, defaultValue?: string): string | undefined {
    return this.config.get(key) ?? defaultValue;
  }

  getOrThrow(key: string): string {
    const value = this.get(key);

    if (!value) {
      throw new Error(`Missing required configuration value "${key}"`);
    }

    return value;
  }

  getNumber(key: string, defaultValue?: number): number {
    const rawValue = this.get(key);

    if (!rawValue) {
      if (defaultValue !== undefined) {
        return defaultValue;
      }

      throw new Error(`Missing required numeric configuration value "${key}"`);
    }

    const value = Number(rawValue);

    if (!Number.isFinite(value)) {
      throw new Error(`Configuration value "${key}" must be a valid number`);
    }

    return value;
  }

  getBoolean(key: string, defaultValue?: boolean): boolean {
    const rawValue = this.get(key);

    if (!rawValue) {
      if (defaultValue !== undefined) {
        return defaultValue;
      }

      throw new Error(`Missing required boolean configuration value "${key}"`);
    }

    const value = rawValue.trim().toLowerCase();

    if (["true", "1", "yes", "on"].includes(value)) {
      return true;
    }

    if (["false", "0", "no", "off"].includes(value)) {
      return false;
    }

    throw new Error(`Configuration value "${key}" must be a valid boolean`);
  }

  getList(key: string, defaultValue: string[] = []): string[] {
    const rawValue = this.get(key);

    if (!rawValue) {
      return [...defaultValue];
    }

    return rawValue
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
  }

  has(key: string): boolean {
    return this.config.has(key);
  }

  private loadConfig(): void {
    for (const [key, value] of Object.entries(this.source)) {
      if (typeof value === "string") {
        this.config.set(key, value);
      }
    }
  }
}
