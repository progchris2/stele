import { Controller, type HttpContext, HttpException, RouteGroup, type Router } from "stele-core";

export class HelloController extends Controller {
  greet(ctx: HttpContext<"/:name">) {
    let name: string;
    try {
      name = decodeURIComponent(ctx.params.name).trim();
    } catch {
      throw HttpException.badRequest({ code: "INVALID_ENCODING" });
    }
    if (!/^[\p{L}\p{M}0-9 '’-]{1,48}$/u.test(name)) {
      throw HttpException.badRequest({ code: "INVALID_NAME" });
    }
    return { message: "Hello, " + name + "!" };
  }
}

export class HelloRoutes extends RouteGroup {
  override readonly prefix = "/api/hello";

  register(router: Router) {
    router.get("/:name", HelloController, "greet", {
      docs: { summary: "Greet a visitor", responses: { 200: "Greeting", 400: "Invalid name" } },
    });
  }
}
