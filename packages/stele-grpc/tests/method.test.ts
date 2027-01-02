import { describe, expect, it } from "vitest";
import { operation, OperationHandler } from "stele-core";
import { messageCodec, rpcMethod, unary, type RpcMethod } from "stele-grpc";
import {
  create,
  createFileRegistry,
  type DescMethodUnary,
} from "@bufbuild/protobuf";
import {
  FileDescriptorProtoSchema,
  UInt64ValueSchema,
} from "@bufbuild/protobuf/wkt";
import {
  Inventory,
  ReceiptSchema,
  ReserveRequestSchema,
} from "../examples/generated/inventory_pb";
import { reserve, type Reservation, type Receipt } from "../examples/inventory";
import { indexRoutes } from "../src/method";

class Reserve extends OperationHandler<Reservation, Receipt> {
  async handle(): Promise<Receipt> {
    return { confirmed: false };
  }
}
const binding = operation({
  name: "allocate",
  parse: reserve.input.parse,
  handler: Reserve,
  access: "public",
});

describe("gRPC methods", () => {
  it("rejects duplicate paths and mismatched methods before bind", () => {
    const route = unary(reserve, binding);
    expect(
      indexRoutes([route]).get("/stele.inventory.v1.Inventory/Reserve")?.binding
        .name,
    ).toBe("allocate");
    expect(() => indexRoutes([route, unary(reserve, binding)])).toThrow(
      /duplicate/i,
    );
    const wrong = {
      ...reserve,
      descriptor: Inventory.method.watchStock,
    } as unknown as typeof reserve;
    expect(() => unary(wrong, binding)).toThrow();
    expect(() =>
      rpcMethod(
        Inventory.method.reserve,
        reserve.output as never,
        reserve.output,
      ),
    ).toThrow();
    expect(() => indexRoutes([{ ...route, method: wrong }])).toThrow();
  });

  it("keeps the descriptor cardinality for streaming methods", () => {
    for (const [descriptor, expected] of [
      [Inventory.method.watchStock, "server"],
      [Inventory.method.countStock, "client"],
      [Inventory.method.checkStock, "bidi"],
    ] as const) {
      const passthrough = (value: unknown) => value;
      const method = rpcMethod(
        descriptor,
        messageCodec(descriptor.input, {
          parse: passthrough,
          fromMessage: passthrough,
          toMessage: () => ({}),
        }),
        messageCodec(descriptor.output, {
          parse: passthrough,
          fromMessage: passthrough,
          toMessage: () => ({}),
        }),
      );
      expect(method.kind).toBe(expected);
      expect(() =>
        unary(method as unknown as typeof reserve, binding),
      ).toThrow();
    }
  });

  it("supports another service and preserves uint64 without converting to number", () => {
    const file = UInt64ValueSchema.file;
    const registry = createFileRegistry(
      create(FileDescriptorProtoSchema, {
        name: "counter.proto",
        package: "demo",
        syntax: "proto3",
        dependency: [file.proto.name!],
        service: [
          {
            name: "Counter",
            method: [
              {
                name: "Echo",
                inputType: ".google.protobuf.UInt64Value",
                outputType: ".google.protobuf.UInt64Value",
              },
            ],
          },
        ],
      }),
      () => file,
    );
    const descriptor = registry.getService("demo.Counter")!.method
      .echo as DescMethodUnary<
      typeof UInt64ValueSchema,
      typeof UInt64ValueSchema
    >;
    const counter = messageCodec(UInt64ValueSchema, {
      parse(value) {
        if (
          typeof value !== "bigint" ||
          value < 0n ||
          value > 0xffff_ffff_ffff_ffffn
        )
          throw new RangeError();
        return value;
      },
      fromMessage: (message) => message.value,
      toMessage: (value) => ({ value }),
    });
    const echo: RpcMethod<bigint, bigint, "unary"> = rpcMethod(
      descriptor,
      counter,
      counter,
    );
    expect(echo.path).toBe("/demo.Counter/Echo");
    expect(echo.output.decode(echo.input.encode(9_007_199_254_740_993n))).toBe(
      9_007_199_254_740_993n,
    );
    expect(() => echo.input.encode(1n << 64n)).toThrow();
  });
});

