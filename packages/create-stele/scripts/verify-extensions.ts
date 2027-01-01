import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { localManifests, ReleaseTarget } from "./release-target";
import { toolingArchives } from "../../core/scripts/tooling-archives";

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
    "--package-lock",
    "--no-audit",
    "--no-fund",
    "--registry=https://registry.npmjs.org/",
  );
}

// A local archive can have the same version and repository as a public package.
export function verifyRegistrySource(
  name: string,
  version: string,
  resolved: string | undefined,
) {
  assert.equal(
    resolved,
    `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
    `Expected the public npm archive for ${name}@${version}`,
  );
}

// Test independent installs so a mixed project cannot mask a missing dependency.
const mixed = "orm,mongodb,view";
const selections = {
  hexagonal: [],
  database: ["stele-database"],
  orm: ["stele-database", "stele-orm"],
  mongodb: ["stele-mongodb"],
  [mixed]: ["stele-database", "stele-orm", "stele-mongodb", "stele-view"],
} as const;
type Selection = keyof typeof selections;
const cases: Record<Mode, Selection[]> = {
  local: [mixed, "hexagonal"],
  database: ["database"],
  registry: ["database", "orm", "mongodb", mixed, "hexagonal"],
};

function archiveRef(stage: string, key: keyof typeof localManifests) {
  const { archive } = new ReleaseTarget(key, localManifests[key]);
  return "file:" + join(stage, archive);
}

async function verifyProject(
  dir: string,
  stage: string,
  mode: Mode,
  selection: Selection,
) {
  const project = "app-" + selection.replaceAll(",", "-");
  run(
    dir,
    join(dir, "cli/node_modules/.bin/create-stele"),
    project,
    "--template",
    selection === "hexagonal" ? "hexagonal" : selection === "mongodb" ? "base" : "module",
    ...(selection === "hexagonal" ? [] : ["--with", selection]),
    "--package-manager",
    "npm",
    "--no-install",
  );
  const app = join(dir, project);
  const path = join(app, "package.json");
  const pkg = await Bun.file(path).json();
  const names = ["stele-core", ...selections[selection]] as const;
  const required = {
    ...ranges,
    "stele-core": names.some((name) => name === "stele-orm")
      ? versions.ormCoreRange
      : selection === "hexagonal"
        ? versions.hexagonalCoreRange
        : versions.persistenceCoreRange,
  };
  const expected = Object.fromEntries(names.map((name) => [name, required[name]]));
  assert.deepEqual(pkg.dependencies, expected);
  assert.equal(pkg.overrides, undefined);
  if (mode !== "registry") {
    if (mode === "local") Object.assign(pkg.dependencies, toolingArchives(stage));
    for (const name of names) {
      if (mode === "local" || name === "stele-database") {
        const key = name === "stele-core" ? "core" : name;
        pkg.dependencies[name] = archiveRef(stage, key);
      }
    }
    await writeFile(path, JSON.stringify(pkg));
  }
  install(app);
  const lock = await Bun.file(join(app, "package-lock.json")).json();
  for (const name of names) {
    const installed = await Bun.file(
      join(app, "node_modules", name, "package.json"),
    ).json();
    assert.equal(installed.name, name);
    assert.equal(installed.repository?.url, localManifests.core.repository.url);
    assert(
      Bun.semver.satisfies(installed.version, required[name]),
      "Incompatible version for " + name,
    );
    if (mode === "registry") {
      const source = lock.packages[`node_modules/${name}`]?.resolved;
      verifyRegistrySource(name, installed.version, source);
    }
    console.log("Verified generated dependency", name, installed.version, mode, selection);
  }
  run(app, process.execPath, "test");
  if (selection === "hexagonal") {
    run(app, process.execPath, "run", "typecheck");
    return;
  }
  if (selection !== mixed) {
    await copyFile(
      join(import.meta.dir, `../../stele-${selection}/tests/consumer.ts.txt`),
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
}

export async function verifyExtensions(stage: string, mode: Mode) {
  const dir = await mkdtemp(join(tmpdir(), "stele-extensions-"));
  try {
    const cli = join(dir, "cli");
    await mkdir(cli);
    await writeFile(
      join(cli, "package.json"),
      JSON.stringify({
        name: "check-cli",
        private: true,
        dependencies: { "create-stele": archiveRef(stage, "create-stele") },
      }),
    );
    install(cli);
    for (const selection of cases[mode])
      await verifyProject(dir, stage, mode, selection);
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
