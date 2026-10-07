import { describe, expect, it } from "vitest";
import { Container } from "../../DI/container";
import { createDefaultModules, resolveRouteFilePaths } from "../module-registry";
import { ConfigService } from "../../services/config.service";

describe("module registry", () => {
  it("does not register application-specific modules or providers by default", () => {
    const container = new Container();
    expect(createDefaultModules({ configService: new ConfigService({}), container })).toEqual([]);
    expect(container.has("redisClient")).toBe(false);
  });

  it("does not implicitly enable application integrations from environment flags", () => {
    const configService = new ConfigService({ SWAGGER_ENABLED: "true" });
    expect(createDefaultModules({ configService, container: new Container() })).toEqual([]);
    expect(resolveRouteFilePaths(configService)).toEqual(["src/conf/routes/routes.yml"]);
  });

  it("uses the default route file when none is configured", () => {
    expect(resolveRouteFilePaths(new ConfigService({}))).toEqual(["src/conf/routes/routes.yml"]);
  });

  it("preserves explicitly configured route files without adding implicit routes", () => {
    expect(resolveRouteFilePaths(new ConfigService({
      ROUTES_FILE: "custom/routes.yml,custom/health.yml,custom/docs.yml",
      SWAGGER_ENABLED: "true",
    }))).toEqual(["custom/routes.yml", "custom/health.yml", "custom/docs.yml"]);
  });

  it("ignores configuration belonging to an integration not registered in the core", () => {
    const configService = new ConfigService({ SWAGGER_ENABLED: "sometimes" });
    expect(createDefaultModules({ configService, container: new Container() })).toEqual([]);
    expect(resolveRouteFilePaths(configService)).toEqual(["src/conf/routes/routes.yml"]);
  });
});
