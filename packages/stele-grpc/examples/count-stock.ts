import assert from "node:assert/strict";
import { OperationError } from "stele-core";
import { messageCodec, rpcMethod } from "stele-grpc";
import {
  CountLineSchema,
  CountSummarySchema,
  Inventory,
} from "./generated/inventory_pb";
import { inventoryGuard, reserve } from "./inventory";

export type CountLine = { sku: string; quantity: number };
export type CountSummary = { total: bigint };
const maximum = 0xffff_ffff_ffff_ffffn;

export function addQuantity(total: bigint, quantity: number) {
  const next = total + BigInt(quantity);
  if (next > maximum) throw new OperationError("invalid");
  return next;
}

const line = messageCodec(CountLineSchema, {
  validateBinary: inventoryGuard(
    CountLineSchema.field.sku.number,
    CountLineSchema.field.quantity.number,
  ),
  parse: reserve.input.parse,
  fromMessage: ({ sku, quantity }) => ({ sku, quantity }),
  toMessage: (value) => value,
});
const summary = messageCodec(CountSummarySchema, {
  validateBinary: inventoryGuard(
    undefined,
    undefined,
    undefined,
    CountSummarySchema.field.total.number,
  ),
  parse(raw): CountSummary {
    if (
      !raw ||
      typeof raw !== "object" ||
      Object.keys(raw).length !== 1 ||
      !("total" in raw) ||
      typeof raw.total !== "bigint" ||
      raw.total < 0n ||
      raw.total > maximum
    )
      throw new TypeError("Invalid stock total");
    return { total: raw.total };
  },
  fromMessage: ({ total }) => ({ total }),
  toMessage: (value) => value,
});

export const countStock = rpcMethod(Inventory.method.countStock, line, summary);

if (import.meta.main) {
  const { reservationDemo, ReservationClient } = await import("./reservation");
  const { connectGrpc } = await import("stele-grpc/client");
  let port = 0;
  const app = reservationDemo((bound) => (port = bound));
  const service = new ReservationClient(() => connectGrpc({ port }));
  async function* lines() {
    for (const quantity of [2, 3, 5]) yield { sku: "A", quantity };
  }
  try {
    await app.listen(0);
    const result = await service.inventory.countStock(lines(), {
      credential: "Bearer alice",
    });
    assert.equal(result.total, 10n);
    process.stdout.write("Counted 10 units in three lines\n");
  } finally {
    await service.stop().finally(() => app.stop());
  }
}
