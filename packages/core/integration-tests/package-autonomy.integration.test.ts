import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const packageRoot = join(import.meta.dirname ?? import.meta.dir, "..");
const sourceEntries = [
  "DI",
  "http",
  "modules",
  "resources",
  "router",
  "services",
  "index.ts",
  "kernel.ts",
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
    ).json()) as { exports: Record<string, string> };
    const entryPoints = Object.keys(manifest.exports).map((entryPoint) =>
      entryPoint === "."
        ? "@stele/core"
        : `@stele/core/${entryPoint.slice(2)}`,
    );

    const modules = await Promise.all(
      entryPoints.map((entryPoint) => import(entryPoint)),
    );

    expect(modules).toHaveLength(entryPoints.length);
    const root = modules[0]!;
    const kernel = modules[entryPoints.indexOf("@stele/core/kernel")]!;
    const server = modules[entryPoints.indexOf("@stele/core/server")]!;
    expect(root.Kernel).toBeTypeOf("function");
    expect(kernel.Kernel).toBe(root.Kernel);
    expect(server.Kernel).toBe(root.Kernel);
    expect(root.Server).toBe(root.Kernel);
    expect(server.Server).toBe(root.Kernel);
    expect(root.createServerApp).toBe(root.createKernelApp);
    expect(kernel.createKernelApp).toBe(root.createKernelApp);
    expect(server.createServerApp).toBe(root.createKernelApp);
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
      if (/from\s+["'](?:@\/|@stele\/)/.test(source)) {
        violations.push(file.slice(packageRoot.length + 1));
      }
    }

    expect(violations).toEqual([]);
  });
});
