import type { SessionMetrics } from "stele-core";

type Limits = { maxQueuedFrames: number; maxQueuedBytes: number };
type Options = { id?: string; onStart?(): void };
type Entry = Options & { remaining: Uint8Array; started: boolean };

/** A positive write commits exactly that prefix. Only drain retries a short write. */
export class TcpWriter {
  private readonly queue: Entry[] = [];
  private bytes = 0;
  private closed = false;

  constructor(
    private readonly socket: { write(bytes: Uint8Array): number },
    private readonly limits: Limits,
    private readonly onFailure: (reason: "slow" | "error") => void,
    private readonly metrics?: SessionMetrics,
  ) {}

  get pending(): boolean {
    return this.queue.length > 0;
  }

  has(id: string): boolean {
    return this.queue.some((entry) => entry.id === id);
  }

  /** Check that even a zero-byte write would fit before attempting optional traffic. */
  canQueue(bytes: number): boolean {
    return (
      !this.closed &&
      this.queue.length < this.limits.maxQueuedFrames &&
      this.bytes + bytes <= this.limits.maxQueuedBytes
    );
  }

  enqueue(frame: Uint8Array, options: Options = {}): void {
    if (this.closed) return;
    const entry = { ...options, remaining: frame, started: false };
    if (!this.pending) this.write(entry);
    if (this.closed || !entry.remaining.byteLength) return;
    if (!this.canQueue(entry.remaining.byteLength)) {
      this.fail("slow");
      return;
    }
    // Own the queued suffix even if a shared encoder reuses its whole buffer.
    entry.remaining = new Uint8Array(entry.remaining);
    this.queue.push(entry);
    this.charge(1, entry.remaining.byteLength);
  }

  /** Once a prefix has reached the stream, even a cancelled frame must finish. */
  cancel(id: string): boolean {
    const index = this.queue.findIndex((entry) => entry.id === id);
    if (index < 0 || this.queue[index]!.started) return false;
    const [entry] = this.queue.splice(index, 1);
    this.charge(-1, -entry!.remaining.byteLength);
    return true;
  }

  drain(): void {
    while (this.pending) {
      const entry = this.queue[0]!;
      const before = entry.remaining.byteLength;
      this.write(entry);
      if (this.closed) return;
      const after = entry.remaining.byteLength;
      this.charge(after ? 0 : -1, after - before);
      if (after) {
        // Compact geometrically so many tiny writes still cost linear time.
        if (after <= entry.remaining.buffer.byteLength / 2)
          entry.remaining = new Uint8Array(entry.remaining);
        return;
      }
      this.queue.shift();
    }
  }

  close(): void {
    this.closed = true;
    this.charge(-this.queue.length, -this.bytes);
    this.queue.length = 0;
  }

  private charge(frames: number, bytes: number) {
    this.bytes += bytes;
    if (this.metrics) {
      this.metrics.queuedMessages += frames;
      this.metrics.queuedBytes += bytes;
    }
  }

  private write(entry: Entry) {
    try {
      const count = this.socket.write(entry.remaining);
      if (
        !Number.isInteger(count) ||
        count < 0 ||
        count > entry.remaining.byteLength
      )
        return this.fail("error");
      if (!count) return;
      entry.remaining = entry.remaining.subarray(count);
      if (!entry.started) {
        entry.started = true;
        entry.onStart?.();
      }
    } catch {
      this.fail("error");
    }
  }

  private fail(reason: "slow" | "error") {
    if (this.closed) return;
    this.close();
    this.onFailure(reason);
  }
}
