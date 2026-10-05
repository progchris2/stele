import { describe, expect, it, vi } from "vitest";
import { AbstractController } from "@/shared/application/port/in/controllers/abstract.controller";
import type { Handler } from "@stele/router/definitions";

const request = new Request("https://example.com");
const context = {
  method: "GET",
  pathname: "/",
  params: {},
  query: new URLSearchParams(),
};

class Controller extends AbstractController<string> {}

class RenderController extends Controller {
  json = () => this.render({ ok: true }, { status: 201 });
  html = () => this.renderSSR("hello", { status: 202 });
}

describe("AbstractController", () => {
  it("uses a direct HTTP handler without a resolver", async () => {
    const handler: Handler = vi.fn(() => new Response("direct"));
    const controller = new Controller(undefined, handler);
    expect(controller.handle).toBe(handler);
    expect(await (await controller.handle(request, context)).text()).toBe("direct");
    expect(handler).toHaveBeenCalledWith(request, context);
  });

  it("resolves input before calling the handler", async () => {
    const resolve = vi.fn(async () => "input");
    const handler = vi.fn(() => new Response("resolved"));
    const controller = new Controller({ resolve }, handler);
    await controller.handle(request, context);
    expect(resolve).toHaveBeenCalledWith(request, context);
    expect(handler).toHaveBeenCalledWith("input", context);
  });

  it("delegates resolution errors with request and context", async () => {
    const error = new Error("invalid input");
    const handler = vi.fn(() => new Response());
    const onError = vi.fn(() => new Response(null, { status: 400 }));
    const controller = new Controller(
      { resolve: async () => { throw error; } }, handler, onError,
    );
    expect((await controller.handle(request, context)).status).toBe(400);
    expect(onError).toHaveBeenCalledWith(error, context, request);
    expect(handler).not.toHaveBeenCalled();
  });

  it("fails explicitly instead of recursively when no handler is supplied", () => {
    expect(() => new Controller().handle(request, context)).toThrow(
      "Controller must provide or override handle",
    );
  });

  it("allows subclasses to override handle", async () => {
    class CustomController extends Controller {
      override readonly handle: Handler = () => new Response("override");
    }
    expect(await (await new CustomController().handle(request, context)).text()).toBe("override");
  });

  it("preserves response options for JSON and SSR", async () => {
    const controller = new RenderController();
    expect(controller.json().status).toBe(201);
    expect(await controller.json().json()).toEqual({ ok: true });
    expect(controller.html().status).toBe(202);
    expect(await controller.html().text()).toBe("hello");
  });
});
