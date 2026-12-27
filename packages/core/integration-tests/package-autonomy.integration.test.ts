import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { preProcessFile } from "typescript";

const packageRoot = join(import.meta.dirname ?? import.meta.dir, "..");
const sourceEntries = [
  "application",
  "bin",
  "cli",
  "DI",
  "http",
  "modules",
  "resources",
  "router",
  "services",
  "index.ts",
  "transport.ts",
] as const;

async function sourceFiles(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => {
      const entryPath = join(path, entry.name);
      return entry.isDirectory()
        ? sourceFiles(entryPath)
        : Promise.resolve(entryPath.endsWith(".ts") ? [entryPath] : []);
    }),
  );

  return files.flat();
}

describe("package autonomy", () => {
  it("imports every declared public entry point", async () => {
    const manifest = (await Bun.file(
      join(packageRoot, "package.json"),
    ).json()) as { name: string; exports: Record<string, string> };
    expect(manifest.name).toBe("stele-core");
    const entryPoints = Object.keys(manifest.exports).map((entryPoint) =>
      entryPoint === "."
        ? manifest.name
        : `${manifest.name}/${entryPoint.slice(2)}`,
    );

    const modules = await Promise.all(
      entryPoints.map((entryPoint) => import(entryPoint)),
    );

    expect(modules).toHaveLength(entryPoints.length);
    const root = modules[0]!;
    expect(entryPoints).toEqual(["stele-core", "stele-core/cli", "stele-core/scheduler"]);
    expect(modules[1]?.defineConfig).toBeTypeOf("function");
    expect(modules[2]?.CleanupScheduler).toBeTypeOf("function");
    expect(root).not.toHaveProperty("CleanupScheduler");
    expect(root).not.toHaveProperty("defineConfig");
    for (const component of ["Application", "Module", "Controller", "Router", "RouteGroup", "Middleware", "Guard", "Service", "HttpContext"]) {
      expect(root[component]).toBeTypeOf("function");
    }
    for (const removed of ["Kernel", "Server", "createApplicationContainer", "defineRoute", "withValidation", "createTestApplication", "Container"]) {
      expect(root).not.toHaveProperty(removed);
    }
  });

  it("contains no application-private or package-external internal imports", async () => {
    const files = (
      await Promise.all(
        sourceEntries.map(async (entry) => {
          const path = join(packageRoot, entry);
          return entry.endsWith(".ts") ? [path] : sourceFiles(path);
        }),
      )
    ).flat();

    const violations: string[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      // Component templates contain imports for the generated application.
      const { importedFiles } = preProcessFile(source);
      if (importedFiles.some(({fileName}) => /^(?:@\/|@stele\/|stele-core(?:\/|$))/.test(fileName))) {
        violations.push(file.slice(packageRoot.length + 1));
      }
    }

    expect(violations).toEqual([]);
  });
});
