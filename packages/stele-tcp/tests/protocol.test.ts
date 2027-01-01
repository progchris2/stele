import { expect, test } from "vitest";
import { lengthPrefixed, type TcpFraming } from "stele-tcp";
import {
  createProtocol,
  type RequestFrame,
  type ResponseFrame,
} from "../src/protocol";

const bytes = new TextEncoder();
const body = (value: unknown) => bytes.encode(JSON.stringify(value));
const call = {
  v: 1,
  type: "call",
  id: "c",
  operation: "reserve",
  input: null,
} as const;
const success = {
  v: 1,
  type: "result",
  id: "c",
  ok: true,
  value: null,
} as const;
const credential = "é".repeat(512);
const id = "é".repeat(64);

function read(direction: "request" | "response", raw: Uint8Array) {
  const decoded: unknown[] = [];
  const decoder = createProtocol()[direction].decoder();
  decoder.push(lengthPrefixed.encode(raw), (frame) => decoded.push(frame));
  decoder.finish();
  return decoded;
}

test("round-trips each request and refuses it as a response", () => {
  const protocol = createProtocol();
  const frames: RequestFrame[] = [
    { v: 1, type: "hello" },
    { v: 1, type: "hello", credential },
    call,
    {
      ...call,
      id,
      operation: id,
      commandId: id,
      deadlineMs: 1_799_000_000_123,
      input: { n: [1, false] },
    },
    { v: 1, type: "cancel", id },
  ];
  for (const frame of frames) {
    const encoded = protocol.request.encode(frame);
    expect(read("request", encoded.subarray(4))).toEqual([frame]);
    expect(() => read("response", body(frame))).toThrow();
    // @ts-expect-error Cannot send a request on the response codec.
    expect(() => protocol.response.encode(frame)).toThrow();
  }
});

test("round-trips ready, success and all six Core failures only as responses", () => {
  const protocol = createProtocol();
  const frames: ResponseFrame[] = [{ v: 1, type: "ready" }, success];
  for (const code of [
    "invalid",
    "denied",
    "overloaded",
    "unavailable",
    "cancelled",
    "internal",
  ] as const) {
    frames.push({ v: 1, type: "result", id, ok: false, code });
  }
  for (const frame of frames) {
    const encoded = protocol.response.encode(frame);
    expect(read("response", encoded.subarray(4))).toEqual([frame]);
    expect(() => read("request", body(frame))).toThrow();
    // @ts-expect-error Cannot send a response on the request codec.
    expect(() => protocol.request.encode(frame)).toThrow();
  }
});

test("rejects truncated or malformed frames", () => {
  for (const direction of ["request", "response"] as const) {
    const valid = direction === "request" ? call : success;
    expect(read(direction, body(valid))).toEqual([valid]);
    const invalidUtf8 = body({ ...valid, id: "Z" });
    invalidUtf8[invalidUtf8.indexOf(90)] = 0xff;
    for (const raw of [
      invalidUtf8,
      bytes.encode('{"v":'),
      body(null),
      body([]),
      body({ ...valid, v: 2 }),
      body({ ...valid, type: "other" }),
      body({ ...valid, tenant: "t" }),
      body({ ...valid, principal: {} }),
      body({ ...valid, extra: 1 }),
      bytes.encode(JSON.stringify(valid).replace("null", "1e999")),
    ]) {
      expect(() => read(direction, raw)).toThrow();
    }
  }
});

test("rejects invalid fields on both input and output", () => {
  const protocol = createProtocol();
  const invalid = ["", " ", id + "a", "\ud800", 7, null];
  const requests = [
    ...["id", "operation", "commandId"].flatMap((key) =>
      invalid.map((value) => ({ ...call, [key]: value })),
    ),
    ...[0, -1, 1.2, 2 ** 53, "1"].map((deadlineMs) => ({
      ...call,
      deadlineMs,
    })),
    ...[credential + "a", null, ""].map((credential) => ({
      v: 1,
      type: "hello",
      credential,
    })),
    { v: 1, type: "hello", tenant: "x" },
    { v: 1, type: "cancel", id: "" },
    { v: 1, type: "cancel", id, principal: {} },
    { ...call, input: undefined },
    { ...call, extra: true },
  ];
  const responses = [
    ...invalid.map((id) => ({ ...success, id })),
    { ...success, value: undefined },
    { ...success, code: "internal" },
    { ...success, ok: false, code: "invalid" },
    { ...success, ok: 1 },
    { v: 1, type: "result", id, ok: false, code: "toString" },
    { v: 1, type: "ready", principal: {} },
  ];
  for (const direction of ["request", "response"] as const) {
    for (const frame of direction === "request" ? requests : responses) {
      expect(() => read(direction, body(frame))).toThrow();
      expect(() => protocol[direction].encode(frame as never)).toThrow();
    }
  }
});

