import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dir, "../../..");
const core = await Bun.file(join(root, "packages/core/package.json")).json();
const cli = await Bun.file(
  join(root, "packages/create-stele/package.json"),
).json();
const version: string = core.version;
if (!/^\d+\.\d+\.\d+$/.test(version) || cli.version !== version)
  throw new Error("Release versions disagree");
if (
  process.env.GITHUB_REF_TYPE === "tag" &&
  process.env.GITHUB_REF_NAME !== "v" + version
)
  throw new Error("Tag does not match package versions");

const stage = await mkdtemp(join(tmpdir(), "stele-candidate-"));
const files = [
  "stele-core-" + version + ".tgz",
  "create-stele-" + version + ".tgz",
  "load.json",
  "pilot/main.js",
  "pilot/Dockerfile",
];

function run(args: string[], cwd = root) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, STELE_CANDIDATE_DIR: stage },
    timeout: 600_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error("Release check failed: bun " + args.join(" "));
}

try {
  run(["audit"]);
  run(["run", "verify"]);
  // Also check the transitive dependencies resolved for the two actual archives.
  await writeFile(
    join(stage, "package.json"),
    JSON.stringify({
      name: "stele-artifact-check",
      private: true,
      dependencies: {
        "@stele/core": "file:./" + files[0],
        "create-stele": "file:./" + files[1],
      },
    }),
  );
  run(["install", "--ignore-scripts"], stage);
  run(["audit"], stage);
  for (const name of ["@stele/core", "create-stele"]) {
    const installed = await Bun.file(
      join(stage, "node_modules", name, "package.json"),
    ).json();
    if (installed.name !== name || installed.version !== version)
      throw new Error("Wrong installed package " + name);
  }
  const output = join(root, "dist", version);
  await mkdir(join(output, "pilot"), { recursive: true });
  const checksums = [];
  for (const name of files) {
    const data = await readFile(join(stage, name));
    checksums.push(
      createHash("sha256").update(data).digest("hex") + "  " + name,
    );
    await copyFile(join(stage, name), join(output, name));
  }
  await writeFile(join(output, "SHA256SUMS"), checksums.join("\n") + "\n");
  console.log("Verified local release", output);
} finally {
  await rm(stage, { recursive: true, force: true });
}
