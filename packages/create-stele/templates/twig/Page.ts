import { Controller, type HttpContext } from "stele-core";
import { Form, Session } from "stele-view/forms";
import { View } from "stele-view/twig";
import { Vite } from "stele-view/vite";

class Note extends Form<string> {
  protected validate(fields: URLSearchParams) {
    const data = fields.get("note")?.trim();
    if (!data || data.length > 120)
      return { errors: { note: "Enter a note of 1 to 120 characters." } };
    return { data };
  }
}

class Templates extends View {
  constructor() {
    super({ reload: process.env.NODE_ENV === "development" });
  }
}

export class Page extends Controller {
  static readonly saveOptions = {};
  static readonly inject = [Templates, Vite] as const;
  constructor(
    private readonly view: Templates,
    private readonly vite: Vite,
  ) {
    super();
  }

  asset(ctx: HttpContext) {
    return this.vite.serve(ctx.pathname);
  }

  async index(ctx: HttpContext, error = "") {
    const session = Session.from(ctx);
    return this.view.render(
      "index",
      {
        assets: await this.vite.assets("__ENTRY__"),
        csrf: session.csrf,
        notes: session.get("notes") ?? [],
        error,
      },
      { status: error ? 422 : 200 },
    );
  }

  async save(ctx: HttpContext) {
    const result = await new Note().submit(ctx);
    if ("errors" in result) return this.index(ctx, result.errors.note);
    const session = Session.from(ctx);
    const notes = (session.get("notes") ?? []) as string[];
    session.set("notes", [result.data, ...notes].slice(0, 20));
    return new Response(null, { status: 303, headers: { Location: "/" } });
  }
}
