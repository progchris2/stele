import { describe, expect, it } from "vitest";
import {
  Application,
  Controller,
  HttpContext,
  HttpException,
  RouteGroup,
  Router,
} from "../index";

class UploadController extends Controller {
  async echoSize(ctx: HttpContext) {
    const bytes = new Uint8Array(await ctx.request.arrayBuffer());
    return Response.json({
      size: bytes.byteLength,
      clientIp: ctx.clientIp ?? null,
    });
  }

  async consume(ctx: HttpContext) {
    const reader = ctx.streamBody(ctx.pathname === "/larger" ? 65_536 : undefined).getReader();
    while (!(await reader.read()).done) { /* consume to EOF */ }
    return new Response("ok");
  }

  info(ctx: HttpContext) {
    return Response.json({
      clientIp: ctx.clientIp ?? null,
    });
  }

  fail() {
    throw HttpException.notFound({ detail: "Ressource introuvable" });
  }
}

class UploadRoutes extends RouteGroup {
  register(router: Router) {
    router.post("/upload", UploadController, "echoSize", {
      maxBodyBytes: 128 * 1024,
    });
    router.post("/default-limit", UploadController, "echoSize");
    router.post("/unbounded", UploadController, "consume");
    router.post("/larger", UploadController, "consume");
    router.get("/info", UploadController, "info");
    router.get("/fail", UploadController, "fail");
  }
}

class TestApp extends Application {
  override readonly groups = [UploadRoutes];
}

describe("transport options, clientIp and formatError", () => {
  it("accepts payloads larger than 16 KiB on a route with maxBodyBytes without relaxing other routes", async () => {
    const app = new TestApp({
      transport: {
        maxRequestBodyBytes: 128 * 1024,
        bodyTimeoutMs: 10_000,
        idleTimeoutSeconds: 90,
      },
    });
    await app.listen(0);
    try {
      const ok = await fetch(`http://127.0.0.1:${app.port}/upload`, {
        method: "POST",
        body: new Uint8Array(32 * 1024),
      });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({
        size: 32 * 1024,
        clientIp: "127.0.0.1",
      });

      const defaultRejected = await fetch(
        `http://127.0.0.1:${app.port}/default-limit`,
        {
          method: "POST",
          body: new Uint8Array(20 * 1024),
        },
      );
      expect(defaultRejected.status).toBe(413);

      const tooLarge = await fetch(`http://127.0.0.1:${app.port}/upload`, {
        method: "POST",
        body: new Uint8Array(128 * 1024 + 1),
      });
      expect(tooLarge.status).toBe(413);
    } finally {
      await app.stop();
    }
  });

  it("caps both streamBody forms with and without a declared length at the exact boundary", async () => {
    const app = new TestApp({transport:{maxRequestBodyBytes: 128 * 1024, bufferRequestBody:false}});
    await app.listen(0);
    try {
      for (const path of ["/unbounded", "/larger"]) {
        for (const size of [16_384, 16_385]) {
          const url = "http://127.0.0.1:" + app.port + path;
          const expected = size === 16_384 ? 200 : 413;
          const bytes = new Uint8Array(size);
          expect((await fetch(url, {method: "POST", body: bytes})).status).toBe(expected);
          const body = new ReadableStream({ start(c) {
            c.enqueue(bytes.slice(0, 9000));
            c.enqueue(bytes.slice(9000));
            c.close();
          } });
          const request = new Request(url, {method: "POST", body});
          expect(request.headers.has("content-length")).toBe(false);
          expect((await app.fetch(request)).status).toBe(expected);
        }
      }
    } finally { await app.stop(); }
  });

  it("rejects startup when a route maxBodyBytes exceeds the server ceiling", async () => {
    const app = new TestApp({
      transport: { maxRequestBodyBytes: 16 * 1024 },
    });
    await expect(app.listen(0)).rejects.toThrow(/exceeds server limit/i);
  });

  it("streams request bodies directly to handlers when bufferRequestBody is false", async () => {
    const app = new TestApp({
      transport: {
        maxRequestBodyBytes: 128 * 1024,
        bufferRequestBody: false,
        idleTimeoutSeconds: 90,
      },
    });
    await app.listen(0);
    try {
      const response = await fetch(`http://127.0.0.1:${app.port}/upload`, {
        method: "POST",
        body: new Uint8Array(48 * 1024),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        size: 48 * 1024,
        clientIp: "127.0.0.1",
      });
    } finally {
      await app.stop();
    }
  });

  it("exposes clientIp over HTTP and leaves it undefined in memory fetch()", async () => {
    const app = new TestApp({
      transport: { maxRequestBodyBytes: 128 * 1024 },
    });
    await app.start();
    try {
      const inMemory = await app.fetch(new Request("http://localhost/info"));
      expect(inMemory.status).toBe(200);
      expect(await inMemory.json()).toEqual({ clientIp: null });
    } finally {
      await app.stop();
    }

    await app.listen(0);
    try {
      const overHttp = await fetch(`http://127.0.0.1:${app.port}/info`);
      expect(overHttp.status).toBe(200);
      expect(await overHttp.json()).toEqual({ clientIp: "127.0.0.1" });
    } finally {
      await app.stop();
    }
  });

  it("supports custom formatError while preserving request id and cache-control headers", async () => {
    const app = new TestApp({
      transport: { maxRequestBodyBytes: 128 * 1024 },
      formatError: (problem, headers) => {
        headers.set("content-type", "application/json; charset=utf-8");
        return new Response(
          JSON.stringify({ message: problem.detail ?? problem.title }),
          { status: problem.status, headers },
        );
      },
    });
    await app.start();
    try {
      const response = await app.fetch(new Request("http://localhost/fail"));
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toBe(
        "application/json; charset=utf-8",
      );
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-request-id")).toBeTruthy();
      expect(await response.json()).toEqual({
        message: "Ressource introuvable",
      });
    } finally {
      await app.stop();
    }
  });

  it("rejects invalid transport option values", async () => {
    for (const transport of [
      { maxRequestBodyBytes: 0 },
      { bodyTimeoutMs: 0 },
      { idleTimeoutSeconds: -1 },
      { idleTimeoutSeconds: 256 },
    ]) {
      const app = new TestApp({ transport });
      await expect(app.listen(0)).rejects.toThrow();
    }
  });
});

it("caps an implicit route limit at the smaller transport ceiling", async () => {
  class Routes extends RouteGroup {
    register(router: Router) {
      router.post("/upload", UploadController, "echoSize");
    }
  }
  class App extends Application {
    override readonly groups = [Routes];
  }
  const app = new App({ transport: { maxRequestBodyBytes: 1024, bufferRequestBody: false } });
  await app.start();
  try {
    for (const size of [1024, 1025]) {
      const response = await app.fetch(new Request("http://localhost/upload", {
        method: "POST", body: new Uint8Array(size),
      }));
      expect(response.status).toBe(size === 1024 ? 200 : 413);
    }
  } finally {
    await app.stop();
  }
});
