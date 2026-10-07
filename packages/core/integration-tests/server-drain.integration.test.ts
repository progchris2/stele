import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Kernel, trackResponseWork, type KernelOptions } from "../kernel";
import type { Handler } from "../router/definitions";
import { ConfigService } from "../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../services/logger";

const DEADLINE_MS = 2_000;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Test deadline: ${label}`)), DEADLINE_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function observe<T>(promise: Promise<T>) {
  let settled = false;
  const result = promise.then(
    (value) => { settled = true; return { ok: true as const, value }; },
    (error: unknown) => { settled = true; return { ok: false as const, error }; },
  );
  return { result, get settled() { return settled; } };
}

async function assertPending(operation: { readonly settled: boolean }) {
  await new Promise<void>((resolve) => setTimeout(resolve, 25));
  expect(operation.settled).toBe(false);
}

async function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createTcpServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to allocate a port"));
        return;
      }
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

async function assertPortReusable(port: number) {
  const probe = Bun.serve({
    hostname: "127.0.0.1", port,
    fetch: () => new Response("available"),
  });
  await bounded(Promise.resolve(probe.stop(true)), "probe stop");
}

async function assertDrainDeadline(server: Kernel) {
  const stopped = await bounded(observe(server.stop()).result, "drain deadline");
  expect(stopped.ok).toBe(false);
  if (stopped.ok) throw new Error("Expected drain deadline rejection");
  expect(String(stopped.error)).toMatch(/deadline|timed?\s*out|timeout/i);
}

function onAbort(signal: AbortSignal, aborted: ReturnType<typeof gate>) {
  if (signal.aborted) aborted.release();
  else signal.addEventListener("abort", aborted.release, { once: true });
}

async function fixture(handler: Handler, shutdownTimeoutMs?: number) {
  const dir = await mkdtemp(join(tmpdir(), "stele-drain-"));
  try {
    const port = await availablePort();
    const routes = join(dir, "routes.yml");
    await writeFile(routes, "routes:\n  - method: POST\n    path: /drain\n    handlerKey: drain\n");
    const options: KernelOptions = {
      routesFilePaths: [routes],
      routeHandlers: { drain: handler },
      configService: new ConfigService({
        HOST: "127.0.0.1", PORT: String(port), METRICS_PORT: "0",
      }),
      logger: new Logger(new InMemoryLoggerAdapter()),
      ...(shutdownTimeoutMs === undefined ? {} : { shutdownTimeoutMs }),
    };
    const server = new Kernel(options);
    const client = new AbortController();
    return {
      server, port, client,
      request: () => fetch(`http://127.0.0.1:${port}/drain`, {
        method: "POST", body: "admitted", signal: client.signal,
      }),
      async cleanup() {
        client.abort();
        try {
          // A deadline rejection is expected in timeout scenarios; a hung stop is not.
          await bounded(server.stop().catch(() => undefined), "cleanup stop");
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

describe("Server drain (LIFE03)", () => {
  it.each(["untracked", "producer-first", "cancel-first"] as const)(
    "retains a pending read after client abort until async cancel and producer settle (%s)",
    async (order) => {
      const pendingRead = gate();
      const cancelEntered = gate();
      const cancelRelease = gate();
      const producerRelease = gate();

      const f = await fixture(() => {
        const response = new Response(new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(new TextEncoder().encode("first")); },
          pull() {
            // With no prefetch capacity, this runs after the first chunk is
            // consumed and leaves the kernel's next read pending.
            pendingRead.release();
          },
          async cancel() {
            cancelEntered.release();
            await cancelRelease.promise;
          },
        }, { highWaterMark: 0 }));
        return order === "untracked" ? response : trackResponseWork(response, producerRelease.promise);
      });
      try {
        await bounded(f.server.start(), "start");
        const response = await bounded(f.request(), "stream headers");
        const consumption = observe(response.text());
        await bounded(pendingRead.promise, "pending source read");
        f.client.abort();
        await bounded(cancelEntered.promise, "async source cancel entry");
        await bounded(consumption.result, "aborted client body");
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(f.server.hasPendingWork()).toBe(true);
        const stopping = observe(f.server.stop());
        await assertPending(stopping);
        if (order === "producer-first") {
          producerRelease.release();
        } else if (order === "cancel-first") {
          cancelRelease.release();
        }
        await assertPending(stopping);
        expect(f.server.hasPendingWork()).toBe(true);
        cancelRelease.release();
        producerRelease.release();
        expect((await bounded(stopping.result, "stop after cancellation and producer settlement")).ok).toBe(true);
        expect(f.server.hasPendingWork()).toBe(false);
        await assertPortReusable(f.port);
      } finally {
        cancelRelease.release();
        producerRelease.release();
        await f.cleanup();
      }
    }, 10_000,
  );
  it.each([false, true])("keeps timed-out stream producers pending (tracked=%s)", async (tracked) => {
    const release = gate();
    const cancelled = gate();
    let producerSettled = false;
    const producer = release.promise.then(() => { producerSettled = true; });
    const f = await fixture(() => {
      const response = new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new TextEncoder().encode("first")); },
        cancel() { cancelled.release(); },
      }));
      return tracked ? trackResponseWork(response, producer) : response;
    }, 50);
    try {
      await bounded(f.server.start(), "start");
      const response = await bounded(f.request(), "stream headers");
      const consumption = observe(response.text());
      await assertDrainDeadline(f.server);
      await bounded(cancelled.promise, "stream cancellation");
      await bounded(consumption.result, "connection termination");
      expect(producerSettled).toBe(false);
      expect(f.server.hasPendingWork()).toBe(true);
      await bounded(expect(f.server.start()).rejects.toThrow(/previous requests/), "restart guard");
      await bounded(expect(f.server.stop()).rejects.toThrow(/previous work/), "stop guard");
      await assertPortReusable(f.port);
      release.release();
      await producer;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(f.server.hasPendingWork()).toBe(!tracked);
      if (tracked) {
        await bounded(f.server.stop(), "settled stop");
        await bounded(f.server.start(), "settled restart");
      } else {
        await bounded(expect(f.server.start()).rejects.toThrow(/previous requests/), "permanent restart guard");
        await bounded(expect(f.server.stop()).rejects.toThrow(/previous work/), "permanent stop guard");
      }
    } finally {
      release.release();
      await f.cleanup();
    }
  }, 10_000);

  it("quarantines an untracked stream returned only after the handler times out", async () => {
    const entered = gate();
    const release = gate();
    const returned = gate();
    const f = await fixture(async () => {
      entered.release();
      await release.promise;
      returned.release();
      return new Response(new ReadableStream());
    }, 50);
    try {
      await bounded(f.server.start(), "start");
      const response = observe(f.request());
      await bounded(entered.promise, "handler entry");
      await assertDrainDeadline(f.server);
      await bounded(response.result, "connection termination");
      release.release();
      await bounded(returned.promise, "late response");
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(f.server.hasPendingWork()).toBe(true);
      await bounded(expect(f.server.start()).rejects.toThrow(/previous requests/), "late stream restart guard");
    } finally {
      release.release();
      await f.cleanup();
    }
  }, 10_000);
  it.each([0, -1, NaN, 1.5])("rejects invalid shutdownTimeoutMs %s", (shutdownTimeoutMs) => {
    expect(() => new Kernel({ shutdownTimeoutMs })).toThrow(
      "shutdownTimeoutMs must be a positive safe integer",
    );
  });
  it("waits for a slow handler, returns 200, and releases the port", async () => {
    const entered = gate();
    const release = gate();
    const f = await fixture(async () => {
      entered.release();
      await release.promise;
      return new Response("done");
    });
    try {
      await bounded(f.server.start(), "start");
      const response = observe(f.request());
      await bounded(entered.promise, "handler entry");
      const stopping = observe(f.server.stop());
      await assertPending(stopping);
      release.release();
      const result = await bounded(response.result, "response");
      expect(result.ok).toBe(true);
      if (!result.ok) throw result.error;
      expect(result.value.status).toBe(200);
      expect(await bounded(result.value.text(), "response body")).toBe("done");
      expect((await bounded(stopping.result, "stop")).ok).toBe(true);
      await assertPortReusable(f.port);
    } finally {
      release.release();
      await f.cleanup();
    }
  }, 10_000);

  it("waits for the response stream to finish being consumed", async () => {
    const release = gate();
    const f = await fixture(() => new Response(new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode("first"));
        await release.promise;
        controller.enqueue(new TextEncoder().encode("last"));
        controller.close();
      },
    })));
    let reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel"> | undefined;
    try {
      await bounded(f.server.start(), "start");
      const response = await bounded(f.request(), "stream headers");
      expect(response.status).toBe(200);
      if (!response.body) throw new Error("Expected a response stream");
      const streamReader = response.body.getReader();
      reader = streamReader;
      const first = await bounded(streamReader.read(), "first chunk");
      expect(new TextDecoder().decode(first.value)).toBe("first");
      const stopping = observe(f.server.stop());
      await assertPending(stopping);
      release.release();
      let rest = "";
      for (;;) {
        const chunk = await bounded(streamReader.read(), "stream consumption");
        if (chunk.done) break;
        rest += new TextDecoder().decode(chunk.value);
      }
      expect(rest).toBe("last");
      expect((await bounded(stopping.result, "stream stop")).ok).toBe(true);
      await assertPortReusable(f.port);
    } finally {
      release.release();
      if (reader) await bounded(reader.cancel().catch(() => undefined), "reader cancel");
      await f.cleanup();
    }
  }, 10_000);

  it("propagates client abort to request.signal after POST body admission", async () => {
    const entered = gate();
    const aborted = gate();
    const done = gate();
    const release = gate();
    let body = "";
    const f = await fixture(async (request) => {
      body = await request.text();
      onAbort(request.signal, aborted);
      entered.release();
      await Promise.race([aborted.promise, release.promise]);
      done.release();
      return new Response("done");
    });
    try {
      await bounded(f.server.start(), "start");
      const response = observe(f.request());
      await bounded(entered.promise, "body admission");
      expect(body).toBe("admitted");
      f.client.abort();
      expect((await bounded(response.result, "client abort")).ok).toBe(false);
      await bounded(aborted.promise, "handler abort signal");
      await bounded(done.promise, "cooperative handler completion");
      await bounded(f.server.stop(), "stop");
      await assertPortReusable(f.port);
    } finally {
      release.release();
      await f.cleanup();
    }
  }, 10_000);

  it("rejects on the drain deadline, closes the connection, and aborts a cooperative handler", async () => {
    const entered = gate();
    const aborted = gate();
    const done = gate();
    const release = gate();
    const f = await fixture(async (request) => {
      onAbort(request.signal, aborted);
      entered.release();
      await Promise.race([aborted.promise, release.promise]);
      done.release();
      return new Response("done");
    }, 50);
    try {
      await bounded(f.server.start(), "start");
      const response = observe(f.request());
      await bounded(entered.promise, "handler entry");
      await assertDrainDeadline(f.server);
      expect((await bounded(response.result, "forced connection close")).ok).toBe(false);
      await bounded(aborted.promise, "forced handler abort");
      await bounded(done.promise, "cooperative handler completion");
      await assertPortReusable(f.port);
    } finally {
      release.release();
      await f.cleanup();
    }
  }, 10_000);

  it("blocks restart after timeout until the non-cooperative handler actually finishes", async () => {
    const entered = gate();
    const release = gate();
    const done = gate();
    const f = await fixture(async () => {
      entered.release();
      // Deliberately ignore request.signal: force-closing a socket cannot settle this gate.
      await release.promise;
      done.release();
      return trackResponseWork(new Response("done"), Promise.resolve());
    }, 50);
    try {
      await bounded(f.server.start(), "start");
      const response = observe(f.request());
      await bounded(entered.promise, "handler entry");
      await assertDrainDeadline(f.server);
      expect((await bounded(response.result, "forced connection close")).ok).toBe(false);
      await assertPortReusable(f.port);
      await bounded(expect(f.server.start()).rejects.toThrow(
        "Cannot start while previous requests are still active",
      ), "restart guard");
      release.release();
      await bounded(done.promise, "non-cooperative handler completion");
      // Let the handler's returned promise and the kernel's finally block settle.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await bounded(f.server.start(), "restart after handler completion");
      const restarted = await bounded(f.request(), "restarted response");
      expect(restarted.status).toBe(200);
      expect(await bounded(restarted.text(), "restarted body")).toBe("done");
      await bounded(f.server.stop(), "restarted stop");
      await assertPortReusable(f.port);
    } finally {
      release.release();
      await f.cleanup();
    }
  }, 10_000);
});