test("does not silently alter non-JSON values or allow envelope substitution", () => {
  const protocol = createProtocol();
  let conversions = 0;
  const coercible = {
    toJSON() {
      conversions++;
      return "substitute";
    },
  };
  for (const value of [
    { x: undefined },
    [NaN],
    Infinity,
    2n,
    Symbol(),
    () => 1,
    new Map([["sku", 123]]),
    new Number(Infinity),
    new Set([true]),
    new Date(0),
    new Uint8Array([1]),
    coercible,
    { [Symbol("lost")]: true },
    Object.assign([1], { lost: true }),
    Array(2),
  ]) {
    for (const payload of [value, { nested: [value] }]) {
      expect
        .soft(() => protocol.request.encode({ ...call, input: payload }))
        .toThrow();
      expect
        .soft(() => protocol.response.encode({ ...success, value: payload }))
        .toThrow();
    }
  }
  expect(conversions).toBe(0);
  const forged = { ...call, toJSON: () => ({ v: 1, type: "ready" }) };
  expect(() => protocol.request.encode(forged)).toThrow();
});

test("allows shared JSON data while bounding expansion and rejecting cycles", () => {
  const codec = createProtocol({ maxFrameBytes: 256 }).request;
  const item = Object.assign(Object.create(null), { sku: 123 });
  const frame = { ...call, input: [item, item] };
  expect(read("request", codec.encode(frame).subarray(4))).toEqual([frame]);

  let expanded: unknown = item;
  for (let i = 0; i < 20; i++) expanded = [expanded, expanded];
  expect(() => codec.encode({ ...call, input: expanded })).toThrow(RangeError);

  const loop: unknown[] = [];
  loop.push(loop);
  expect(() => codec.encode({ ...call, input: loop })).toThrow(TypeError);
});

test("validates the actual envelope sent even for changing accessors", () => {
  let reads = 0;
  const frame = {
    ...call,
    get id() {
      return ++reads === 1 ? "valid" : "";
    },
  };
  const encoded = createProtocol().request.encode(frame);
  expect(read("request", encoded.subarray(4))).toEqual([
    { ...call, id: "valid" },
  ]);
});

// Deliberately allow an extra byte so the protocol's independent guard is exercised.
const lines: TcpFraming = {
  encode(body) {
    const line = new Uint8Array(body.length + 1);
    line.set(body);
    line[body.length] = 10;
    return line;
  },
  decoder(maxFrameBytes) {
    const buffer = new Uint8Array(maxFrameBytes + 1);
    let used = 0;
    return {
      get pending() {
        return used !== 0;
      },
      push(chunk, emit) {
        for (const byte of chunk) {
          if (byte === 10) {
            const body = buffer.slice(0, used);
            used = 0;
            emit(body);
          } else {
            if (used === buffer.length) throw new RangeError();
            buffer[used++] = byte;
          }
        }
      },
      finish() {
        if (used) throw new TypeError();
      },
    };
  },
};

test("bounds bodies in both directions independently of the framing", () => {
  for (const framing of [lengthPrefixed, lines]) {
    const frame = { ...call, input: "été" };
    const maxFrameBytes = body(frame).length;
    const codec = createProtocol({ framing, maxFrameBytes }).request;
    const decoder = codec.decoder();
    const seen: RequestFrame[] = [];
    const encoded = codec.encode(frame);
    decoder.push(encoded.subarray(0, 1), () => expect.unreachable());
    expect(decoder.pending).toBe(true);
    decoder.push(encoded.subarray(1), (value) => seen.push(value));
    expect(decoder.pending).toBe(false);
    expect(seen).toEqual([frame]);
    const big = { ...frame, input: "été!" };
    expect(() => codec.encode(big)).toThrow(RangeError);
    expect(() =>
      decoder.push(framing.encode(body(big)), (value) => seen.push(value)),
    ).toThrow(RangeError);
    expect(seen).toEqual([frame]);
    expect(() => createProtocol({ framing, maxFrameBytes: NaN })).toThrow(
      RangeError,
    );
  }
});

test("uses a 64 KiB default body limit and forwards pending state", () => {
  const codec = createProtocol().request;
  const frame = {
    ...call,
    input: "a".repeat(65_536 - body({ ...call, input: "" }).length),
  };
  const encoded = codec.encode(frame);
  const decoder = codec.decoder();
  decoder.push(encoded.subarray(0, 1), () => expect.unreachable());
  expect(decoder.pending).toBe(true);
  decoder.push(encoded.subarray(1), () => expect(decoder.pending).toBe(false));
  decoder.finish();
  expect(() => codec.encode({ ...frame, input: frame.input + "a" })).toThrow(
    RangeError,
  );
});
