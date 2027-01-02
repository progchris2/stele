import assert from "node:assert/strict";
import { messageCodec, rpcMethod } from "stele-grpc";
import {
  Inventory,
  StockLevelSchema,
  StockQuerySchema,
} from "./generated/inventory_pb";
import { inventoryGuard } from "./inventory";

export type StockQuery = { sku: string };
export type StockLevel = { sku: string; available: number; revision: bigint };

function sku(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Z0-9-]{1,32}$/.test(value))
    throw new TypeError("Invalid stock item");
  return value;
}

const query = messageCodec(StockQuerySchema, {
  validateBinary: inventoryGuard(StockQuerySchema.field.sku.number),
  parse(raw): StockQuery {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("sku" in raw) ||
      Object.keys(raw).length !== 1
    )
      throw new TypeError("Invalid stock query");
    return { sku: sku(raw.sku) };
  },
  fromMessage: ({ sku }) => ({ sku }),
  toMessage: (value) => value,
});

const level = messageCodec(StockLevelSchema, {
  validateBinary: inventoryGuard(
    StockLevelSchema.field.sku.number,
    StockLevelSchema.field.available.number,
    0xffff_ffff,
    StockLevelSchema.field.revision.number,
  ),
  parse(raw): StockLevel {
    if (
      !raw ||
      typeof raw !== "object" ||
      Object.keys(raw).length !== 3 ||
      !("sku" in raw) ||
      !("available" in raw) ||
      !("revision" in raw) ||
      typeof raw.available !== "number" ||
      !Number.isInteger(raw.available) ||
      raw.available < 0 ||
      raw.available > 0xffff_ffff ||
      typeof raw.revision !== "bigint" ||
      raw.revision < 0n ||
      raw.revision > 0xffff_ffff_ffff_ffffn
    )
      throw new TypeError("Invalid stock level");
    return {
      sku: sku(raw.sku),
      available: raw.available,
      revision: raw.revision,
    };
  },
  fromMessage: ({ sku, available, revision }) => ({ sku, available, revision }),
  toMessage: (value) => value,
});

export const watchStock = rpcMethod(Inventory.method.watchStock, query, level);

if (import.meta.main) {
  const { reservationDemo, ReservationClient } = await import("./reservation");
  const { connectGrpc } = await import("stele-grpc/client");
  let port = 0;
  const app = reservationDemo((bound) => (port = bound));
  const service = new ReservationClient(() => connectGrpc({ port }));
  try {
    await app.listen(0);
    const { inventory } = service;
    const changes: StockLevel[] = [];
    for await (const event of inventory.watchStock(
      { sku: "A" },
      { credential: "Bearer alice" },
    )) {
      changes.push(event);
      if (changes.length === 2) break;
      await inventory.reserve(
        { sku: "A", quantity: 1 },
        { credential: "Bearer bob" },
      );
    }
    assert.deepEqual(changes, [
      { sku: "A", available: 1, revision: 0n },
      { sku: "A", available: 0, revision: 1n },
    ]);
  } finally {
    await service.stop().finally(() => app.stop());
  }
  process.stdout.write(
    "Observed the initial unit and its reservation on one gRPC channel\n",
  );
}
