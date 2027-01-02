import { messageCodec, rpcMethod } from "stele-grpc";
import {
  Inventory,
  StockLevelSchema,
} from "../examples/generated/inventory_pb";
import { watchStock, type StockLevel } from "../examples/watch-stock";

// Keep the large payload used to exercise flow control out of the public
// example's SKU domain. Both peers validate the complete synthetic value.
export const largeSku = "A".repeat(32_768);
export const largeStock = rpcMethod(
  Inventory.method.watchStock,
  watchStock.input,
  messageCodec(StockLevelSchema, {
    parse(raw): StockLevel {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("sku" in raw) ||
        raw.sku !== largeSku ||
        !("available" in raw) ||
        raw.available !== 1 ||
        !("revision" in raw) ||
        typeof raw.revision !== "bigint" ||
        raw.revision < 0n
      )
        throw new TypeError("Invalid load probe");
      return { sku: largeSku, available: 1, revision: raw.revision };
    },
    fromMessage: ({ sku, available, revision }) => ({
      sku,
      available,
      revision,
    }),
    toMessage: (value) => value,
  }),
);
