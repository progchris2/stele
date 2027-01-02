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

const request = messageCodec(ReserveRequestSchema, {
  // Protobuf-ES reads uint32 modulo 2^32. Reject overflow before decoding.
  validateBinary(bytes) {
    const reader = new BinaryReader(bytes);
    while (reader.pos < reader.len) {
      const [number, wire] = reader.tag();
      const value = reader.skip(wire, number);
      if (
        number === ReserveRequestSchema.field.quantity.number &&
        (wire !== WireType.Varint ||
          value.length > 5 ||
          (value.length === 5 && value[4]! > 0x0f))
      )
        throw new RangeError("Invalid reservation quantity");
    }
  },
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
