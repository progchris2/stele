import { Controller, type HttpContext, Validator } from "stele-core";
import { z } from "zod";
import { Inertia } from "stele-view/inertia";
import { Session } from "stele-view/forms";
import { Vite } from "stele-view/vite";

class Selection extends Validator {
  override readonly bodyRequired = true;
  readonly schemas = { body: z.strictObject({ slot: z.string().max(80) }) };
}

export class Page extends Controller {
  static readonly inject = [Inertia, Vite] as const;
  static readonly saveOptions = { validator: Selection };
  private readonly slots = [
    "09:30 · Urban sketching",
    "11:00 · Bookbinding",
    "14:00 · Screen printing",
  ];

  constructor(
    private readonly inertia: Inertia,
    private readonly vite: Vite,
  ) {
    super();
  }
  asset(ctx: HttpContext) {
    return this.vite.serve(ctx.pathname);
  }

  async index(ctx: HttpContext) {
    const saved = Session.from(ctx).get("saved") ?? "";
    const personal = ctx.query.get("filter") === "saved";
    return this.inertia.render(
      ctx,
      "Agenda",
      {
        saved,
        personal,
        slots: personal
          ? this.slots.filter((slot) => slot === saved)
          : this.slots,
      },
      await this.vite.assets("__ENTRY__"),
    );
  }

  save(ctx: HttpContext<"/", Selection>) {
    const { slot } = ctx.validated.body;
    if (!this.slots.includes(slot))
      return this.inertia.invalid(ctx, "/", { slot: "Unknown workshop." });
    Session.from(ctx).set("saved", slot);
    return this.inertia.redirect("/?filter=saved");
  }
}
