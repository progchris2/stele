import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type PackageManifest = Readonly<{
  exports: Readonly<Record<string, string>>;
}>;

const packageRoot = join(import.meta.dir, "..");

function run(
  command: string,
  args: string[],
  cwd: string,
  capture = false,
): string {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}: ${result.stderr ?? ""}`,
    );
  }

  return result.stdout ?? "";
}

function parseManifest(source: string): PackageManifest {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new Error("Core package manifest is not valid JSON", { cause: error });
  }

  if (
    typeof value !== "object" ||
    value === null ||
    !("exports" in value) ||
    typeof value.exports !== "object" ||
    value.exports === null ||
    !Object.values(value.exports).every((target) => typeof target === "string")
  ) {
    throw new Error("Core package manifest must declare string export targets");
  }

  return { exports: value.exports as Record<string, string> };
}

function verifyArchive(files: string[], manifest: PackageManifest): void {
  const required = new Set([
    "package/package.json",
    "package/README.md",
    "package/LICENSE",
    ...Object.values(manifest.exports).map(
      (target) => `package/${target.replace(/^\.\//, "")}`,
    ),
  ]);
  const missing = [...required].filter((file) => !files.includes(file));
  if (missing.length > 0) {
    throw new Error(`Package archive is missing: ${missing.join(", ")}`);
  }

  const forbidden = files.filter(
    (file) =>
      file.includes("/__tests__/") ||
      file.includes("/integration-tests/") ||
      file.includes("/scripts/") ||
      file.endsWith("/eslint.config.ts") ||
      file.endsWith("/tsconfig.json") ||
      file.endsWith("/bunfig.toml"),
  );
  if (forbidden.length > 0) {
    throw new Error(`Package archive contains development files: ${forbidden.join(", ")}`);
  }
}

const consumerPackage = {
  name: "stele-package-smoke",
  private: true,
  type: "module",
  scripts: {
    typecheck: "tsc --noEmit",
  },
  dependencies: {
    "@stele/core": "file:../stele-core.tgz",
  },
  devDependencies: {
    "@types/bun": "latest",
    typescript: "^5.0.0",
  },
};

const consumerTsconfig = {
  compilerOptions: {
    target: "ESNext",
    module: "ESNext",
    moduleResolution: "bundler",
    strict: true,
    exactOptionalPropertyTypes: true,
    noUncheckedIndexedAccess: true,
    types: ["bun"],
    skipLibCheck: true,
  },
  include: ["*.ts"],
};

