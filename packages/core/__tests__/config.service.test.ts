import { describe, expect, it } from "vitest";
import { ConfigService } from "@stele/services/config.service";

describe("ConfigService", () => {
  it("loads defined string values from its source", () => {
    const config = new ConfigService({
      HOST: "localhost",
      EMPTY: "",
      UNDEFINED: undefined,
    });

    expect(config.get("HOST")).toBe("localhost");
    expect(config.get("EMPTY")).toBe("");
    expect(config.get("UNDEFINED")).toBeUndefined();
    expect(config.has("HOST")).toBe(true);
    expect(config.has("UNDEFINED")).toBe(false);
  });

  it("returns defaults and throws for missing required values", () => {
    const config = new ConfigService({});

    expect(config.get("HOST", "0.0.0.0")).toBe("0.0.0.0");
    expect(() => config.getOrThrow("DATABASE_URL")).toThrow(
      'Missing required configuration value "DATABASE_URL"',
    );
  });

  it("parses numeric values", () => {
    const config = new ConfigService({ PORT: "3000", INVALID: "abc" });

    expect(config.getNumber("PORT")).toBe(3000);
    expect(config.getNumber("MISSING", 8080)).toBe(8080);
    expect(config.getNumber("ZERO", 0)).toBe(0);
    expect(() => config.getNumber("INVALID")).toThrow(
      'Configuration value "INVALID" must be a valid number',
    );
  });

  it.each([
    ["true", true],
    ["1", true],
    ["yes", true],
    ["on", true],
    ["false", false],
    ["0", false],
    ["no", false],
    ["off", false],
  ])("parses boolean value %s", (rawValue, expected) => {
    const config = new ConfigService({ ENABLED: rawValue });

    expect(config.getBoolean("ENABLED")).toBe(expected);
  });

  it("returns a false boolean default", () => {
    const config = new ConfigService({});

    expect(config.getBoolean("DISABLED", false)).toBe(false);
  });

  it("rejects invalid boolean values", () => {
    const config = new ConfigService({ ENABLED: "sometimes" });

    expect(() => config.getBoolean("ENABLED")).toThrow(
      'Configuration value "ENABLED" must be a valid boolean',
    );
  });

  it("parses comma-separated lists and returns a defensive default copy", () => {
    const defaults = ["routes.yml"];
    const config = new ConfigService({
      ROUTES: "routes.yml, routes.extra.yml, ",
    });
    const emptyConfig = new ConfigService({});

    expect(config.getList("ROUTES")).toEqual([
      "routes.yml",
      "routes.extra.yml",
    ]);
    expect(emptyConfig.getList("ROUTES", defaults)).toEqual(defaults);
    expect(emptyConfig.getList("ROUTES", defaults)).not.toBe(defaults);
  });
});
