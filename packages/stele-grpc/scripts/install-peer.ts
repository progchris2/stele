// The laboratory invokes this once per Stele run. Only the probe and its
// scenario table are copied. The framework and examples must resolve from
// the same production archives a separate Bun application would install.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  packTooling,
  toolingArchives,
} from "../../core/scripts/tooling-archives";

const destination = process.argv[2];
assert.ok(destination && isAbsolute(destination));
mkdirSync(destination, { mode: 0o700 });
const root = realpathSync(destination);
const workspace = resolve(import.meta.dir, "../../..");
assert.ok(
  !root.startsWith(workspace + "/"),
  "A separate consumer outside the workspace is required",
);
packTooling(root);

const dependencies: Record<string, string> = {};
for (const name of ["stele-core", "stele-transport", "stele-grpc"]) {
  const folder = name === "stele-core" ? "core" : name;
  execFileSync(
    process.execPath,
    [
      "pm",
      "pack",
      "--filename",
      join(root, name + ".tgz"),
      "--ignore-scripts",
      "--quiet",
    ],
    {
      cwd: join(workspace, "packages", folder),
    },
  );
  dependencies[name] = "file:./" + name + ".tgz";
}
writeFileSync(
  join(root, "package.json"),
  JSON.stringify({
    private: true,
    type: "module",
    dependencies,
    overrides: { ...toolingArchives("."), ...dependencies },
  }),
);
execFileSync(
  process.execPath,
  ["install", "--production", "--ignore-scripts", "--linker", "hoisted"],
  { cwd: root },
);

for (const name of Object.keys(dependencies)) {
  const installed = join(root, "node_modules", name);
  assert.equal(realpathSync(installed), installed);
  assert.ok(
    realpathSync(Bun.resolveSync(name, root)).startsWith(installed + "/"),
  );
}
for (const name of ["stele-tcp", "stele-udp"])
  assert.equal(existsSync(join(root, "node_modules", name)), false);

for (const folder of [
  "packages/stele-grpc/scripts",
  "experiments/grpc-interop/scripts",
])
  mkdirSync(join(root, folder), { recursive: true });
for (const file of [
  "packages/stele-grpc/scripts/interop.ts",
  "packages/stele-grpc/scripts/large-stock.ts",
  "experiments/grpc-interop/scripts/matrix.ts",
])
  copyFileSync(join(workspace, file), join(root, file));
