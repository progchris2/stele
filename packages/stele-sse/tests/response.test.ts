import {
  Application,
  Controller,
  HttpContext,
  InMemoryLoggerAdapter,
  Middleware,
  type Next,
  RouteGroup,
  Service,
  type Router,
} from "stele-core";
import { describe, expect, it, vi } from "vitest";
import { sse, type EventFrame } from "stele-sse";

const url = "http://local/events";
const frame = { event: "n", data: "é" };
const options = { serialize: String };

function context(method = "GET", signal?: AbortSignal) {
  return new HttpContext<string>(
    new Request(url, { method, ...(signal ? { signal } : {}) }),
    {},
    new URLSearchParams(),
    "test",
    "/events",
  );
}

async function* sample() {
  yield frame;
}

describe("SSE response", () => {
  it("does not open a producer for HEAD", () => {
    let opened = 0;
    const response = sse(
      context("HEAD"),
      () => {
        opened++;
        return sample();
      },
      options,
    );
    expect(opened).toBe(0);
    expect(response.body).toBeNull();
    expect(response.headers.get("content-type")).toBe(
      "text/event-stream; charset=utf-8",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
  });

  it("applies the limit to the complete UTF-8 frame", async () => {
    // 9 bytes for the event line, 6 for the data prefix, 2 for é and 2 LF.
    const response = sse(context(), sample, { ...options, maxFrameBytes: 19 });
    expect(response.headers.get("content-type")).toBe(
      "text/event-stream; charset=utf-8",
    );
    expect(await response.text()).toBe("event: n\ndata: é\n\n");
    const oversized = sse(context(), sample, { ...options, maxFrameBytes: 18 });
    await expect(oversized.text()).rejects.toThrow(RangeError);
  });

  it("rejects a frame one byte over the default budget", async () => {
    const response = sse(context(), sample, {
      serialize: () => "x".repeat(65520),
    });
    await expect(response.text()).rejects.toThrow(RangeError);
  });

  it.each([
    { heartbeatMs: 10000 },
    { heartbeatMs: 1000, idleTimeoutSeconds: 1 },
    { idleTimeoutSeconds: 4 },
    { idleTimeoutSeconds: -1 },
    { idleTimeoutSeconds: 256 },
    { heartbeatMs: 0 },
    { heartbeatMs: 1.5 },
    { heartbeatMs: 2 ** 31, idleTimeoutSeconds: 0 },
    { maxFrameBytes: 0 },
    { maxFrameBytes: 2 },
    { maxFrameBytes: NaN },
  ])("rejects unsafe limits %j", (limits) => {
    expect(() => sse(context(), sample, { ...options, ...limits })).toThrow(
      RangeError,
    );
  });

  it("allows a strict margin or a disabled HTTP idle timeout", async () => {
    for (const [heartbeatMs, idleTimeoutSeconds] of [
      [999, 1],
      [11000, 0],
    ] as const) {
      const response = sse(context(), sample, {
        ...options,
        heartbeatMs,
        idleTimeoutSeconds,
      });
      expect(await response.text()).toBe("event: n\ndata: é\n\n");
    }
  });

  it("never overlaps pulls", async () => {
    let pending = 0;
    let maxPending = 0;
    let reads = 0;
    const source = () => ({
      [Symbol.asyncIterator]() {
        return {
          async next() {
            reads++;
            maxPending = Math.max(maxPending, ++pending);
            await Promise.resolve();
            pending--;
            return { done: false as const, value: frame };
          },
        };
      },
    });
    const reader = sse(context(), source, options).body!.getReader();
    try {
      await Promise.resolve();
      expect(reads).toBe(0);
      const results = await Promise.all([
        reader.read(),
        reader.read(),
        reader.read(),
      ]);
      expect(results.every(({ done }) => !done)).toBe(true);
      await Promise.resolve();
      expect(maxPending).toBe(1);
      expect(reads).toBe(3);
    } finally {
      await reader.cancel();
    }
  });

  it("shares one read across heartbeats and buffers no comments for a stalled client", async () => {
    const next = Promise.withResolvers<IteratorResult<EventFrame<string>>>();
    const subscriptions = vi.spyOn(next.promise, "then");
    let reads = 0;
    const source = () => ({
      [Symbol.asyncIterator]() {
        return {
          next() {
            reads++;
            return next.promise;
          },
        };
      },
    });
    vi.useFakeTimers();
    const reader = sse(context(), source, options).body!.getReader();
    try {
      for (let i = 0; i < 10; i++) {
        const read = reader.read();
        await vi.advanceTimersByTimeAsync(5000);
        const { value } = await read;
        expect(new TextDecoder().decode(value)).toMatch(/^:[^\n]*\n\n$/);
      }
      expect(vi.getTimerCount()).toBe(0);
      expect(subscriptions.mock.calls.length).toBeLessThanOrEqual(1);
      await vi.advanceTimersByTimeAsync(60000);
      next.resolve({ done: false, value: frame });
      await vi.advanceTimersByTimeAsync(0);
      const { value } = await reader.read();
      expect(new TextDecoder().decode(value)).toBe("event: n\ndata: é\n\n");
      expect(reads).toBe(1);
    } finally {
      next.resolve({ done: true, value: undefined });
      subscriptions.mockRestore();
      await reader.cancel();
      vi.useRealTimers();
    }
  });

  it("propagates a producer error to the reader", async () => {
    const failure = new Error("producer failed");
    async function* failing() {
      yield frame;
      throw failure;
    }
    const reader = sse(context(), failing, options).body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await expect(reader.read()).rejects.toBe(failure);
  });

  it("does not start an already cancelled request", async () => {
    let opened = 0;
    const response = sse(
      context("GET", AbortSignal.abort()),
      () => {
        opened++;
        return sample();
      },
      options,
    );
    expect(await response.text()).toBe("");
    expect(opened).toBe(0);
  });

  it("wakes a pending pull and stops the heartbeat on request abort", async () => {
    const client = new AbortController();
    const entered = Promise.withResolvers<AbortSignal>();
    const gate = Promise.withResolvers<void>();
    async function* source(signal: AbortSignal) {
      entered.resolve(signal);
      await gate.promise;
      yield frame;
    }
    vi.useFakeTimers();
    const reader = sse(
      context("GET", client.signal),
      source,
      options,
    ).body!.getReader();
    try {
      const read = reader.read();
      const signal = await entered.promise;
      client.abort();
      expect(signal.aborted).toBe(true);
      expect((await read).done).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      gate.resolve();
      await reader.cancel();
      vi.useRealTimers();
    }
  });
});

it("releases tracked work when middleware discards an unread SSE body", async () => {
  class Replace extends Middleware {
    async handle(_ctx: HttpContext, next: Next) {
      const response = await next.run();
      await response.body?.cancel();
      return new Response(null, { status: 204 });
    }
  }
  class Events extends Controller {
    events(ctx: HttpContext) {
      return sse(ctx, sample, options);
    }
  }
  class Routes extends RouteGroup {
    override readonly middleware = [Replace];
    register(router: Router) {
      router.get("/events", Events, "events");
    }
  }
  class App extends Application {
    override readonly groups = [Routes];
  }
  const app = new App({ logger: new InMemoryLoggerAdapter("error") });
  await app.start();
  try {
    const response = await app.fetch(new Request(url));
    expect(response.status).toBe(204);
    await vi.waitFor(() => expect(app.hasPendingWork()).toBe(false));
  } finally {
    await app.stop();
  }
});

it.each(["drain", "cancel"])(
  "keeps the scope until the last read completes (%s)",
  async (cause) => {
    const started = Promise.withResolvers<AbortSignal>();
    const lastRead = Promise.withResolvers<void>();
    const finalizing = Promise.withResolvers<void>();
    const cleanup = Promise.withResolvers<void>();
    let stops = 0;
    let returns = 0;

    class Session extends Service {
      static readonly inject = [HttpContext] as const;
      constructor(readonly ctx: HttpContext) {
        super();
      }
      override async stop() {
        stops++;
      }
    }
    class Events extends Controller {
      static readonly inject = [Session] as const;
      constructor(readonly session: Session) {
        super();
      }
      events() {
        return sse(
          this.session.ctx,
          (signal) => ({
            [Symbol.asyncIterator]() {
              return {
                async next() {
                  started.resolve(signal);
                  await lastRead.promise;
                  return { done: false as const, value: frame };
                },
                async return() {
                  returns++;
                  finalizing.resolve();
                  await cleanup.promise;
                  return { done: true as const, value: undefined };
                },
              };
            },
          }),
          options,
        );
      }
    }
    class Routes extends RouteGroup {
      register(router: Router) {
        router.get("/events", Events, "events");
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }
    const app = new App({
      logger: new InMemoryLoggerAdapter("error"),
      shutdownTimeoutMs: 50,
    });
    await app.start();
    try {
      expect(app.hasPendingWork()).toBe(false);
      const response = await app.fetch(new Request(url));
      const reader = response.body!.getReader();
      const read = reader.read();
      const signal = await started.promise;
      const cancel = cause === "cancel" ? reader.cancel() : undefined;
      if (cancel) {
        expect(signal.aborted).toBe(true);
        lastRead.resolve();
      } else {
        cleanup.resolve();
      }
      const stopping = app.stop();
      expect(signal.aborted).toBe(true);
      expect((await read).done).toBe(true);
      await expect(stopping).rejects.toThrow("pending");
      expect(app.hasPendingWork()).toBe(true);
      expect(stops).toBe(0);
      lastRead.resolve();
      await finalizing.promise;
      expect(stops).toBe(0);
      cleanup.resolve();
      await cancel;
      await app.stop();
      expect(stops).toBe(1);
      expect(returns).toBe(1);
      expect(app.hasPendingWork()).toBe(false);
    } finally {
      lastRead.resolve();
      cleanup.resolve();
      await app.stop();
    }
  },
);
