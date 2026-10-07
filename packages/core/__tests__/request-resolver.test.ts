import { describe, expect, it, vi } from "vitest";

const mock = vi.fn;
import { withInput, type RequestResolver } from "../http/request-resolver";
import type { RouteContext } from "../router/definitions";

const context: RouteContext = {
  method: "GET",
  pathname: "/users/42",
  params: { id: "42" },
  query: new URLSearchParams("details=true"),
  body: undefined,
};

describe("withInput", () => {
  it("resolves typed input before calling the handler", async () => {
    const resolver: RequestResolver<{ id: string }> = {
      resolve: mock().mockResolvedValue({ id: "42" }),
    };
    const typedHandler = mock().mockResolvedValue(Response.json({ id: "42" }));
    const handler = withInput(resolver, typedHandler);
    const request = new Request("http://localhost/users/42");

    const response = await handler(request, context);

    expect(resolver.resolve).toHaveBeenCalledWith(request, context);
    expect(typedHandler).toHaveBeenCalledWith({ id: "42" }, context);
    expect(await response.json()).toEqual({ id: "42" });
  });

  it("delegates resolver errors to the route error handler", async () => {
    const error = new Error("invalid input");
    const resolver: RequestResolver<never> = {
      resolve: mock().mockRejectedValue(error),
    };
    const onError = mock()
      .mockReturnValue(Response.json({ error: "invalid" }, { status: 400 }));
    const handler = withInput(resolver, mock(), onError);
    const request = new Request("http://localhost/users/42");

    const response = await handler(request, context);

    expect(onError).toHaveBeenCalledWith(error, context, request);
    expect(response.status).toBe(400);
  });
});
