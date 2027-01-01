import { expect, it } from "vitest";
import { TcpWriter } from "../src/writer";

function fixture(
  writes: number[],
  limits = { maxQueuedFrames: 32, maxQueuedBytes: 262_144 },
) {
  const written: number[] = [];
  const failures: string[] = [];
  const metrics = {
    activeSessions: 1,
    queuedMessages: 0,
    queuedBytes: 0,
    rejected: 0,
    slowClosures: 0,
    errors: 0,
  };
  const writer = new TcpWriter(
    {
      write(bytes) {
        const accepted = writes.shift() ?? bytes.length;
        if (Number.isNaN(accepted)) throw new Error("socket error");
        if (accepted > 0) written.push(...bytes.subarray(0, accepted));
        return accepted;
      },
    },
    limits,
    (failure) => failures.push(failure),
    metrics,
  );
  return { writer, written, failures, metrics };
}

it("resumes from the first unwritten byte", () => {
  const { writer, written, metrics } = fixture([2, 0, 3]);
  writer.enqueue(Uint8Array.of(1, 2, 3, 4, 5));
  expect(written).toEqual([1, 2]);
  expect(metrics).toMatchObject({ queuedBytes: 3, queuedMessages: 1 });
  writer.drain();
  expect(metrics.queuedBytes).toBe(3);
  writer.drain();
  writer.drain();
  expect(written).toEqual([1, 2, 3, 4, 5]);
  expect(metrics).toMatchObject({ queuedBytes: 0, queuedMessages: 0 });
});

it("preserves queued frames when an encoder reuses its buffer", () => {
  const { writer, written } = fixture([0]);
  const buffer = Uint8Array.of(1, 2);
  writer.enqueue(buffer);
  buffer.set([3, 4]);
  writer.enqueue(buffer);
  writer.drain();
  expect(written).toEqual([1, 2, 3, 4]);
});

it("does not pin a large backing buffer for a short queued suffix", () => {
  const capacity: number[] = [];
  const written: number[] = [];
  const writer = new TcpWriter(
    {
      write(bytes) {
        if (bytes.length > 1) return bytes.length - 1;
        capacity.push(bytes.buffer.byteLength);
        written.push(bytes[0]!);
        return 1;
      },
    },
    { maxQueuedFrames: 2, maxQueuedBytes: 2 },
    () => {
      throw new Error("unexpected writer failure");
    },
  );
  const large = new Uint8Array(1_000_000);
  large[large.length - 1] = 7;
  large[0] = 9;
  writer.enqueue(large);
  writer.enqueue(large.subarray(0, 1));
  writer.drain();
  expect(written).toEqual([7, 9]);
  expect(capacity).toEqual([1, 1]);
});

it("cancels wholly unsent frames without splicing a partial frame", () => {
  const { writer, written, metrics } = fixture([0, 1, 2]);
  const started: string[] = [];
  function send(id: string, ...bytes: number[]) {
    writer.enqueue(Uint8Array.from(bytes), {
      id,
      onStart: () => started.push(id),
    });
  }
  send("a", 9);
  send("b", 1, 2, 3);
  send("c", 7);
  send("d", 4, 5);
  expect(started).toEqual([]);
  expect(writer.cancel("a")).toBe(true);
  writer.drain();
  expect(started).toEqual(["b"]);
  expect(writer.has("b")).toBe(true);
  expect(writer.cancel("b")).toBe(false);
  expect(writer.cancel("c")).toBe(true);
  expect(metrics).toMatchObject({ queuedBytes: 4, queuedMessages: 2 });
  writer.drain();
  expect(writer.has("b")).toBe(false);
  expect(started).toEqual(["b", "d"]);
  expect(written).toEqual([1, 2, 3, 4, 5]);
  expect(metrics).toMatchObject({ queuedBytes: 0, queuedMessages: 0 });
});

it.each([
  { maxQueuedFrames: 1, maxQueuedBytes: 8 },
  { maxQueuedFrames: 8, maxQueuedBytes: 2 },
])(
  "limits queued suffixes and closes only once ($maxQueuedFrames frames, $maxQueuedBytes bytes)",
  (limits) => {
    const { writer, metrics, failures, written } = fixture([1], limits);
    writer.enqueue(Uint8Array.of(1, 2, 3));
    expect(metrics).toMatchObject({ queuedBytes: 2, queuedMessages: 1 });
    writer.enqueue(Uint8Array.of(4));
    writer.drain();
    writer.enqueue(Uint8Array.of(5));
    writer.close();
    expect(failures).toEqual(["slow"]);
    expect(written).toEqual([1]);
    expect(metrics).toMatchObject({ queuedBytes: 0, queuedMessages: 0 });
  },
);

it.each([-1, NaN, 5])(
  "releases the queue after a failed write (%s)",
  (status) => {
    const { writer, failures, written, metrics } = fixture([1, status]);
    writer.enqueue(Uint8Array.of(1, 2));
    writer.enqueue(Uint8Array.of(3));
    writer.drain();
    writer.drain();
    writer.close();
    expect(failures).toEqual(["error"]);
    expect(written).not.toContain(3);
    expect(metrics).toMatchObject({ queuedBytes: 0, queuedMessages: 0 });
  },
);

it("frees blocked frames on close without a final drain", () => {
  const { writer, failures, written, metrics } = fixture([0]);
  writer.enqueue(Uint8Array.of(9));
  writer.close();
  writer.close();
  writer.drain();
  expect(failures).toEqual([]);
  expect(written).toEqual([]);
  expect(metrics).toMatchObject({ queuedBytes: 0, queuedMessages: 0 });
});
