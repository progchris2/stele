import type { Peer, SessionMetrics } from "stele-core";

type Limits = { maxQueuedMessages: number; maxQueuedBytes: number };
type Delivery = {
  authorize(): Promise<boolean>;
  current(): boolean;
};
type WriteOptions = { id?: string; delivery?: Delivery };
type Entry = WriteOptions & { frame: string; bytes: number };

/** A negative send status transfers ownership to Bun. Only later frames wait. */
export class SendQueue {
  private readonly entries: Entry[] = [];
  private bytes = 0;
  private blocked = false;
  private flushing = false;
  private closed = false;

  constructor(
    private readonly peer: Peer,
    private readonly limits: Limits,
    private readonly metrics?: SessionMetrics,
    private readonly end: (code: number) => void = (code) => peer.close(code),
    private readonly current: () => boolean = () => true,
  ) {}

  hasReply(id: string): boolean {
    return this.entries.some((entry) => entry.id === id);
  }

  write(frame: string, options: WriteOptions = {}): void {
    if (this.closed) return;
    if (!this.blocked && !this.flushing) {
      this.send(frame, options.delivery);
      return;
    }
    const bytes = Buffer.byteLength(frame);
    if (
      this.entries.length >= this.limits.maxQueuedMessages ||
      this.bytes + bytes > this.limits.maxQueuedBytes
    ) {
      if (this.metrics) this.metrics.slowClosures++;
      this.close();
      this.end(1013);
      return;
    }
    this.entries.push({ ...options, frame, bytes });
    this.bytes += bytes;
    if (this.metrics) {
      this.metrics.queuedMessages++;
      this.metrics.queuedBytes += bytes;
    }
  }

  drain(track?: (task: Promise<void>) => void): void {
    if (this.closed || !this.blocked) return;
    this.blocked = false;
    const task = this.flush();
    track?.(task);
  }

  close(): void {
    this.closed = true;
    if (this.metrics) {
      this.metrics.queuedMessages -= this.entries.length;
      this.metrics.queuedBytes -= this.bytes;
    }
    this.entries.length = 0;
    this.bytes = 0;
  }

  private async flush() {
    this.flushing = true;
    try {
      while (!this.blocked && this.entries.length) {
        const { frame, bytes, delivery } = this.entries[0]!;
        // Keep the head charged to both limits until the decision settles.
        const allowed =
          !delivery || (delivery.current() && (await delivery.authorize()));
        if (this.closed) return;
        this.entries.shift();
        this.bytes -= bytes;
        if (this.metrics) {
          this.metrics.queuedMessages--;
          this.metrics.queuedBytes -= bytes;
        }
        if (allowed) this.send(frame, delivery);
      }
    } catch {
      this.fail();
    } finally {
      this.flushing = false;
    }
  }

  private send(frame: string, delivery?: Delivery) {
    if (!this.current() || (delivery && !delivery.current())) return;
    try {
      const status = this.peer.send(frame);
      if (status === -1) this.blocked = true;
      else if (status === 0) this.fail();
    } catch {
      this.fail();
    }
  }

  private fail() {
    if (this.closed) return;
    if (this.metrics) this.metrics.errors++;
    this.close();
    this.end(1011);
  }
}
