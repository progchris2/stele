import { existsSync, mkdirSync, rmSync } from "node:fs";
import { $ } from "bun";

const buf = "./node_modules/.bin/buf";
await $`${buf} lint`;
await $`${buf} breaking --against tests/baseline.binpb`;

rmSync("gen", { recursive: true, force: true });
mkdirSync("gen/python", { recursive: true });
await $`${buf} build --as-file-descriptor-set -o gen/inventory.binpb`;
await $`${buf} generate`;
await $`.venv/bin/python -m grpc_tools.protoc -Iproto --python_out=gen/python --grpc_python_out=gen/python proto/stele/inventory/v1/inventory.proto`;

// The standalone interop lab also runs without the framework checkout.
const workspace = "../../packages/stele-grpc";
if (existsSync(`${workspace}/package.json`)) {
  const generated = `${workspace}/examples/generated`;
  mkdirSync(generated, { recursive: true });
  // Keep the tracked copy free of protoc-gen-es's extra blank line at EOF.
  const source = await Bun.file(
    "gen/es/stele/inventory/v1/inventory_pb.ts",
  ).text();
  await Bun.write(`${generated}/inventory_pb.ts`, `${source.trimEnd()}\n`);
}