describe("Inventory conversions", () => {
  it.each([
    ["input", "fixed32 sku hiding a quantity", [13, 1, 65, 16, 1]],
    ["input", "length-delimited quantity", [10, 1, 65, 18, 1, 0]],
    ["output", "length-delimited confirmation", [10, 1, 18, 1, 65]],
    ["output", "varint reservation ID", [8, 1, 16, 1, 65]],
    ["input", "oversized sku length", [10, 129, 128, 128, 128, 16, 65, 16, 1]],
    ["output", "oversized ID length", [8, 1, 18, 129, 128, 128, 128, 16, 65]],
    ["output", "oversized unknown length", [26, 129, 128, 128, 128, 16, 65]],
    [
      "output",
      "oversized length in an unknown group",
      [27, 10, 129, 128, 128, 128, 16, 65, 28],
    ],
    ["output", "mismatched group tags", [27, 36]],
    ["output", "unterminated group", [27]],
    [
      "output",
      "overflowing unknown varint",
      [24, 128, 128, 128, 128, 128, 128, 128, 128, 128, 2],
    ],
    ["input", "overflowing tag", [138, 128, 128, 128, 16, 1, 65, 16, 1]],
    ["output", "overflowing tag", [136, 128, 128, 128, 16, 1, 18, 1, 65]],
    ["output", "zero tag", [0, 1]],
    ["input", "truncated tag", [10, 1, 65, 16, 1, 128]],
    ["output", "non-boolean confirmation", [8, 2, 18, 1, 65]],
  ] as const)("rejects %s with %s before decoding", (direction, _, wire) => {
    const bytes = Uint8Array.from(wire);
    expect(() => reserve[direction].decode(bytes)).toThrow();
    expect(() => reserve[direction].validateBinary?.(bytes)).toThrow();
  });

  it("allows unrelated varints, fixed fields and delimited data on either message", () => {
    const extra = [
      24, 129, 128, 128, 128, 16, 33, 1, 2, 3, 4, 5, 6, 7, 8, 42, 3, 13, 1, 65,
      53, 1, 2, 3, 4, 59, 13, 1, 2, 3, 4, 60,
    ];
    expect(
      reserve.input.decode(Uint8Array.of(...extra, 10, 1, 65, 16, 1)),
    ).toStrictEqual({ sku: "A", quantity: 1 });
    expect(
      reserve.output.decode(Uint8Array.of(8, 1, ...extra, 18, 1, 65)),
    ).toStrictEqual({ confirmed: true, reservationId: "A" });
  });

  it("rejects a wire quantity of 2^32 + 1 before it can wrap to one unit", () => {
    const bytes = Uint8Array.of(10, 1, 65, 16, 0x81, 0x80, 0x80, 0x80, 0x10);
    expect(() => reserve.input.decode(bytes)).toThrow();
  });

  it("projects only business fields and accepts additive wire changes", () => {
    const input = { sku: "A", quantity: 0xffff_ffff };
    const bytes = reserve.input.encode(input);
    expect(
      reserve.input.decode(Uint8Array.from([...bytes, 0x18, 1])),
    ).toStrictEqual(input);
    expect(reserve.input.toMessage(input)).toEqual(
      create(ReserveRequestSchema, input),
    );
    expect(() => reserve.input.fromMessage(create(ReceiptSchema))).toThrow();
    expect(() => reserve.input.decode(Uint8Array.of(10, 4, 65))).toThrow();
  });

  it.each([0, -1, 1.5, 0x1_0000_0000, NaN, Infinity])(
    "rejects invalid quantity %s in both directions",
    (quantity) => {
      const input = { sku: "A", quantity };
      expect(() => reserve.input.encode(input)).toThrow();
      expect(() =>
        reserve.input.fromMessage(create(ReserveRequestSchema, input)),
      ).toThrow();
    },
  );

  it("rejects incomplete or forged business input", () => {
    expect(() => reserve.input.decode(Uint8Array.of(10, 1, 65))).toThrow();
    for (const input of [
      { sku: "A" },
      { quantity: 1 },
      { sku: "", quantity: 1 },
      { sku: "A", quantity: 1, tenant: "north" },
    ]) {
      expect(() => reserve.input.parse(input)).toThrow();
    }
  });

  it("only lets a refusal omit its identifier", () => {
    const receipt = { confirmed: true, reservationId: "r1" };
    expect(reserve.output.decode(reserve.output.encode(receipt))).toStrictEqual(
      receipt,
    );
    expect(reserve.output.decode(new Uint8Array())).toStrictEqual({
      confirmed: false,
    });
    expect(() => reserve.output.decode(Uint8Array.of(8, 1))).toThrow();
    for (const invalid of [
      {},
      { confirmed: true },
      { confirmed: true, reservationId: "" },
      { confirmed: "false" },
    ]) {
      expect(() => reserve.output.parse(invalid)).toThrow();
    }
  });
});
