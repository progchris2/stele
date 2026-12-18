import { describe, expect, it } from "vitest";
import {
  Application,
  Controller,
  HttpContext,
  InMemoryLoggerAdapter,
  Middleware,
  Next,
  RouteGroup,
  type Router,
} from "../index";
import { BufferedResponse } from "../http/response-work";

class Rewrite extends Middleware {
  static exposed: Response;
  async handle(_ctx: HttpContext, next: Next) {
    const response = await next.run();
    response.headers.set(
      "Access-Control-Allow-Origin",
      "https://spoof.invalid",
    );
    response.headers.set("X-Request-ID", "spoof");
    response.headers.set("Vary", "Accept");
    Rewrite.exposed = response;
    return response;
  }
}
class Show extends Controller {
  json(ctx: HttpContext<"/json/:id" | "/exposed/:id">) {
    return { id: ctx.params.id, correlation: ctx.requestId };
  }
  async text() {
    return "Hello";
  }
  empty() {}
  native() {
    return new Response("native", {
      headers: {
        "Access-Control-Expose-Headers": "X-Secret",
        "X-Request-ID": "spoof",
      },
    });
  }
}
class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/json/:id", Show, "json");
    router.get("/text", Show, "text");
    router.get("/empty", Show, "empty");
    router.get("/native", Show, "native");
    router.get("/exposed/:id", Show, "json", { middleware: [Rewrite] });
  }
}
class Api extends Application {
  override readonly groups = [Routes];
}
describe("HTTP response isolation", () => {
  it("only releases a private serialized response once, for its own request", () => {
    const request = new Request("http://local/");
    const other = new Request(request);
    const response = BufferedResponse.encode({ ok: true }, request);
    expect(BufferedResponse.release(other, response)).toBe(false);
    expect(BufferedResponse.release(request, new Response(response.body))).toBe(
      false,
    );
    expect(BufferedResponse.release(request, response)).toBe(true);
    expect(BufferedResponse.release(request, response)).toBe(false);

    const native = new Response("body", { headers: { "content-length": "4" } });
    expect(BufferedResponse.encode(native, request)).toBe(native);
    expect(BufferedResponse.release(request, native)).toBe(false);
    expect(
      BufferedResponse.release(
        request,
        BufferedResponse.encode("text", request),
      ),
    ).toBe(false);
    expect(
      BufferedResponse.release(
        request,
        BufferedResponse.encode({ shared: true }),
      ),
    ).toBe(false);
    const head = new Request(request, { method: "HEAD" });
    expect(
      BufferedResponse.release(
        head,
        BufferedResponse.encode({ skip: true }, head),
      ),
    ).toBe(false);
  });

  it.each([false, true])(
    "keeps request IDs, policy and bodies isolated (socket=%s)",
    async (network) => {
      const origin = "https://app.example";
      const app = new Api({
        logger: new InMemoryLoggerAdapter("error"),
        security: {
          allowedOrigins: [origin],
          credentials: true,
          strictTransportSecurity: "max-age=300",
        },
      });
      if (network) await app.listen(0);
      else await app.start();
      const send = (path: string, id: string, method = "GET", cors = false) => {
        const request = new Request(
          "http://127.0.0.1:" + (app.port ?? 80) + path,
          {
            method,
            headers: {
              "X-Request-ID": id,
              ...(cors ? { Origin: origin } : {}),
            },
          },
        );
        return network ? fetch(request) : app.fetch(request);
      };
      try {
        await Promise.all(
          Array.from({ length: 32 }, async (_, i) => {
            const id = "case-" + i;
            const response = await send("/json/" + i, id, "GET", i % 2 === 0);
            expect(response.headers.get("x-request-id")).toBe(id);
            expect(response.headers.get("access-control-allow-origin")).toBe(
              i % 2 === 0 ? origin : null,
            );
            expect(
              response.headers.get("access-control-allow-credentials"),
            ).toBe(i % 2 === 0 ? "true" : null);
            expect(response.headers.get("vary")).toContain("Origin");
            expect(response.headers.get("strict-transport-security")).toBe(
              "max-age=300",
            );
            expect(response.headers.get("x-frame-options")).toBe("DENY");
            expect(response.headers.get("content-security-policy")).toContain(
              "frame-ancestors",
            );
            expect(response.headers.get("x-content-type-options")).toBe(
              "nosniff",
            );
            expect(await response.json()).toEqual({
              id: String(i),
              correlation: id,
            });
          }),
        );
        for (const path of ["/text", "/json/42", "/empty"]) {
          const head = await send(path, "head", "HEAD");
          expect(head.status).toBe(path === "/empty" ? 204 : 200);
          expect(head.headers.get("x-request-id")).toBe("head");
          expect(await head.text()).toBe("");
        }
        const text = await send("/text", "text");
        const head = await send("/text", "head-text", "HEAD");
        expect(text.headers.get("content-type")).toBe(
          head.headers.get("content-type"),
        );
        expect(await text.text()).toBe("Hello");
        expect((await send("/empty", "empty")).status).toBe(204);
        const native = await send("/native", "native");
        expect(native.headers.has("access-control-expose-headers")).toBe(false);
        expect(native.headers.get("x-request-id")).toBe("native");
        expect(await native.text()).toBe("native");
        const exposed = await send("/exposed/12", "middleware");
        expect(exposed.headers.has("access-control-allow-origin")).toBe(false);
        expect(exposed.headers.get("x-request-id")).toBe("middleware");
        expect(exposed.headers.get("vary")).toBe("Accept, Origin");
        expect(Rewrite.exposed.headers.get("x-request-id")).toBe("spoof");
        expect(await exposed.json()).toEqual({
          id: "12",
          correlation: "middleware",
        });
        if (network)
          expect(app.metrics).toContain(
            'stele_http_duration_seconds_count{route="/json/:id",status="2xx",method="GET"} 32',
          );
      } finally {
        await app.stop();
      }
      expect(app.hasPendingWork()).toBe(false);
    },
  );
});
