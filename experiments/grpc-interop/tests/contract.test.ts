import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { expect, test } from "vitest";

const proto = "proto/stele/inventory/v1/inventory.proto";
const baseline = resolve("tests/baseline.binpb");

test("preserves the service paths and streaming flags", async () => {
  const { Inventory } = await import(
    "../gen/es/stele/inventory/v1/inventory_pb"
  );
  const { InventoryService } = await import(
    "../gen/grpc/stele/inventory/v1/inventory"
  );
  const paths = [
    ["/stele.inventory.v1.Inventory/Reserve", false, false],
    ["/stele.inventory.v1.Inventory/WatchStock", false, true],
    ["/stele.inventory.v1.Inventory/CountStock", true, false],
    ["/stele.inventory.v1.Inventory/CheckStock", true, true],
  ];
  expect(
    Inventory.methods.map(({ name, methodKind }) => [
      `/${Inventory.typeName}/${name}`,
      methodKind === "client_streaming" || methodKind === "bidi_streaming",
      methodKind === "server_streaming" || methodKind === "bidi_streaming",
    ]),
  ).toEqual(paths);
  expect(
    Object.values(InventoryService).map(
      ({ path, requestStream, responseStream }) => [
        path,
        requestStream,
        responseStream,
      ],
    ),
  ).toEqual(paths);
});

test("round-trips an integer above 2^53", async () => {
  const { StockLevelSchema, CountSummarySchema } = await import(
    "../gen/es/stele/inventory/v1/inventory_pb"
  );
  const { StockLevel, CountSummary } = await import(
    "../gen/grpc/stele/inventory/v1/inventory"
  );
  const value = 9_007_199_254_740_993n;
  const level = create(StockLevelSchema, { revision: value });
  expect(StockLevel.decode(toBinary(StockLevelSchema, level)).revision).toBe(
    value,
  );
  const bytes = CountSummary.encode({ total: value }).finish();
  expect(fromBinary(CountSummarySchema, bytes).total).toBe(value);
});

test("rejects incompatible field renumbering against the committed baseline", () => {
  const original = readFileSync(baseline);
  const dir = mkdtempSync(join(tmpdir(), "stele-proto-"));
  const breaking = (cwd: string) =>
    spawnSync(
      resolve("node_modules/.bin/buf"),
      ["breaking", "--against", baseline],
      { cwd, encoding: "utf8", timeout: 5000 },
    );
  try {
    expect(breaking(process.cwd()).status).toBe(0);
    copyFileSync("buf.yaml", join(dir, "buf.yaml"));
    mkdirSync(dirname(join(dir, proto)), { recursive: true });
    const text = readFileSync(proto, "utf8");
    const occupied = new Set(
      Array.from(text.matchAll(/=\s*(\d+)\s*;/g), ([, tag]) => Number(tag)),
    );
    let free = 4;
    while (occupied.has(free)) free++;
    const revision = "uint64 revision = 3;";
    const additive = text.replace(
      revision,
      `${revision} uint32 additive_test_only = ${free};`,
    );
    writeFileSync(join(dir, proto), additive);
    expect(breaking(dir).status).toBe(0);
    do {
      free++;
    } while (occupied.has(free));
    writeFileSync(
      join(dir, proto),
      additive.replace(revision, `uint64 revision = ${free};`),
    );
    const result = breaking(dir);
    expect(result.status).toBe(100);
    expect(result.stdout + result.stderr).toMatch(
      /StockLevel.*revision|revision.*StockLevel/,
    );
    expect(readFileSync(baseline)).toEqual(original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verifies all four RPCs between separate Python processes", () => {
  const result = spawnSync("bun", ["run", "reference"], {
    encoding: "utf8",
    timeout: 20000,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    Reserve: "OK",
    WatchStock: "CANCELLED",
    CountStock: "OK",
    CheckStock: "OK",
  });
}, 22000);
