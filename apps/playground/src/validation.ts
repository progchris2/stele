import { Controller, type HttpContext, RouteGroup, type Router, Validator } from "stele-core";
import { z } from "zod";

export class MessageInput extends Validator {
  override readonly bodyRequired = true;
  readonly schemas = {
    body: z.strictObject({ text: z.string().trim().min(3).max(120) }),
  };
}

export class MessageController extends Controller {
  preview(ctx: HttpContext<"/messages", MessageInput>) {
    const { text } = ctx.validated.body;
    return { text, length: text.length };
  }
}

export class MessageRoutes extends RouteGroup {
  override readonly prefix = "/api";

  register(router: Router) {
    router.post("/messages", MessageController, "preview", {
      validator: MessageInput,
      docs: {
        summary: "Preview a message without storing it",
        responses: { 200: "Trimmed message", 400: "Invalid input", 415: "Expected JSON" },
      },
    });
  }
}
