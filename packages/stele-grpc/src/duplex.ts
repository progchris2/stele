import type { ClientHttp2Stream } from "node:http2";
import { Code } from "@connectrpc/connect";
import { GrpcError } from "./flow-control";

export interface BidiCall<I, O> {
  send(input: I): Promise<void>;
  end(): Promise<void>;
  readonly responses: AsyncIterable<O>;
  cancel(): void;
}

type Limits = {
  maxMessageBytes: number;
  maxQueuedMessages: number;
  maxQueuedBytes: number;
};

export function envelope<I>(
  encode: (input: I) => Uint8Array,
  input: I,
  limits: Limits,
  budget = Infinity,
) {
  let payload;
  try {
    payload = encode(input);
  } catch {
    throw new GrpcError(Code.InvalidArgument, false);
  }
  if (payload.length > limits.maxMessageBytes || payload.length + 5 > budget)
    throw new GrpcError(Code.ResourceExhausted, false);
  const frame = Buffer.allocUnsafe(5 + payload.length);
  frame[0] = 0;
  frame.writeUInt32BE(payload.length, 1);
  frame.set(payload, 5);
  return frame;
}

type Pending = { frame: Buffer; written: PromiseWithResolvers<void> };

// Include the write in flight in both budgets. There is only one native
// write at a time, independent of the response reader and its flow window.
export class RequestWriter<I> {
  private stream?: ClientHttp2Stream;
  private readonly queue: Pending[] = [];
  private bytes = 0;
  private ending?: PromiseWithResolvers<void>;
  private closed?: GrpcError;
  private writing = false;
  private transmitted = false;
  private encoding = false;
  private source?: AsyncIterator<I>;
  private check?: () => void;
  private reject?: (error: GrpcError) => void;

  constructor(
    private readonly encode: (input: I) => Uint8Array,
    private readonly limits: Limits,
  ) {}

  attach(
    stream: ClientHttp2Stream,
    check: () => void,
    reject: (error: GrpcError) => void,
  ) {
    this.stream = stream;
    this.check = check;
    this.reject = reject;
    this.flush();
  }

  private ensureWritable(size: number) {
    if (this.closed) throw this.closed;
    if (this.ending) throw new GrpcError(Code.FailedPrecondition, false);
    if (
      this.encoding ||
      this.queue.length >= this.limits.maxQueuedMessages ||
      this.bytes + size > this.limits.maxQueuedBytes
    )
      throw new GrpcError(Code.ResourceExhausted, false);
  }

  async send(input: I): Promise<void> {
    this.ensureWritable(5);
    // A user codec can re-enter send(), end() or cancel() synchronously.
    // Do not admit a nested write ahead of the frame being encoded.
    this.encoding = true;
    let frame;
    try {
      frame = envelope(
        this.encode,
        input,
        this.limits,
        this.limits.maxQueuedBytes - this.bytes,
      );
    } finally {
      this.encoding = false;
    }
    this.ensureWritable(frame.length);
    const written = Promise.withResolvers<void>();
    this.bytes += frame.length;
    this.queue.push({ frame, written });
    this.flush();
    return written.promise;
  }

  end(): Promise<void> {
    if (this.ending) return this.ending.promise;
    if (this.closed) return Promise.reject(this.closed);
    this.ending = Promise.withResolvers<void>();
    this.flush();
    return this.ending.promise;
  }

  private flush() {
    if (!this.stream || this.closed || this.writing) return;
    const item = this.queue[0];
    if (!item && !this.ending) return;
    this.writing = true;
    const failed = () => this.reject?.(new GrpcError(Code.Unavailable, true));
    try {
      this.check?.();
      if (!item) {
        this.stream.end(() => this.ending!.resolve());
        return;
      }
      // The peer can apply a message before the write callback runs.
      this.transmitted = true;
      this.stream.write(item.frame, (error?: Error | null) => {
        if (this.closed) return;
        if (error) return failed();
        this.bytes -= item.frame.length;
        this.queue.shift();
        this.writing = false;
        item.written.resolve();
        this.flush();
      });
    } catch {
      failed();
    }
  }

  async pump(input: AsyncIterable<I>) {
    try {
      const source = input[Symbol.asyncIterator]();
      this.source = source;
      // Opening the iterator itself can synchronously abort the call.
      if (this.closed) return this.closeSource();
      while (!this.closed) {
        const step = await source.next();
        if (this.closed) return;
        if (step.done) {
          delete this.source;
          await this.end();
          return;
        }
        await this.send(step.value);
      }
    } catch (error) {
      this.reject?.(
        error instanceof GrpcError
          ? error
          : new GrpcError(Code.InvalidArgument, true),
      );
    }
  }

  async finish<T>(result: Promise<T>): Promise<T> {
    try {
      const value = await result;
      this.close();
      return value;
    } catch (error) {
      const failure =
        error instanceof GrpcError ? error : new GrpcError(Code.Internal, true);
      this.close(failure);
      // A refused item can be definitive even when replaying the whole
      // request stream could repeat an earlier effect.
      if (this.transmitted && !failure.indeterminate)
        throw new GrpcError(failure.status, true, failure.tlsFailure);
      throw failure;
    }
  }

  close(error?: GrpcError) {
    if (this.closed) return;
    // Early OK trailers can interrupt writes admitted before end(). Only
    // subsequent sends should see the successful half-close as a precondition.
    const pending = error ?? new GrpcError(Code.Canceled, true);
    this.closed =
      !error && this.ending
        ? new GrpcError(Code.FailedPrecondition, false)
        : pending;
    for (const item of this.queue) item.written.reject(pending);
    this.queue.length = 0;
    this.bytes = 0;
    this.ending?.reject(pending);
    delete this.stream;
    delete this.check;
    delete this.reject;
    this.closeSource();
  }

  private closeSource() {
    const source = this.source;
    delete this.source;
    // Interrupt a producer blocked on next(). A caller-supplied iterator may
    // ignore return() forever, so it cannot gate the network's final status.
    if (source)
      void Promise.resolve()
        .then(async () => {
          let step = await source.return?.();
          while (step && !step.done) step = await source.next();
        })
        .catch(() => {});
  }
}
