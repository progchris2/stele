import { describe, expect, it } from "vitest";
import {
  Application,
  Controller,
  HttpContext,
  RouteGroup,
  Router,
  ConfigService,
  InMemoryLoggerAdapter,
} from "../index";

const settings = {
  transport: { maxRequestBodyBytes: 1024 * 1024, bufferRequestBody: false },
  config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
  logger: new InMemoryLoggerAdapter(),
};

const DEADLINE_MS = 5_000;

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Test deadline exceeded: ${label}`)),
          DEADLINE_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

// ──────────────────────────────────────────────────────────
// (a) Real-port POST with streamBody reads chunks correctly
// ──────────────────────────────────────────────────────────
describe("STREAM01 streamBody on a real port", () => {
  it("reads all chunks from the request body", async () => {
    class Upload extends Controller {
      async handle(ctx: HttpContext): Promise<Response> {
        const stream = ctx.streamBody(1024 * 1024);
        const reader = stream.getReader();
        const chunks: Uint8Array[] = [];
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
        }
        const total = chunks.reduce((n, c) => n + c.byteLength, 0);
        return Response.json({ bytes: total });
      }
    }
    class Routes extends RouteGroup {
      register(router: Router) {
        router.post("/upload", Upload, "handle", { maxBodyBytes: 1024 * 1024 });
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }

    const app = new App(settings);
    await app.listen(0);
    try {
      const payload = new Uint8Array(512);
      const response = await bounded(
        fetch(`http://127.0.0.1:${app.port}/upload`, {
          method: "POST",
          body: payload,
        }),
        "fetch upload",
      );
      expect(response.status).toBe(200);
      const body = await response.json() as { bytes: number };
      expect(body.bytes).toBe(512);
    } finally {
      await bounded(app.stop(), "app stop");
    }
  });
});

// ──────────────────────────────────────────────────────────
// (b) Oversized body returns 413
// ──────────────────────────────────────────────────────────
describe("STREAM02 streamBody overflow", () => {
  it("returns 413 when the body exceeds the per-route limit", async () => {
    class Upload extends Controller {
      async handle(ctx: HttpContext): Promise<Response> {
        const stream = ctx.streamBody(10);
        const reader = stream.getReader();
        try {
          while (true) {
            const { done } = await reader.read();
            if (done) break;
          }
          return new Response("ok");
        } catch {
          return new Response(null, { status: 413 });
        }
      }
    }
    class Routes extends RouteGroup {
      register(router: Router) {
        router.post("/upload", Upload, "handle", { maxBodyBytes: 10 });
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }

    const app = new App(settings);
    await app.listen(0);
    try {
      const payload = new Uint8Array(1024).fill(0x41);
      const response = await bounded(
        fetch(`http://127.0.0.1:${app.port}/upload`, {
          method: "POST",
          body: payload,
        }),
        "fetch oversized",
      );
      expect(response.status).toBe(413);
    } finally {
      await bounded(app.stop(), "app stop");
    }
  });
});

// ──────────────────────────────────────────────────────────
// (c) Client disconnect cancels the stream
// ──────────────────────────────────────────────────────────
describe("STREAM03 client disconnect", () => {
  it("cancels the upstream source and interrupts a pending read on abort", async () => {
    // Test that streamBody() correctly propagates cancellation when
    // the request signal is aborted (simulating client disconnect).
    // We use app.fetch() (in-memory mode) so we control the signal directly.
    const abortOnRead = gate();

    class Upload extends Controller {
      async handle(ctx: HttpContext): Promise<Response> {
        const stream = ctx.streamBody(1024 * 1024);
        const reader = stream.getReader();
        // Read first chunk
        const { done: d1 } = await reader.read();
        expect(d1).toBe(false);
        // Signal that we've entered and are ready for disconnect
        abortOnRead.release();
        // Keep reading — will error or complete
        let cancelled = false;
        try {
          while (true) {
            const { done } = await reader.read();
            if (done) break;
          }
        } catch {
          cancelled = true;
        }
        return Response.json({ cancelled });
      }
    }
    class Routes extends RouteGroup {
      register(router: Router) {
        router.post("/upload", Upload, "handle", { maxBodyBytes: 1024 * 1024 });
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }

    const app = new App(settings);
    await app.start(); // in-memory, no port binding
    try {
      const abort = new AbortController();
      // Create a stream that sends first chunk then stalls until abort
      const upstreamCancelled = gate();
      const bodyStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(8));
        },
        cancel() {
          upstreamCancelled.release();
        },
      });

      const request = new Request("http://127.0.0.1/upload", {
        method: "POST",
        body: bodyStream,
        duplex: "half",
        signal: abort.signal,
      });

      const responsePromise = app.fetch(request);
      await bounded(abortOnRead.promise, "handler entered read state");
      // Abort the request (simulates client disconnect)
      abort.abort(new Error("client disconnected"));
      const response = await bounded(responsePromise, "response settled");
      expect(await response.json()).toEqual({ cancelled: true });
      await bounded(upstreamCancelled.promise, "upstream cancellation");
    } finally {
      await bounded(app.stop(), "app stop");
    }
  });
});

// ──────────────────────────────────────────────────────────
// (d) Drain-on-close: stopping the app while stream is open settles cleanly
// ──────────────────────────────────────────────────────────
describe("STREAM04 drain on close", () => {
  it("stops the app cleanly while a streaming handler is active", async () => {
    const entered = gate();
    const draining = gate();

    class Upload extends Controller {
      async handle(ctx: HttpContext): Promise<Response> {
        const stream = ctx.streamBody(1024 * 1024);
        const reader = stream.getReader();
        ctx.draining.addEventListener("abort", draining.release, { once: true });
        entered.release();
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
        }
        return Response.json({ size });
      }
    }
    class Routes extends RouteGroup {
      register(router: Router) {
        router.post("/upload", Upload, "handle", { maxBodyBytes: 1024 * 1024 });
      }
    }
    class App extends Application {
      override readonly groups = [Routes];
    }

    const app = new App({ ...settings, shutdownTimeoutMs: 1000 });
    // Use in-memory mode (no real port) to test drain lifecycle cleanly
    await app.start();

    // Create a streaming body that stalls
    const { promise: stall, release: unblockBody } = gate();
    const bodyStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        controller.enqueue(new Uint8Array(16));
        await stall;
        controller.close();
      },
    });

    const fetchPromise = app.fetch(
      new Request("http://127.0.0.1/upload", {
        method: "POST",
        body: bodyStream,
        duplex: "half",
      }),
    );
    try {
      await bounded(entered.promise, "handler entered");
      let stopped = false;
      const stopPromise = app.stop().then(() => { stopped = true; });
      await bounded(draining.promise, "drain signalled");
      expect(stopped).toBe(false);
      unblockBody();
      const response = await bounded(fetchPromise, "fetch settled");
      expect(await response.json()).toEqual({ size: 16 });
      await bounded(stopPromise, "app stop");
      expect(app.hasPendingWork()).toBe(false);
    } finally {
      unblockBody();
      await bounded(app.stop(), "cleanup");
    }
  });
});
