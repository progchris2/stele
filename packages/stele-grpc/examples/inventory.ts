import { BinaryReader, WireType } from "@bufbuild/protobuf/wire";
import { messageCodec, rpcMethod } from "stele-grpc";
import {
  Inventory,
  ReceiptSchema,
  ReserveRequestSchema,
} from "./generated/inventory_pb";

export type Reservation = { sku: string; quantity: number };
export type Receipt =
  | { confirmed: true; reservationId: string }
  | { confirmed: false; reservationId?: string };

// Inventory queries and levels contain one string and optional unsigned scalars.
// Check tags and lengths before Protobuf-ES can coerce a mismatched field
// or discard the upper bits of a uint32 varint.
export function inventoryGuard(
  textField: number | undefined,
  scalarField?: number,
  max = 0xffff_ffff,
  revision?: number,
) {
  return (bytes: Uint8Array) => {
    const reader = new BinaryReader(bytes);
    const groups: number[] = [];
    function uint32() {
      const start = reader.pos;
      const value = reader.uint32();
      const size = reader.pos - start;
      if (size > 5 || (size === 5 && bytes[start + 4]! > 0x0f))
        throw new RangeError("Inventory uint32 overflow");
      return value;
    }
    while (reader.pos < reader.len) {
      const [number, wire] = reader.tag();
      if (
        !groups.length &&
        number === textField &&
        wire !== WireType.LengthDelimited
      )
        throw new TypeError("Invalid Inventory string field");
      if (!groups.length && number === revision && wire !== WireType.Varint)
        throw new TypeError("Invalid Inventory revision field");
      if (!groups.length && number === scalarField) {
        if (wire !== WireType.Varint || uint32() > max)
          throw new RangeError("Invalid Inventory scalar field");
      } else if (wire === WireType.LengthDelimited) {
        const size = uint32();
        if (size > reader.len - reader.pos)
          throw new RangeError("Truncated Inventory field");
        reader.pos += size;
      } else if (wire === WireType.StartGroup) {
        if (groups.length >= 100)
          throw new RangeError("Inventory group nesting limit");
        groups.push(number);
      } else if (wire === WireType.EndGroup) {
        if (groups.pop() !== number)
          throw new TypeError("Invalid Inventory group");
      } else {
        const value = reader.skip(wire, number);
        if (
          wire === WireType.Varint &&
          (value.length > 10 || (value.length === 10 && value[9]! > 1))
        )
          throw new RangeError("Inventory varint overflow");
      }
    }
    if (groups.length) throw new TypeError("Unterminated Inventory group");
  };
}

const request = messageCodec(ReserveRequestSchema, {
  validateBinary: inventoryGuard(
    ReserveRequestSchema.field.sku.number,
    ReserveRequestSchema.field.quantity.number,
    0xffff_ffff,
  ),
  parse(raw): Reservation {
    if (
      !raw ||
      typeof raw !== "object" ||
      Object.keys(raw).length !== 2 ||
      !("sku" in raw) ||
      typeof raw.sku !== "string" ||
      !/^[A-Z0-9-]{1,32}$/.test(raw.sku) ||
      !("quantity" in raw) ||
      typeof raw.quantity !== "number" ||
      !Number.isInteger(raw.quantity) ||
      raw.quantity < 1 ||
      raw.quantity > 0xffff_ffff
    )
      throw new TypeError("Invalid reservation");
    return { sku: raw.sku, quantity: raw.quantity };
  },
  fromMessage: ({ sku, quantity }) => ({ sku, quantity }),
  toMessage: (value) => value,
});

const receipt = messageCodec(ReceiptSchema, {
  validateBinary: inventoryGuard(
    ReceiptSchema.field.reservationId.number,
    ReceiptSchema.field.confirmed.number,
    1,
  ),
  parse(raw): Receipt {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("confirmed" in raw) ||
      typeof raw.confirmed !== "boolean" ||
      Object.keys(raw).some(
        (key) => key !== "confirmed" && key !== "reservationId",
      )
    )
      throw new TypeError("Invalid receipt");
    if (!("reservationId" in raw)) {
      if (raw.confirmed) throw new TypeError("Missing reservation ID");
      return { confirmed: false };
    }
    if (
      typeof raw.reservationId !== "string" ||
      !raw.reservationId.trim() ||
      !raw.reservationId.isWellFormed()
    )
      throw new TypeError("Invalid reservation ID");
    return { confirmed: raw.confirmed, reservationId: raw.reservationId };
  },
  fromMessage: ({ confirmed, reservationId }) =>
    reservationId === undefined ? { confirmed } : { confirmed, reservationId },
  toMessage: (value) => value,
});

export const reserve = rpcMethod(Inventory.method.reserve, request, receipt);
