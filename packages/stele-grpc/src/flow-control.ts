import type { ClientHttp2Stream } from "node:http2";
import { Code } from "@connectrpc/connect";

export class GrpcError extends Error {
  constructor(
    readonly status: Code,
    readonly indeterminate: boolean,
    readonly tlsFailure?: "unknown-ca" | "wrong-name",
  ) {
    super(`gRPC ${Code[status]}`);
    this.name = "GrpcError";
  }
}

type Limits = {
  maxMessageBytes: number;
  maxQueuedMessages: number;
  maxQueuedBytes: number;
};

// Keep queued frames encoded. Reserve the entire announced size before
// allocation, including the 5-byte prefix. DATA can split or join envelopes.
export class Responses<O> implements AsyncIterableIterator<O> {
  private readonly queue: Buffer[] = [];
  private bytes = 0;
  private frame = Buffer.alloc(5);
  private offset = 0;
  private reader?: PromiseWithResolvers<void>;
  private readonly task: Promise<void>;
  private terminal = false;
  private cancelled?: Code;
  private deadline = Infinity;
  private parent: AbortSignal | undefined;
  private error?: unknown;
  private stream?: ClientHttp2Stream;
  readonly controller = new AbortController();

  constructor(
    private readonly limits: Limits,
    start: (sink: Responses<O>) => Promise<void>,
    private readonly decode: (bytes: Uint8Array) => O,
  ) {
    // Capture input and call options before the caller can reuse either object.
    this.task = start(this).then(
      () => this.finish(),
      (error) => this.finish(error),
    );
  }

  [Symbol.asyncIterator]() {
    return this;
  }

  setBudget(deadline: number, parent: AbortSignal | undefined) {
    this.deadline = deadline;
    this.parent = parent;
  }

  private interruption() {
    // The network listener is removed at trailers or local queue overflow.
    // Both the local and parent signals own buffered frames until delivery.
    if (this.cancelled) return this.cancelled;
    if (this.controller.signal.aborted || this.parent?.aborted)
      return Code.Canceled;
    if (Date.now() >= this.deadline) return Code.DeadlineExceeded;
  }

  get partial() {
    return this.offset > 0;
  }

  push(stream: ClientHttp2Stream, chunk: Buffer) {
    if (this.terminal || this.cancelled) return;
    this.stream = stream;
    const { maxMessageBytes, maxQueuedMessages, maxQueuedBytes } = this.limits;
    let start = 0;
    while (start < chunk.length) {
      if (this.offset < 5) {
        if (
          this.queue.length >= maxQueuedMessages ||
          this.bytes + 5 > maxQueuedBytes
        )
          throw new GrpcError(Code.ResourceExhausted, true);
        const size = Math.min(5 - this.offset, chunk.length - start);
        this.frame.set(chunk.subarray(start, start + size), this.offset);
        start += size;
        this.offset += size;
        if (this.offset < 5) break;
        if (this.frame[0] !== 0) throw new GrpcError(Code.Internal, true);
        const length = this.frame.readUInt32BE(1);
        if (
          length > maxMessageBytes ||
          this.bytes + length + 5 > maxQueuedBytes
        )
          throw new GrpcError(Code.ResourceExhausted, true);
        this.frame = Buffer.allocUnsafe(length + 5);
      }
      const size = Math.min(
        this.frame.length - this.offset,
        chunk.length - start,
      );
      this.frame.set(chunk.subarray(start, start + size), this.offset);
      start += size;
      this.offset += size;
      if (this.offset === this.frame.length) {
        this.bytes += this.frame.length;
        this.queue.push(this.frame);
        this.frame = Buffer.alloc(5);
        this.offset = 0;
      }
    }
    if (this.queue.length) {
      stream.pause();
      this.reader?.resolve();
    }
  }

  private finish(error?: unknown) {
    if (this.terminal) return;
    delete this.stream;
    if (!this.queue.length) this.parent = undefined;
    this.terminal = true;
    this.error = error;
    this.reader?.resolve();
  }

  discard(code: Code) {
    this.cancelled ??= code;
    this.parent = undefined;
    this.queue.length = 0;
    this.bytes = 0;
    this.frame = Buffer.alloc(5);
    this.offset = 0;
  }

  async next(): Promise<IteratorResult<O>> {
    if (this.reader) throw new GrpcError(Code.ResourceExhausted, false);
    while (!this.terminal && !this.queue.length) {
      this.reader = Promise.withResolvers<void>();
      this.stream?.resume();
      await this.reader.promise;
      delete this.reader;
    }
    const frame = this.queue.shift();
    if (frame) {
      this.bytes -= frame.length;
      // Decoding can run user validation synchronously past the timer or
      // trigger cancellation. Recheck before making the value observable.
      if (!this.interruption()) {
        try {
          const value = this.decode(frame.subarray(5));
          if (!this.interruption()) {
            if (this.terminal && !this.queue.length) this.parent = undefined;
            return { done: false, value };
          }
        } catch {
          // Only a public status crosses the client boundary.
        }
      }
      const code = this.interruption() ?? Code.Internal;
      await this.return();
      throw new GrpcError(code, true);
    }
    if (this.error) {
      const error = this.error;
      delete this.error;
      throw error;
    }
    return { done: true, value: undefined };
  }

  async return(): Promise<IteratorResult<O>> {
    this.discard(Code.Canceled);
    delete this.error;
    this.finish();
    this.controller.abort();
    await this.task;
    return { done: true, value: undefined };
  }
}
