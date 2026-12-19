import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { localManifests, ReleaseTarget } from "./release-target";

type Mode = "local" | "database" | "registry";

const versions = localManifests["create-stele"].stele;
const ranges = {
  "stele-core": versions.persistenceCoreRange,
  "stele-database": versions.databaseRange,
  "stele-orm": versions.ormRange,
  "stele-mongodb": versions.mongodbRange,
  "stele-view": versions.viewRange,
};

function run(cwd: string, command: string, ...args: string[]) {
  execFileSync(command, args, {
    cwd,
    stdio: "inherit",
    timeout: 120_000,
    env: { ...process.env, DATABASE_URL: "", MONGODB_URL: "" },
  });
}

function install(cwd: string) {
  run(
    cwd,
    "npm",
    "install",
    "--strict-peer-deps",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--registry=https://registry.npmjs.org/",
  );
}

// Qualify a real project from the packed CLI. Only the test copy may use local
// archives. A CLI release must install the generated ranges directly from npm.
export async function verifyExtensions(stage: string, mode: Mode) {
  const dir = await mkdtemp(join(tmpdir(), "stele-extensions-"));
  const file = (key: keyof typeof localManifests) =>
    "file:" + join(stage, new ReleaseTarget(key, localManifests[key]).archive);
  try {
    const cli = join(dir, "cli");
    await mkdir(cli);
    await writeFile(
      join(cli, "package.json"),
      JSON.stringify({
        name: "check-cli",
        private: true,
        dependencies: { "create-stele": file("create-stele") },
      }),
    );
    install(cli);
    const sqlOnly = mode === "database";
    run(
      dir,
      join(cli, "node_modules/.bin/create-stele"),
      "app",
      "--template",
      "module",
      "--with",
      sqlOnly ? "database" : "orm,mongodb,view",
      "--package-manager",
      "npm",
      "--no-install",
    );
    const app = join(dir, "app");
    const path = join(app, "package.json");
    const pkg = await Bun.file(path).json();
    const expected = sqlOnly
      ? {
          "stele-core": ranges["stele-core"],
          "stele-database": ranges["stele-database"],
        }
      : ranges;
    assert.deepEqual(pkg.dependencies, expected);
    assert.equal(pkg.overrides, undefined);
    const names = Object.keys(expected) as (keyof typeof ranges)[];
    for (const name of names) {
      const key = name === "stele-core" ? "core" : name;
      if (mode === "local" || (sqlOnly && name === "stele-database"))
        pkg.dependencies[name] = file(key);
    }
    if (mode !== "registry") await writeFile(path, JSON.stringify(pkg));
    install(app);
    for (const name of names) {
      const installed = await Bun.file(
        join(app, "node_modules", name, "package.json"),
      ).json();
      assert.equal(installed.name, name);
      assert.equal(
        installed.repository?.url,
        localManifests.core.repository.url,
      );
      assert(
        Bun.semver.satisfies(installed.version, ranges[name]),
        "Incompatible version for " + name,
      );
      console.log(
        "Verified generated dependency",
        name,
        installed.version,
        mode,
      );
    }
    run(app, process.execPath, "test");
    if (sqlOnly) {
      // Check the candidate against the published Core with an in-memory SQL application.
      await copyFile(
        join(import.meta.dir, "../../stele-database/tests/consumer.ts.txt"),
        join(app, "consumer.ts"),
      );
    } else {
      await writeFile(
        join(app, "consumer.ts"),
        `import assert from "node:assert/strict";
import { DatabaseService } from "stele-database";
import { EntityRepository } from "stele-orm";
import { MongoService } from "stele-mongodb";
import { View } from "stele-view/twig";
for (const symbol of [DatabaseService, EntityRepository, MongoService, View]) assert.equal(typeof symbol, "function");
`,
      );
    }
    run(app, process.execPath, "run", "typecheck");
    run(app, process.execPath, "run", "consumer.ts");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const mode = Bun.argv[2];
  assert(
    mode === "database" || mode === "registry" || mode === "local",
    "Choose database, registry or local",
  );
  await verifyExtensions(
    resolve(import.meta.dir, "../../../dist", localManifests.core.version),
    mode,
  );
}
