import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { preProcessFile } from "typescript";
import {
  Application,
  Controller,
  Guard,
  HttpContext,
  Middleware,
  Module,
  Next,
  Probe,
  RouteGroup,
  Router,
  Service,
  STELE_EXTENSION_API_VERSION,
  Token,
  assertCoreCompatibility,
  isCompatibleCoreVersion,
  value,
  type Inject,
} from "../index";

const packagesRoot = join(import.meta.dirname ?? import.meta.dir, "..", "..");

async function listTsFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = await Promise.all(
    entries.map((entry) => {
      const fullPath = join(dir, entry.name);
      return entry.isDirectory()
        ? listTsFiles(fullPath)
        : Promise.resolve(entry.name.endsWith(".ts") ? [fullPath] : []);
    }),
  );
  return files.flat();
}

describe("public extension contract (EXT-01)", () => {
  it("composes an external-style extension module using only the public stele-core API", async () => {
    const lifecycle: string[] = [];
    const ExtensionConfig = new Token<{ prefix: string }>("ExtensionConfig");

    class ExtensionService extends Service {
      static inject = [ExtensionConfig] as const satisfies Inject<
        typeof ExtensionService
      >;
      healthy = true;
      constructor(readonly config: { prefix: string }) {
        super();
      }
      override async start() {
        lifecycle.push("service:start");
      }
      override async stop() {
        lifecycle.push("service:stop");
      }
    }

    class ExtensionProbe extends Probe {
      static inject = [ExtensionService] as const satisfies Inject<
        typeof ExtensionProbe
      >;
      constructor(private readonly service: ExtensionService) {
        super();
      }
      check() {
        return this.service.healthy;
      }
    }

    class ExtensionMiddleware extends Middleware {
      async handle(_ctx: HttpContext, next: Next) {
        const res = await next.run();
        const headers = new Headers(res.headers);
        headers.set("x-extension", "active");
        return new Response(res.body, {
          status: res.status,
          headers,
        });
      }
    }

    class ExtensionGuard extends Guard {
      allows(ctx: HttpContext) {
        return ctx.headers.get("x-allow") !== "false";
      }
    }

    class ExtensionController extends Controller {
      static inject = [ExtensionService] as const satisfies Inject<
        typeof ExtensionController
      >;
      constructor(private readonly service: ExtensionService) {
        super();
      }
      ping() {
        return Response.json({ prefix: this.service.config.prefix });
      }
    }

    class ExtensionRoutes extends RouteGroup {
      override readonly prefix = "/ext";
      override readonly middleware = [ExtensionMiddleware];
      override readonly guards = [ExtensionGuard];
      register(router: Router) {
        router.get("/ping", ExtensionController, "ping");
      }
    }

    class ExampleExtension extends Module {
      override readonly services = [ExtensionService];
      override readonly groups = [ExtensionRoutes];
      override readonly probes = [ExtensionProbe];
    }

    class HostApp extends Application {
      override readonly providers = [
        value(ExtensionConfig, { prefix: "ok" }),
      ];
      override readonly modules = [ExampleExtension];
    }

    const app = new HostApp();
    await app.listen(0);
    try {
      expect(lifecycle).toEqual(["service:start"]);

      const ok = await fetch(`http://127.0.0.1:${app.port}/ext/ping`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("x-extension")).toBe("active");
      expect(await ok.json()).toEqual({ prefix: "ok" });

      const denied = await fetch(`http://127.0.0.1:${app.port}/ext/ping`, {
        headers: { "x-allow": "false" },
      });
      expect(denied.status).toBe(403);

      const ready = await fetch(`http://127.0.0.1:${app.port}/health/ready`);
      expect(ready.status).toBe(200);
    } finally {
      await app.stop();
    }
    expect(lifecycle).toEqual(["service:start", "service:stop"]);
  });

  it("validates extension SemVer and API version compatibility", () => {
    expect(STELE_EXTENSION_API_VERSION).toBe(1);
    expect(isCompatibleCoreVersion("1.1.1", "^1.0.1")).toBe(true);
    expect(isCompatibleCoreVersion("2.0.0", "^1.0.1")).toBe(false);
    expect(isCompatibleCoreVersion("1.1.1", "")).toBe(false);

    expect(() =>
      assertCoreCompatibility(
        {
          name: "stele-example",
          version: "0.1.0",
          coreRange: "^1.1.1",
          apiVersion: STELE_EXTENSION_API_VERSION,
        },
        "1.1.1",
      ),
    ).not.toThrow();

    expect(() =>
      assertCoreCompatibility(
        { name: "stele-old", version: "0.1.0", coreRange: "^0.9.0" },
        "1.1.1",
      ),
    ).toThrow(/requires stele-core \^0\.9\.0/i);

    expect(() =>
      assertCoreCompatibility(
        {
          name: "stele-future",
          version: "2.0.0",
          coreRange: "^1.0.0",
          apiVersion: 2,
        },
        "1.1.1",
      ),
    ).toThrow(/extension API v2/i);
  });

  it("checks the installed version and rejects unsupported peers", () => {
    const manifest = { name: "example", version: "0.1.0", coreRange: "^1.2.0" };
    expect(() => assertCoreCompatibility(manifest)).not.toThrow();
    expect(() => assertCoreCompatibility(manifest, "1.1.1")).toThrow(/requires stele-core/);
    expect(() => assertCoreCompatibility({ ...manifest, coreRange: "^2.0.0" })).toThrow(/requires stele-core/);
  });

  it("keeps all sibling stele-* packages compatible with stele-core without internal imports", async () => {
    const corePkg = (await Bun.file(
      join(packagesRoot, "core", "package.json"),
    ).json()) as {
      version: string;
      exports: Record<string, string>;
    };
    const allowedSubpaths = new Set(
      Object.keys(corePkg.exports).map((key) =>
        key === "." ? "stele-core" : `stele-core/${key.slice(2)}`,
      ),
    );

    const entries = await readdir(packagesRoot, { withFileTypes: true });
    const siblingPackages = entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("stele-"))
      .map((entry) => entry.name);

    const violations: string[] = [];
    for (const name of siblingPackages) {
      const pkgPath = join(packagesRoot, name, "package.json");
      const pkgFile = Bun.file(pkgPath);
      if (!(await pkgFile.exists())) continue;
      const pkg = (await pkgFile.json()) as {
        peerDependencies?: Record<string, string>;
      };
      const range = pkg.peerDependencies?.["stele-core"];
      if (range && !isCompatibleCoreVersion(corePkg.version, range)) {
        violations.push(
          `${name}: peerDependencies.stele-core="${range}" does not match ${corePkg.version}`,
        );
      }

      const files = await listTsFiles(join(packagesRoot, name, "src"));
      for (const file of files) {
        const source = await readFile(file, "utf8");
        const { importedFiles } = preProcessFile(source);
        for (const { fileName } of importedFiles) {
          if (
            fileName.startsWith("stele-core") &&
            !allowedSubpaths.has(fileName)
          ) {
            violations.push(`${name}: internal import "${fileName}" in ${file}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
