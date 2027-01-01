import { Client, type Subscription as Common } from "./client";
import { decode } from "./codec";

export { SubscriptionMetrics } from "./client";
export type Subscription<T> = Common<T> & {
  maxRetries?: number;
  retryMs?: number;
  maxFrameBytes?: number;
};

const maxDelay = 2 ** 31 - 1;

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

class FetchClient<T> extends Client<T> {
  private readonly maxRetries: number;
  private readonly maxBytes: number;
  private delay: number;
  private failures = 0;

  constructor(options: Subscription<T>) {
    super(options);
    this.maxRetries = options.maxRetries ?? 3;
    this.maxBytes = options.maxFrameBytes ?? 65536;
    this.delay = options.retryMs ?? 3000;
  }

  async listen() {
    if (
      !Number.isSafeInteger(this.maxRetries) ||
      this.maxRetries < 0 ||
      !Number.isSafeInteger(this.maxBytes) ||
      this.maxBytes < 1 ||
      !Number.isSafeInteger(this.delay) ||
      this.delay < 0 ||
      this.delay > maxDelay
    )
      throw new RangeError("Invalid SSE fetch limits");
    while (!this.signal.aborted) {
      const result = await this.request();
      if (this.signal.aborted || result === "stop") return;
      if (result === "reset") {
        await this.reset();
        continue;
      }
      if (++this.failures > this.maxRetries)
        throw new Error("SSE network retries exhausted");
      await wait(this.delay, this.signal);
    }
  }

  private async request() {
    const headers = new Headers({ Accept: "text/event-stream" });
    if (this.confirmed) headers.set("Last-Event-ID", this.confirmed);
    const url = this.url();
    if (!url) return "stop";
    const response = await fetch(url, {
      headers,
      cache: "no-store",
      signal: this.signal,
    }).catch(() => undefined);
    if (!response) return "retry";
    const mime = response.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    if (
      this.signal.aborted ||
      response.status !== 200 ||
      mime !== "text/event-stream" ||
      !response.body
    ) {
      const stopped = this.signal.aborted || response.status === 204;
      try {
        await response.body?.cancel();
      } catch (error) {
        if (stopped && !this.cancelled(error)) throw error;
      }
      if (stopped) return "stop";
      if (response.status !== 200)
        throw new Error("SSE HTTP status " + response.status);
      throw new Error("Expected text/event-stream response body");
    }
    this.opened();
    try {
      return await this.read(response.body);
    } finally {
      this.disconnected();
    }
  }

  private async read(body: ReadableStream<Uint8Array>) {
    const reader = decode(body, this.maxBytes, (ms) => {
      this.delay = Math.min(ms, maxDelay);
    })[Symbol.asyncIterator]();
    let closing: Promise<unknown> | undefined;
    let cleanupFailure: { error: unknown } | undefined;
    const close = () => {
      closing ??= reader.return?.().catch((error: unknown) => {
        if (!this.cancelled(error)) cleanupFailure = { error };
      });
    };
    this.signal.addEventListener("abort", close, { once: true });
    let result = "stop";
    try {
      while (!this.signal.aborted) {
        const item = await reader.next().catch((error: unknown) => {
          if (error instanceof RangeError) throw error;
          return undefined;
        });
        if (!item || item.done || this.signal.aborted) {
          result = "retry";
          break;
        }
        const { event, data, lastEventId } = item.value;
        if (event === "reset") {
          result = "reset";
          break;
        }
        if (!this.options.events.includes(event)) continue;
        this.deliver(event, data, lastEventId);
        this.failures = 0;
      }
    } finally {
      this.signal.removeEventListener("abort", close);
      close();
      await closing;
    }
    // Report cleanup failures only if parsing and delivery succeeded.
    if (cleanupFailure) throw cleanupFailure.error;
    return result;
  }
}

export function subscribe<T>(options: Subscription<T>) {
  const client = new FetchClient(options);
  return client.start(() => client.listen());
}
