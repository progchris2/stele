import { expect, test } from "vitest";
import { createProtocol, type DatagramFrame } from "../src/protocol";

const codec = createProtocol();
const frame: DatagramFrame = {
  v: 1,
  type: "datagram",
  operation: "m",
  input: "",
};
const bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));

test("bounds the complete UTF-8 datagram", () => {
  const withProof = { ...frame, proof: "é" };
  const input = "🌊" + "a".repeat(1200 - bytes(withProof).length - 4);
  const exact = { ...withProof, input };
  const over = { ...withProof, input: input + "x" };
  expect(codec.encode(exact)).toEqual(bytes(exact));
  expect(codec.decode(bytes(exact))).toEqual(exact);
  expect(codec.encode(exact).byteLength).toBe(1200);
  expect(() => codec.encode(over)).toThrow();
  expect(() => codec.decode(bytes(over))).toThrow();
  expect(() => codec.decode(new Uint8Array())).toThrow();
  const smaller = createProtocol({ maxDatagramBytes: bytes(frame).length });
  expect(smaller.decode(smaller.encode(frame))).toEqual(frame);
  expect(() => smaller.encode(withProof)).toThrow();
  expect(() => smaller.decode(bytes(withProof))).toThrow();
});

test("bounds the operation and proof independently in UTF-8 bytes", () => {
  const exact = {
    ...frame,
    operation: "é".repeat(64),
    proof: "🌊".repeat(128),
  };
  expect(codec.decode(codec.encode(exact))).toEqual(exact);
  for (const bad of [
    { operation: exact.operation + "x" },
    { proof: exact.proof + "x" },
    { operation: "" },
    { proof: " " },
    { proof: 1 },
    { operation: "\ud800" },
  ]) {
    const packet = { ...frame, ...bad };
    expect(() => codec.encode(packet as DatagramFrame)).toThrow();
    expect(() => codec.decode(bytes(packet))).toThrow();
  }
});

test("refuses unknown fields, forged identity and invalid envelopes in both directions", () => {
  expect(codec.decode(codec.encode(frame))).toEqual(frame);
  for (const bad of [
    { ...frame, principal: { id: "fake" } },
    { ...frame, identity: "fake" },
    { ...frame, commandId: "x" },
    { ...frame, id: "x" },
    { ...frame, part: 1 },
    { ...frame, v: 2 },
    { ...frame, type: "call" },
    { ...frame, input: undefined },
    { ...frame, operation: undefined },
    {},
    null,
    [frame],
  ]) {
    expect(() => codec.encode(bad as DatagramFrame)).toThrow();
    expect(() => codec.decode(bytes(bad))).toThrow();
  }
});

test("rejects malformed, truncated or concatenated packets without leaking their contents", () => {
  const body = bytes({ ...frame, input: "secret" });
  const invalid = body.slice();
  invalid[invalid.length - 4] = 0xff;
  for (const packet of [
    invalid,
    body.slice(0, -1),
    new Uint8Array([...body, ...body]),
    new TextEncoder().encode(
      '{"v":1,"type":"datagram","operation":"m","input":1e999}',
    ),
  ]) {
    expect(() => codec.decode(packet)).toThrow(/^Invalid UDP datagram$/);
  }
  expect(codec.decode(body).input).toBe("secret");
});

test("only plain JSON data passes without silent conversion or omission", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  let expanded: unknown = {};
  for (let i = 0; i < 40; i++) expanded = [expanded, expanded];
  for (const input of [
    cycle,
    expanded,
    new Date(),
    new Map(),
    new Set(),
    new Uint8Array([0]),
    { x: undefined },
    [NaN],
    Infinity,
    -0,
    1n,
    () => 1,
    Symbol(),
    Array(1),
    Object.assign([1], { x: true }),
    { [Symbol()]: 1 },
    Object.defineProperty({}, "hidden", { value: "x" }),
    {
      get x() {
        throw new Error("secret");
      },
    },
    { toJSON: () => 1 },
  ])
    expect(() => codec.encode({ ...frame, input })).toThrow(
      /^Invalid UDP datagram$/,
    );
  const shared = { value: true };
  const input = [null, 0, "x", shared, shared, { ["__proto__"]: false }];
  expect(codec.decode(codec.encode({ ...frame, input })).input).toEqual(input);
});
