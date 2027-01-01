import { describe, expect, it } from "vitest";
import { encode } from "stele-sse";
import { decode } from "../src/codec";

const utf8 = new TextEncoder();

function body(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

describe("SSE encoder", () => {
  it("preserves Vigie's reading bytes", () => {
    const data = { id: "100-0", temperature: 17, humidity: 32 };
    expect(
      encode({ id: "100-0", event: "reading", data }, JSON.stringify),
    ).toEqual(
      utf8.encode(
        'id: 100-0\nevent: reading\ndata: {"id":"100-0","temperature":17,"humidity":32}\n\n',
      ),
    );
  });

  it("frames every data line, including an empty last line", () => {
    const data = "a\rid: b\r\n c\n";
    expect(encode({ id: "", event: "note", retry: 0, data }, String)).toEqual(
      utf8.encode(
        "id: \nevent: note\nretry: 0\ndata: a\ndata: id: b\ndata:  c\ndata: \n\n",
      ),
    );
  });

  it.each([
    { id: "a\rb" },
    { id: "a\nb" },
    { id: "a\0b" },
    { event: "a\rb" },
    { event: "a\nb" },
  ])("rejects field injection %j", (field) => {
    expect(() => encode({ event: "note", data: "", ...field }, String)).toThrow(
      TypeError,
    );
  });

  it.each([-1, 1.5, Infinity, NaN, 1e22])(
    "rejects invalid retry %s",
    (retry) => {
      expect(() => encode({ event: "note", data: "", retry }, String)).toThrow(
        RangeError,
      );
    },
  );
});

describe("SSE decoder", () => {
  it("decodes every byte boundary", async () => {
    const bytes = utf8.encode(
      "\uFEFFid: 42\r\n: comment\revent: note\nunknown: x\ndata: été\r\ndata: suite\r\n\r\n" +
        "data:  next: value\r\rdata: incomplete\n",
    );
    for (let split = 0; split <= bytes.length; split++) {
      const stream = body(bytes.slice(0, split), bytes.slice(split));
      expect(await Array.fromAsync(decode(stream, 128))).toEqual([
        { event: "note", data: "été\nsuite", lastEventId: "42" },
        { event: "message", data: " next: value", lastEventId: "42" },
      ]);
    }
  });

  it("retains a long line split inside a multibyte character", async () => {
    const data = "à".repeat(300);
    const bytes = utf8.encode("data:" + data + "\n\n");
    const stream = body(bytes.slice(0, 256), bytes.slice(256));
    expect(await Array.fromAsync(decode(stream, 607))).toEqual([
      { event: "message", data, lastEventId: "" },
    ]);
  });

  it("keeps an id-only update, ignores NUL ids, and clears an empty id", async () => {
    const stream = body(
      utf8.encode(
        "id: 3\nevent: unused\n\nid: a\0b\ndata\n\nid\n\n\uFEFFdata: ignored\ndata: b\n\n",
      ),
    );
    expect(await Array.fromAsync(decode(stream, 64))).toEqual([
      { event: "message", data: "", lastEventId: "3" },
      { event: "message", data: "b", lastEventId: "" },
    ]);
  });

  it("applies digit-only retry lines even without a dispatched event", async () => {
    const retries: number[] = [];
    const stream = body(
      utf8.encode(
        "retry: 0020\n\nretry: -1\nretry: 1.5\nretry:  2\nretry:\nretry: 1e2\nretry: 0\r",
      ),
    );
    expect(
      await Array.fromAsync(decode(stream, 128, (ms) => retries.push(ms))),
    ).toEqual([]);
    expect(retries).toEqual([20, 0]);
  });

  it.each([0, -1, 0.1, Infinity, NaN])(
    "rejects an invalid byte budget %s",
    (limit) => {
      expect(() => decode(body(), limit)).toThrow(RangeError);
    },
  );

  it("resets the byte budget at each blank line", async () => {
    const stream = body(utf8.encode("\uFEFF\ndata:é\n\ndata:2\n\n"));
    expect(await Array.fromAsync(decode(stream, 9))).toHaveLength(2);
  });

  it.each(["data:é", ": a\n: b", "abcdefg"])(
    "bounds unfinished blocks in bytes before EOF %j",
    async (input) => {
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const byte of utf8.encode(input))
            controller.enqueue(Uint8Array.of(byte));
        },
        cancel() {
          cancelled = true;
        },
      });
      await expect(Array.fromAsync(decode(stream, 6))).rejects.toThrow(
        RangeError,
      );
      expect(cancelled).toBe(true);
      expect(stream.locked).toBe(false);
    },
  );

  it("dispatches at CR without waiting for another chunk and cancels on break", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(utf8.encode("data: a\r\r"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const data = [];
    for await (const event of decode(stream, 32)) {
      data.push(event.data);
      break;
    }
    expect(data).toEqual(["a"]);
    expect(cancelled).toBe(true);
    expect(stream.locked).toBe(false);
  });

  it("interrupts a pending read when the consumer returns", async () => {
    const stream = new ReadableStream<Uint8Array>();
    const events = decode(stream, 32)[Symbol.asyncIterator]();
    const read = events.next();
    expect(stream.locked).toBe(true);
    await events.return!();
    expect((await read).done).toBe(true);
    expect(stream.locked).toBe(false);
  });

  it("reports an oversized block and unlocks while cancellation is stalled", async () => {
    const cancelling = Promise.withResolvers<unknown>();
    const cleanup = Promise.withResolvers<void>();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(utf8.encode("data:x"));
      },
      cancel(reason) {
        cancelling.resolve(reason);
        return cleanup.promise;
      },
    });
    const failure = Array.fromAsync(decode(stream, 5)).catch(
      (error: unknown) => error,
    );
    try {
      const reason = await cancelling.promise;
      expect(reason).toBeInstanceOf(RangeError);
      expect(stream.locked).toBe(false);
      expect(await failure).toBe(reason);
    } finally {
      cleanup.resolve();
    }
  });
});
