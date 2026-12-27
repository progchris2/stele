import { createConnection } from "node:net";
import { request } from "node:http";
import { describe, expect, it } from "vitest";
import {
  Application,
  Controller,
  HttpContext,
  InMemoryLoggerAdapter,
  RouteGroup,
  Validator,
  type Router,
} from "../index";

class BodyValidator extends Validator {
  readonly schemas = {
    body: {
      "~standard": {
        version: 1 as const,
        vendor: "test",
        validate: (value: unknown) => ({ value }),
      },
    },
  };
}

class Payload extends Controller {
  checked(ctx: HttpContext) {
    return { data: ctx.validated.body, used: ctx.request.bodyUsed };
  }

  async read(ctx: HttpContext) {
    return {
      data: await ctx.request.json(),
      ip: ctx.clientIp,
      id: ctx.requestId,
    };
  }
  ignore() {
    return { ok: true };
  }
}
class Routes extends RouteGroup {
  register(router: Router) {
    router.post("/checked", Payload, "checked", {
      validator: BodyValidator,
      maxBodyBytes: 12_000,
    });
    router.post("/read", Payload, "read", { maxBodyBytes: 32 });
    router.post("/ignore", Payload, "ignore", { maxBodyBytes: 32 });
  }
}
class App extends Application {
  override readonly groups = [Routes];
}

function send(port: number, path: string, chunks: string[], length?: number) {
  return new Promise<{
    status: number;
    body: string;
    id: string | string[] | undefined;
  }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Request-ID": "post-check",
          ...(length === undefined
            ? { "Transfer-Encoding": "chunked" }
            : { "Content-Length": length }),
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            body,
            status: res.statusCode!,
            id: res.headers["x-request-id"],
          }),
        );
      },
    );
    req.on("error", reject);
    req.setTimeout(3000, () =>
      req.destroy(new Error("Response deadline exceeded")),
    );
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

describe("buffered HTTP body admission", () => {
  it("validates large JSON over fixed and chunked HTTP within the route limit", async () => {
    const app = new App({ logger: new InMemoryLoggerAdapter("error") });
    await app.listen(0);
    try {
      const value = "é".repeat(5_999);
      const text = JSON.stringify(value);
      expect(Buffer.byteLength(text)).toBe(12_000);
      for (const fixed of [true, false]) {
        const parts = [text.slice(0, 3000), text.slice(3000)];
        const ok = await send(app.port!, "/checked", parts, fixed ? 12_000 : undefined);
        expect(ok.status).toBe(200);
        expect(JSON.parse(ok.body)).toEqual({ data: value, used: true });
        const over = await send(app.port!, "/checked", [...parts, " "], fixed ? 12_001 : undefined);
        expect(over.status).toBe(413);
      }
    } finally {
      await app.stop();
    }
  });

  it("measures bytes across frames and enforces the route limit even before a handler reads", async () => {
    const app = new App({ logger: new InMemoryLoggerAdapter("error") });
    await app.listen(0);
    try {
      const value = "é".repeat(15);
      const text = JSON.stringify(value);
      expect(Buffer.byteLength(text)).toBe(32);
      for (const fixed of [true, false]) {
        const accepted = await send(
          app.port!,
          "/read",
          [text.slice(0, 9), text.slice(9)],
          fixed ? 32 : undefined,
        );
        expect(accepted.status).toBe(200);
        expect(JSON.parse(accepted.body)).toEqual({
          data: value,
          ip: "127.0.0.1",
          id: "post-check",
        });
        expect(accepted.id).toBe("post-check");
        const rejected = await send(
          app.port!,
          "/ignore",
          [text, " "],
          fixed ? 33 : undefined,
        );
        expect(rejected.status).toBe(413);
        expect(rejected.id).toBe("post-check");
      }
    } finally {
      await app.stop();
    }
  });

  it.each(["Content-Length: 20", "Transfer-Encoding: chunked"])(
    "times out a partially received body with %s and remains available",
    async (framing) => {
      const app = new App({
        logger: new InMemoryLoggerAdapter("error"),
        transport: { bodyTimeoutMs: 100 },
      });
      await app.listen(0);
      try {
        const response = await new Promise<string>((resolve, reject) => {
          const socket = createConnection(app.port!, "127.0.0.1", () => {
            socket.write(
              [
                "POST /ignore HTTP/1.1",
                "Host: 127.0.0.1",
                framing,
                "Connection: close",
                "",
                framing.startsWith("Content-Length") ? "{" : "1\r\n{\r\n",
              ].join("\r\n"),
            );
          });
          let raw = "";
          socket.setEncoding("utf8");
          socket.setTimeout(2500, () =>
            socket.destroy(new Error("Missing HTTP timeout")),
          );
          socket.on("error", reject);
          socket.on("data", (chunk) => {
            raw += chunk;
          });
          socket.on("end", () => resolve(raw));
        });
        expect(response).toMatch(/^HTTP\/1\.1 408 /);
        expect(response).toContain("REQUEST_TIMEOUT");
        expect((await send(app.port!, "/read", ["{}"], 2)).status).toBe(200);
      } finally {
        await app.stop();
      }
    },
  );

  it("never treats a caller-supplied content-length as proof of a measured size", async () => {
    const app = new App({ logger: new InMemoryLoggerAdapter("error") });
    await app.start();
    try {
      const response = await app.fetch(
        new Request("http://local/read", {
          method: "POST",
          headers: { "content-length": "2" },
          body: JSON.stringify("x".repeat(48)),
        }),
      );
      expect(response.status).toBe(413);
    } finally {
      await app.stop();
    }
  });
});
