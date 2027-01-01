import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribe as browser } from "stele-sse/browser";
import { subscribe as bun, SubscriptionMetrics } from "stele-sse/fetch";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function options(seen: string[] = []) {
  return {
    mode: "resume" as const,
    events: ["reading"],
    url(cursor?: string) {
      const url = new URL("https://example.test/events?v=2");
      if (cursor) url.searchParams.set("after", cursor);
      return url;
    },
    parse(event: string, data: string) {
      if (event !== "reading" || !/^[A-Z]$/.test(data))
        throw new TypeError("Invalid reading");
      return data;
    },
    onEvent(value: string) {
      seen.push(value);
    },
    async reload() {
      return "snapshot";
    },
  };
}

// Bun has no EventSource. Dispatch both native state changes and late queued
// messages here. The real Chromium network path runs in realtime:browser.
class Source extends EventTarget {
  static readonly CLOSED = 2;
  readyState = 0;
  constructor(readonly url: URL) {
    super();
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  error(state: 0 | 2) {
    this.readyState = state;
    this.dispatchEvent(new Event("error"));
  }
  message(data: string, lastEventId = data, type = "reading") {
    this.dispatchEvent(new MessageEvent(type, { data, lastEventId }));
  }
  close() {
    this.readyState = 2;
  }
}

function sources() {
  const opened: Source[] = [];
  vi.stubGlobal(
    "EventSource",
    class extends Source {
      constructor(url: URL) {
        super(url);
        opened.push(this);
      }
    },
  );
  return opened;
}

describe("browser subscription", () => {
  it("reloads once after reset and ignores stale callbacks", async () => {
    const opened = sources();
    const seen: string[] = [];
    let reloads = 0;
    const metrics = new SubscriptionMetrics();
    const stream = browser({
      ...options(seen),
      metrics,
      cursor: "initial",
      async reload() {
        reloads++;
        return "snapshot";
      },
    });
    const first = opened[0]!;
    expect(first.url.searchParams.get("after")).toBe("initial");
    first.open();
    first.message("A");
    first.error(0);
    expect(metrics.snapshot().active).toBe(0);
    first.open();
    first.message("B");
    first.message("{}", "B", "reset");
    first.message("X");
    first.message("{}", "B", "reset");
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    expect(first.readyState).toBe(Source.CLOSED);
    expect(opened[1]!.url.searchParams.get("after")).toBe("snapshot");
    first.error(2);
    first.open();
    first.message("Y");
    opened[1]!.open();
    opened[1]!.message("C");
    stream.close();
    stream.close();
    opened[1]!.message("Z");
    await stream.done;
    expect(reloads).toBe(1);
    expect(seen).toEqual(["A", "B", "C"]);
    expect(opened).toHaveLength(2);
    expect(metrics.snapshot()).toEqual({
      active: 0,
      resumptions: 2,
      resets: 1,
    });
  });

  it("aborts an in-flight reload and waits without reopening", async () => {
    const opened = sources();
    const start = Promise.withResolvers<AbortSignal>();
    const snapshot = Promise.withResolvers<string>();
    const stream = browser({
      ...options(),
      reload(signal) {
        start.resolve(signal);
        return snapshot.promise;
      },
    });
    opened[0]!.message("{}", "", "reset");
    const signal = await start.promise;
    stream.close();
    expect(signal.aborted).toBe(true);
    let done = false;
    void stream.done.then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    snapshot.resolve("late");
    await stream.done;
    expect(opened).toHaveLength(1);
  });

  it("rejects terminal EventSource failures without recreating the source", async () => {
    const opened = sources();
    const stream = browser(options());
    opened[0]!.error(2);
    stream.close();
    await expect(stream.done).rejects.toThrow(/EventSource/);
    expect(opened).toHaveLength(1);
  });

  it("rejects a failed snapshot without reopening", async () => {
    const opened = sources();
    const stream = browser({
      ...options(),
      async reload() {
        throw new Error("snapshot offline");
      },
    });
    opened[0]!.message("{}", "", "reset");
    await expect(stream.done).rejects.toThrow("snapshot offline");
    expect(opened).toHaveLength(1);
  });

  it("closes immediately on unparseable data", async () => {
    const opened = sources();
    const seen: string[] = [];
    const stream = browser(options(seen));
    opened[0]!.message("invalid");
    opened[0]!.message("B");
    await expect(stream.done).rejects.toThrow("Invalid reading");
    expect(seen).toEqual([]);
    expect(opened[0]!.readyState).toBe(Source.CLOSED);
  });

  it("rejects a repeated reset without cursor progress, even after unavailable", async () => {
    const opened = sources();
    const stream = browser({ ...options(), cursor: "snapshot" });
    opened[0]!.message("{}", "", "reset");
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    opened[1]!.message("{}", "", "unavailable");
    opened[1]!.message("{}", "", "reset");
    await expect(stream.done).rejects.toThrow(/reset.*progress/i);
    expect(opened).toHaveLength(2);
  });
});

function events(body: BodyInit) {
  return new Response(body, {
    headers: { "Content-Type": "Text/Event-Stream; charset=utf-8" },
  });
}

function network(...responses: (Response | Error)[]) {
  const cursors: (string | null)[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    const request = new Request(url, init);
    cursors.push(request.headers.get("Last-Event-ID"));
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next ?? new Response(null, { status: 204 });
  });
  return cursors;
}