const consumerSource = `
import {
  ConfigService,
  Container,
  HealthModule,
  Logger,
  Kernel,
  Server,
  createKernelApp,
  createServerApp,
  createTestApplication,
  withTestApplication,
  metrics,
  withDeadline,
} from "@stele/core";
import { Kernel as KernelFromSubpath, createKernelApp as createKernelAppFromSubpath } from "@stele/core/kernel";
import { Server as ServerFromSubpath, createServerApp as createServerAppFromSubpath } from "@stele/core/server";
import { IRouter } from "@stele/core/router";
import type { ApplicationModule } from "@stele/core/modules";
import type { LifecycleResource } from "@stele/core/resources";
import { ConfigService as ConfigServiceFromSubpath } from "@stele/core/services/config";
import { Logger as LoggerFromSubpath } from "@stele/core/services/logger";
import { metrics as metricsFromSubpath } from "@stele/core/services/metrics";
import { withDeadline as withDeadlineFromSubpath } from "@stele/core/services/deadline";
import { Readiness } from "@stele/core/services/readiness";
import { Container as ContainerFromSubpath } from "@stele/core/DI";
import { createTestApplication as createTestApplicationFromSubpath, withTestApplication as withTestApplicationFromSubpath } from "@stele/core/testing";

const routeFile = new URL("./routes.yml", import.meta.url).pathname;
if (Kernel !== Server || Kernel !== KernelFromSubpath || Kernel !== ServerFromSubpath) {
  throw new Error("Kernel and Server compatibility exports differ");
}
if (createKernelApp !== createServerApp || createKernelApp !== createKernelAppFromSubpath || createKernelApp !== createServerAppFromSubpath) {
  throw new Error("Application factory compatibility exports differ");
}
const app = await createKernelApp([routeFile]);
const response = await app.fetch(new Request("http://localhost/archive"));
if (response.status !== 200) throw new Error(\`Unexpected status: \${response.status}\`);
const payload = await response.json() as { source?: string };
if (payload.source !== "archive") throw new Error("Archive route returned an unexpected payload");

const handlers = await new HealthModule({ readinessProbes: [() => true] }).getRouteHandlers();
const ready = handlers["health.ready"];
if (!ready) throw new Error("HealthModule did not register health.ready");
const healthResponse = await ready(new Request("http://localhost/health/ready"), {
  method: "GET",
  pathname: "/health/ready",
  params: {},
  query: new URLSearchParams(),
});
if (healthResponse.status !== 200) throw new Error("Injected readiness probe failed");

if (createTestApplication !== createTestApplicationFromSubpath || withTestApplication !== withTestApplicationFromSubpath) {
  throw new Error("Testing exports differ");
}
let disposed = 0;
const testApp = await createTestApplicationFromSubpath({
  routesFilePaths: [routeFile],
  configureContainer: async (container) => {
    container.register("owned", () => ({}), { dispose: () => { disposed += 1; } });
    await container.resolve("owned");
  },
});
try {
  const response = await testApp.fetch(new Request("http://localhost/archive"));
  if (response.status !== 200) throw new Error("Packaged testing harness failed");
} finally {
  await Promise.all([testApp.close(), testApp.close()]);
}
if (disposed !== 1) throw new Error("Packaged testing harness did not dispose its singleton exactly once");

void [
  ConfigService,
  Container,
  Logger,
  Readiness,
  metrics,
  withDeadline,
  createServerAppFromSubpath,
  IRouter,
  ConfigServiceFromSubpath,
  LoggerFromSubpath,
  metricsFromSubpath,
  withDeadlineFromSubpath,
  ContainerFromSubpath,
];
void (undefined as unknown as ApplicationModule);
void (undefined as unknown as LifecycleResource);
console.log("package smoke passed");
`;

const routesDocument = `
routes:
  - method: GET
    path: /archive
    response:
      json:
        source: archive
`;

const tempRoot = await mkdtemp(join(tmpdir(), "stele-package-"));
try {
  const archivePath = join(tempRoot, "stele-core.tgz");
  const consumerRoot = join(tempRoot, "consumer");
  await mkdir(consumerRoot);

  run(
    "bun",
    [
      "pm",
      "pack",
      "--destination",
      tempRoot,
      "--ignore-scripts",
      "--quiet",
    ],
    packageRoot,
  );
  const generatedArchive = (await readdir(tempRoot)).find((file) =>
    file.endsWith(".tgz"),
  );
  if (!generatedArchive) {
    throw new Error("bun pm pack did not produce a tarball");
  }
  await rename(join(tempRoot, generatedArchive), archivePath);

  const archiveFiles = run("tar", ["-tzf", archivePath], packageRoot, true)
    .split("\n")
    .filter(Boolean);
  const manifest = parseManifest(
    await readFile(join(packageRoot, "package.json"), "utf8"),
  );
  verifyArchive(archiveFiles, manifest);

  await Promise.all([
    writeFile(
      join(consumerRoot, "package.json"),
      `${JSON.stringify(consumerPackage, null, 2)}\n`,
    ),
    writeFile(
      join(consumerRoot, "tsconfig.json"),
      `${JSON.stringify(consumerTsconfig, null, 2)}\n`,
    ),
    writeFile(join(consumerRoot, "smoke.ts"), consumerSource),
    writeFile(join(consumerRoot, "routes.yml"), routesDocument),
  ]);

  run("bun", ["install"], consumerRoot);
  run("bun", ["install", "--frozen-lockfile"], consumerRoot);
  run("bun", ["run", "typecheck"], consumerRoot);
  run("bun", ["run", "smoke.ts"], consumerRoot);
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
