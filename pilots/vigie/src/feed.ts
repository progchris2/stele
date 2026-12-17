import type { HttpContext } from "@stele/core";
import type { History } from "./history";

// One bounded Redis read per pull. Backpressure from the HTTP consumer stops polling.
export class ReadingFeed {
  private cursor: string;
  private readonly encoder = new TextEncoder();
  private readonly finished = Promise.withResolvers<void>();
  private active = false;
  private closed = false;
  private controller?: ReadableStreamDefaultController<Uint8Array>;
  private readonly onAbort = this.end.bind(this);
  private lastSent = Date.now();

  constructor(
    private readonly history: History,
    private readonly station: string,
    private readonly signal: AbortSignal,
    lastId: string,
  ) {
    this.cursor = lastId;
  }
  response(ctx: HttpContext) {
    const stream = new ReadableStream<Uint8Array>(this);
    return ctx.track(
      new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
          "X-Accel-Buffering": "no",
        },
      }),
      this.finished.promise,
    );
  }
  start(controller: ReadableStreamDefaultController<Uint8Array>) {
    this.controller = controller;
    this.signal.addEventListener("abort", this.onAbort, { once: true });
    if (this.signal.aborted) this.end();
    else this.send(": connected\n\n");
  }
  private send(value: string) {
    this.controller!.enqueue(this.encoder.encode(value));
    this.lastSent = Date.now();
  }
  async pull() {
    if (this.closed) return;
    this.active = true;
    try {
      while (!this.closed) {
        const samples = await this.history.after(this.station, this.cursor);
        if (this.closed) return;
        if (samples.length) {
          let frame = "";
          for (const sample of samples) {
            this.cursor = sample.id;
            frame +=
              "id: " +
              sample.id +
              "\nevent: reading\ndata: " +
              JSON.stringify(sample) +
              "\n\n";
          }
          this.send(frame);
          return;
        }
        if (Date.now() - this.lastSent >= 2000) {
          this.send(": keepalive\n\n");
          return;
        }
        await this.history.waitForPoll(this.station);
      }
    } catch {
      if (!this.closed) {
        this.send("event: unavailable\ndata: {}\n\n");
        this.end();
      }
    } finally {
      this.active = false;
      if (this.closed) this.finished.resolve();
    }
  }
  cancel() {
    this.finish(false);
    return this.finished.promise;
  }
  private end() {
    this.finish(true);
  }
  private finish(close: boolean) {
    if (this.closed) return;
    this.closed = true;
    this.signal.removeEventListener("abort", this.onAbort);
    if (close) this.controller?.close();
    if (!this.active) this.finished.resolve();
  }
}