describe("Bun subscription", () => {
  it("preserves an HTTP refusal when closed during body cancellation", async () => {
    const cancelling = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    network(
      new Response(
        new ReadableStream({
          cancel() {
            cancelling.resolve();
            return release.promise;
          },
        }),
        { status: 403 },
      ),
    );
    const stream = bun(options());
    await cancelling.promise;
    stream.close();
    release.resolve();
    await expect(stream.done).rejects.toThrow("403");
  });

  it("preserves an onEvent failure if reader cancellation also fails", async () => {
    const failure = new Error("view failed");
    network(
      events(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode("event: reading\nid: 1\ndata: A\n\n"),
            );
          },
          cancel() {
            throw new Error("cleanup failed");
          },
        }),
      ),
    );
    const stream = bun({
      ...options(),
      onEvent() {
        throw failure;
      },
    });
    await expect(stream.done).rejects.toBe(failure);
  });

  it("reconnects after a broken read and never delivers buffered events after close", async () => {
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode("event: reading\nid: 1\ndata: A\n\n"),
          );
        },
        pull(controller) {
          controller.error(new TypeError("disconnected"));
        },
      },
      { highWaterMark: 0 },
    );
    const cursors = network(
      events(body),
      events(
        "event: reading\nid: 2\ndata: B\n\nevent: reading\nid: 3\ndata: C\n\n",
      ),
    );
    const seen: string[] = [];
    const stream = bun({
      ...options(),
      retryMs: 0,
      onEvent(value) {
        seen.push(value);
        if (value === "B") stream.close();
      },
    });
    await stream.done;
    expect(seen).toEqual(["A", "B"]);
    expect(cursors).toEqual([null, "1"]);
  });

  it("rejects two resets without progress, rearming after a new reading", async () => {
    const reset = "event: reset\ndata: {}\n\n";
    const cursors = network(
      events(reset),
      events("event: reading\nid: 2\ndata: B\n\n" + reset),
      events(reset),
    );
    let reloads = 0;
    const stream = bun({
      ...options(),
      cursor: "1",
      async reload() {
        return String(++reloads);
      },
    });
    await expect(stream.done).rejects.toThrow(/reset.*progress/i);
    expect(cursors).toEqual(["1", "1", "2"]);
    expect(reloads).toBe(2);
  });

  it("continues after an outage with only the confirmed cursor, then replaces it after reset", async () => {
    const seen: string[] = [];
    const metrics = new SubscriptionMetrics();
    const cursors = network(
      events(
        "id: id-A\nevent: reading\ndata: A\n\nevent: unavailable\nid: ignored\ndata: {}\n\n",
      ),
      new TypeError("connection lost"),
      events("event: reset\ndata: {}\n\nevent: reading\ndata: X\n\n"),
      events("id: id-C\nevent: reading\ndata: C\n\n"),
    );
    let reloads = 0;
    const stream = bun({
      ...options(seen),
      metrics,
      retryMs: 0,
      async reload() {
        reloads++;
        seen.push("B");
        return "id-B";
      },
    });
    await stream.done;
    expect(reloads).toBe(1);
    expect(seen).toEqual(["A", "B", "C"]);
    expect(cursors).toEqual([null, "id-A", "id-A", "id-B", "id-C"]);
    expect(metrics.snapshot()).toEqual({
      active: 0,
      resumptions: 2,
      resets: 1,
    });
  });

  it("never sends a resume header in live mode", async () => {
    const { reload: _, ...common } = options();
    const cursors = network(events("id: 42\nevent: reading\ndata: A\n\n"));
    await bun({ ...common, mode: "live", retryMs: 0 }).done;
    expect(cursors).toEqual([null, null]);
  });

  it("honors retry-only blocks and cancels pending retries on external abort", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const cursors = network(events("retry: 70\n\n"), new TypeError("offline"));
    const stream = bun({ ...options(), signal: controller.signal, retryMs: 1 });
    await vi.advanceTimersByTimeAsync(69);
    expect(cursors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(cursors).toHaveLength(2);
    controller.abort();
    await stream.done;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(cursors).toHaveLength(2);
  });

  it("bounds consecutive failures, including empty successful responses", async () => {
    const cursors = network(
      new TypeError("offline"),
      events(""),
      events(":\n\n"),
    );
    await expect(
      bun({ ...options(), retryMs: 0, maxRetries: 2 }).done,
    ).rejects.toThrow(/retr/i);
    expect(cursors).toHaveLength(3);
  });

  it.each([401, 403, 200])(
    "stops on HTTP %i with a non-streaming body",
    async (status) => {
      let calls = 0;
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch() {
          calls++;
          return new Response("denied", { status });
        },
      });
      try {
        const stream = bun({ ...options(), url: () => server.url, retryMs: 0 });
        await expect(stream.done).rejects.toThrow(
          status === 200 ? /event-stream/ : String(status),
        );
        expect(calls).toBe(1);
      } finally {
        await server.stop(true);
      }
    },
  );

  it.each([
    ["event: reading\ndata: INVALID\nid: 2\n\n", /Invalid reading/],
    ["event: reading\ndata: A\n\n", /cursor/i],
    ["data: " + "x".repeat(64), /block too large/],
  ] as const)(
    "does not retry or deliver an invalid frame %s",
    async (body, reason) => {
      const seen: string[] = [];
      const cursors = network(events(body));
      const stream = bun({ ...options(seen), maxFrameBytes: 64, retryMs: 0 });
      await expect(stream.done).rejects.toThrow(reason);
      expect(seen).toEqual([]);
      expect(cursors).toEqual([null]);
    },
  );

  it("rejects unsafe snapshot IDs before the next request", async () => {
    const cursors = network(events("event: reset\ndata: {}\n\n"));
    const stream = bun({
      ...options(),
      async reload() {
        return "id\nforged";
      },
    });
    await expect(stream.done).rejects.toThrow(/cursor/i);
    expect(cursors).toEqual([null]);
  });

  it("waits for the reader's cancellation even if close runs twice", async () => {
    const reading = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const cleanup = Promise.withResolvers<void>();
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          reading.resolve();
        },
        cancel() {
          cancelled.resolve();
          return cleanup.promise;
        },
      },
      { highWaterMark: 0 },
    );
    const cursors = network(events(body));
    const stream = bun(options());
    await reading.promise;
    stream.close();
    stream.close();
    await cancelled.promise;
    let done = false;
    void stream.done.then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toBe(false);
    cleanup.resolve();
    await stream.done;
    expect(body.locked).toBe(false);
    expect(cursors).toEqual([null]);
  });
});

