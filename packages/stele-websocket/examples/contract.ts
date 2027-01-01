import type { Method } from "stele-websocket/client";

export type Reservation = { sku: string };
export type Availability = Reservation & { remaining: number };
export type Receipt = Availability & { confirmed: boolean };

function fields(raw: unknown, names: string[]) {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).length !== names.length ||
    !names.every((name) => Object.hasOwn(raw, name))
  )
    throw new TypeError("Invalid reservation fields");
  return raw as Record<string, unknown>;
}

function sku(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Z0-9-]{1,32}$/.test(value))
    throw new TypeError("Invalid SKU");
  return value;
}

export function parseAvailability(raw: unknown): Availability {
  const item = fields(raw, ["sku", "remaining"]);
  const { remaining } = item;
  if (
    typeof remaining !== "number" ||
    !Number.isSafeInteger(remaining) ||
    remaining < 0
  )
    throw new TypeError("Invalid stock count");
  return { sku: sku(item.sku), remaining };
}

export const reserve: Method<Reservation, Receipt> = {
  name: "reserve",
  parseInput(raw) {
    return { sku: sku(fields(raw, ["sku"]).sku) };
  },
  parseOutput(raw) {
    const { sku, remaining, confirmed } = fields(raw, [
      "sku",
      "remaining",
      "confirmed",
    ]);
    if (typeof confirmed !== "boolean")
      throw new TypeError("Invalid confirmation");
    return { ...parseAvailability({ sku, remaining }), confirmed };
  },
};
