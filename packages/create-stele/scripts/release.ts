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

import { toolingArchives } from "../../core/scripts/tooling-archives";
import { localManifests, releaseKeys, ReleaseTarget } from "./release-target";
import { verifyOrmPeers } from "./verify-orm-peers";
import { verifyExtensions } from "./verify-extensions";

const root = resolve(import.meta.dir, "../../..");
const targets = releaseKeys.map(
  (key) => new ReleaseTarget(key, localManifests[key]),
);
if (process.env.GITHUB_REF_TYPE === "tag")
  ReleaseTarget.select(process.env.GITHUB_REF_NAME ?? "", localManifests);

const stage = await mkdtemp(join(tmpdir(), "stele-candidate-"));
const files = [
  ...targets.map((target) => target.archive),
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
  await verifyOrmPeers(stage);
  await verifyExtensions(stage, "local");
  // Bun resolves peers against the registry even for unpublished local archives.
  // The separate npm consumer above checks the peer contract without overrides.
  const dependencies = Object.fromEntries(
    targets.map((t) => [t.name, "file:./" + t.archive]),
  );
  await writeFile(
    join(stage, "package.json"),
    JSON.stringify({
      name: "stele-artifact-check",
      private: true,
      dependencies,
      overrides: {
        "stele-core": dependencies["stele-core"],
        "stele-database": dependencies["stele-database"],
        ...toolingArchives("."),
      },
    }),
  );
  run(["install", "--ignore-scripts"], stage);
  run(["audit"], stage);
  for (const { name, version } of Object.values(localManifests)) {
    const installed = await Bun.file(
      join(stage, "node_modules", name, "package.json"),
    ).json();
    if (installed.name !== name || installed.version !== version)
      throw new Error("Wrong installed package " + name);
  }
  const output = join(root, "dist", localManifests.core.version);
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