describe.each([
  ["browser", browser],
  ["Bun", bun],
] as const)("%s terminal error races", (_runtime, subscribe) => {
  it("preserves an onEvent exception when its finally block closes the stream", async () => {
    const opened = sources();
    network(events("event: reading\nid: 1\ndata: A\n\n"));
    const failure = new Error("could not update the view");
    const stream = subscribe({
      ...options(),
      onEvent() {
        try {
          throw failure;
        } finally {
          stream.close();
        }
      },
    });
    opened[0]?.message("A");
    await expect(stream.done).rejects.toBe(failure);
  });

  it("preserves a parse failure followed immediately by close", async () => {
    const opened = sources();
    network(events("event: reading\nid: 1\ndata: A\n\n"));
    const failure = new TypeError("parse failed");
    const stream = subscribe({
      ...options(),
      parse() {
        queueMicrotask(stream.close);
        throw failure;
      },
    });
    opened[0]?.message("A");
    await expect(stream.done).rejects.toBe(failure);
  });

  it("propagates a failed reload even if closed before the rejection is handled", async () => {
    const opened = sources();
    network(events("event: reset\ndata: {}\n\n"));
    const failure = new Error("could not reload the snapshot");
    const stream = subscribe({
      ...options(),
      async reload() {
        stream.close();
        throw failure;
      },
    });
    opened[0]?.message("{}", "", "reset");
    await expect(stream.done).rejects.toBe(failure);
  });

  it("resolves when aborting an in-flight snapshot request", async () => {
    const opened = sources();
    network(events("event: reset\ndata: {}\n\n"));
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const stream = subscribe({
      ...options(),
      signal: controller.signal,
      reload(signal) {
        return new Promise<string>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
          started.resolve();
        });
      },
    });
    opened[0]?.message("{}", "", "reset");
    await started.promise;
    controller.abort();
    await expect(stream.done).resolves.toBeUndefined();
  });
});

it.each([browser, bun])(
  "does not start an already aborted subscription",
  async (subscribe) => {
    const opened = sources();
    const cursors = network();
    await subscribe({ ...options(), signal: AbortSignal.abort() }).done;
    expect(cursors).toHaveLength(0);
    expect(opened).toHaveLength(0);
  },
);

it.each([browser, bun])(
  "refuses token-bearing URLs before connecting",
  async (subscribe) => {
    const opened = sources();
    const cursors = network();
    const stream = subscribe({
      ...options(),
      url: () => new URL("https://example.test/events?access_token=secret"),
    });
    opened[0]?.error(2);
    await expect(stream.done).rejects.toThrow(/credentials/);
    expect(cursors).toHaveLength(0);
    expect(opened).toHaveLength(0);
  },
);
