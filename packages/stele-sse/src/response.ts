import type { HttpContext } from "stele-core";
import { encode, type EventFrame } from "./codec";

export type SseOptions<T> = {
  serialize: (value: T) => string;
  heartbeatMs?: number;
  idleTimeoutSeconds?: number;
  maxFrameBytes?: number;
};

class SseBody<T> {
  readonly finished = Promise.withResolvers<void>();
  private readonly lifetime = new AbortController();
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private iterator?: AsyncIterator<EventFrame<T>>;
  private reading: Promise<void> | undefined;
  private chunk: Uint8Array | undefined;
  private wake: (() => void) | undefined;

  constructor(
    private readonly ctx: HttpContext,
    private readonly source: (
      signal: AbortSignal,
    ) => AsyncIterable<EventFrame<T>>,
    private readonly options: Required<SseOptions<T>>,
  ) {}

  start(controller: ReadableStreamDefaultController<Uint8Array>) {
    this.controller = controller;
    this.ctx.signal.addEventListener("abort", this.abort);
    this.ctx.draining.addEventListener("abort", this.abort);
    if (this.ctx.signal.aborted || this.ctx.draining.aborted) this.abort();
  }

  async pull() {
    if (this.lifetime.signal.aborted) return;
    if (!this.chunk) {
      // Only the current pull waits on a timer. The single next() wakes
      // whichever pull is active, even after many heartbeats.
      const { promise, resolve } = Promise.withResolvers<void>();
      this.wake = resolve;
      const timer = setTimeout(resolve, this.options.heartbeatMs);
      this.reading ??= Promise.resolve().then(() => this.read());
      await promise;
      clearTimeout(timer);
      this.wake = undefined;
    }
    if (this.lifetime.signal.aborted) return;
    if (this.chunk) {
      this.controller.enqueue(this.chunk);
      this.chunk = undefined;
      this.reading = undefined;
    } else {
      this.controller.enqueue(new Uint8Array([58, 10, 10])); // :\n\n
    }
  }

  private async read() {
    const { signal } = this.lifetime;
    if (signal.aborted) return;
    try {
      this.iterator ??= this.source(signal)[Symbol.asyncIterator]();
      if (signal.aborted) return;
      const item = await this.iterator.next();
      if (signal.aborted) return;
      if (item.done) return this.finish("eof");
      const chunk = encode(item.value, this.options.serialize);
      if (chunk.byteLength > this.options.maxFrameBytes)
        throw new RangeError("SSE frame too large");
      this.chunk = chunk;
      this.wake?.();
    } catch (error) {
      this.finish("error", error);
    }
  }

  cancel() {
    this.finish("cancel");
  }

  private readonly abort = () => this.finish("abort");

  private finish(end: "abort" | "cancel" | "eof" | "error", reason?: unknown) {
    if (this.lifetime.signal.aborted) return;
    this.ctx.signal.removeEventListener("abort", this.abort);
    this.ctx.draining.removeEventListener("abort", this.abort);
    if (end === "error") this.controller.error(reason);
    else if (end !== "cancel") this.controller.close();
    this.lifetime.abort();
    this.wake?.();

    // A custom iterator may finish return() before next(), or vice versa.
    const cleanup = Promise.resolve().then(() =>
      end === "eof" ? undefined : this.iterator?.return?.(),
    );
    void Promise.allSettled([this.reading, cleanup]).then(() =>
      this.finished.resolve(),
    );
  }
}

export function sse<T>(
  ctx: HttpContext,
  source: (signal: AbortSignal) => AsyncIterable<EventFrame<T>>,
  {
    serialize,
    heartbeatMs = 5000,
    idleTimeoutSeconds = 10,
    maxFrameBytes = 64 * 1024,
  }: SseOptions<T>,
): Response {
  if (
    !Number.isSafeInteger(idleTimeoutSeconds) ||
    idleTimeoutSeconds < 0 ||
    idleTimeoutSeconds > 255
  )
    throw new RangeError("Invalid HTTP idle timeout");
  if (
    !Number.isSafeInteger(heartbeatMs) ||
    heartbeatMs < 1 ||
    heartbeatMs > 2 ** 31 - 1 ||
    (idleTimeoutSeconds > 0 && heartbeatMs >= idleTimeoutSeconds * 1000)
  )
    throw new RangeError("Invalid SSE heartbeat interval");
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 3)
    throw new RangeError("SSE frame limit must fit a heartbeat");

  const headers = {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  };
  if (ctx.method === "HEAD") return new Response(null, { headers });
  const body = new SseBody(ctx, source, {
    serialize,
    heartbeatMs,
    idleTimeoutSeconds,
    maxFrameBytes,
  });
  const stream = new ReadableStream<Uint8Array>(body, { highWaterMark: 0 });
  return ctx.track(new Response(stream, { headers }), body.finished.promise);
}
