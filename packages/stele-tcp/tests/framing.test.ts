import { expect, test } from "vitest";
import { lengthPrefixed } from "stele-tcp";

const bytes = new TextEncoder();
const text = new TextDecoder();
const summer = Uint8Array.of(0, 0, 0, 5, 0xc3, 0xa9, 0x74, 0xc3, 0xa9);
const second = Uint8Array.of(0, 0, 0, 1, 66);

test("splits at every byte", () => {
  const encoded = lengthPrefixed.encode(bytes.encode("été"));
  expect([...encoded.slice(0, 4)]).toEqual([0, 0, 0, 5]);
  expect(encoded).toEqual(summer);
  for (let split = 1; split < encoded.length; split++) {
    const decoder = lengthPrefixed.decoder(5);
    const decoded: string[] = [];
    const emit = (body: Uint8Array) => decoded.push(text.decode(body));
    decoder.push(encoded.subarray(0, split), emit);
    expect(decoded).toEqual([]);
    expect(decoder.pending).toBe(true);
    decoder.push(encoded.subarray(split), emit);
    expect(decoded).toEqual(["été"]);
    expect(decoder.pending).toBe(false);
    decoder.finish();
  }
});

test("decodes multiple frames and a partial tail", () => {
  const a = lengthPrefixed.decoder(5);
  const b = lengthPrefixed.decoder(1);
  const decoded: string[] = [];
  const emit = (body: Uint8Array) => decoded.push(text.decode(body));
  a.push(Uint8Array.of(...summer, ...second, 0, 0), emit);
  expect(decoded).toEqual(["été", "B"]);
  expect(a.pending).toBe(true);
  expect(b.pending).toBe(false);
  b.push(second, emit);
  b.finish();
  a.push(summer.subarray(2), emit);
  a.finish();
  expect(decoded).toEqual(["été", "B", "B", "été"]);
});

test("owns partial bytes and emitted bodies when the caller reuses buffers", () => {
  const decoder = lengthPrefixed.decoder(5);
  const bodies: Uint8Array[] = [];
  const scratch = new Uint8Array(1);
  for (const byte of summer) {
    scratch[0] = byte;
    decoder.push(scratch, (body) => bodies.push(body));
  }
  scratch.fill(0);
  const chunk = second.slice();
  decoder.push(chunk, (body) => bodies.push(body));
  chunk.fill(0);
  decoder.finish();
  expect(bodies.map((body) => text.decode(body))).toEqual(["été", "B"]);
});

test("rejects bad lengths before allocating", () => {
  for (const n of [0, 6, 0xffff_ffff]) {
    const decoder = lengthPrefixed.decoder(5);
    const prefix = new Uint8Array(4);
    new DataView(prefix.buffer).setUint32(0, n);
    decoder.push(prefix.subarray(0, 3), () => expect.unreachable());
    expect(() =>
      decoder.push(prefix.subarray(3), () => expect.unreachable()),
    ).toThrow(RangeError);
  }
  expect(() => lengthPrefixed.encode(new Uint8Array())).toThrow(RangeError);
});

test("rejects truncated headers and bodies at end of stream", () => {
  for (let end = 1; end < summer.length; end++) {
    const decoder = lengthPrefixed.decoder(5);
    decoder.push(summer.subarray(0, end), () => expect.unreachable());
    expect(() => decoder.finish()).toThrow();
  }
});

test("requires a positive unsigned 32-bit frame limit", () => {
  for (const limit of [0, -1, 1.5, NaN, Infinity, 2 ** 32]) {
    expect(() => lengthPrefixed.decoder(limit)).toThrow(RangeError);
  }
});
