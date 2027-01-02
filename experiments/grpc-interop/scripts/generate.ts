import { mkdirSync, rmSync } from "node:fs";
import { $ } from "bun";

const buf = "./node_modules/.bin/buf";
await $`${buf} lint`;
await $`${buf} breaking --against tests/baseline.binpb`;

rmSync("gen", { recursive: true, force: true });
mkdirSync("gen/python", { recursive: true });
await $`${buf} build --as-file-descriptor-set -o gen/inventory.binpb`;
await $`${buf} generate`;
await $`.venv/bin/python -m grpc_tools.protoc -Iproto --python_out=gen/python --grpc_python_out=gen/python proto/stele/inventory/v1/inventory.proto`;
