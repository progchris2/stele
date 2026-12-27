import { Controller, HttpException, type HttpContext } from "stele-core";
import type { {{name}}Input, {{name}}PageInput } from "{{inputPath}}";
{{controllerImports}}

export class {{name}}Controller extends Controller {
  static readonly inject = [{{injections}}] as const;

  constructor(
{{parameters}}
  ) {
    super();
  }

  async create(ctx: HttpContext<"/", {{name}}Input>) {
    const item = await this.{{create}}(crypto.randomUUID(), ctx.validated.body);
    return Response.json(item, { status: 201, headers: { Location: "/{{plural}}/" + item.id } });
  }

  async index(ctx: HttpContext<"/", {{name}}PageInput>) {
    const { page, perPage } = ctx.validated.query;
    return this.{{list}}(page, perPage);
  }

  async show(ctx: HttpContext<"/:id">) {
    const item = await this.{{get}}(ctx.params.id);
    if (!item) throw HttpException.notFound({ code: "{{token}}_NOT_FOUND" });
    return item;
  }

  async update(ctx: HttpContext<"/:id", {{name}}Input>) {
    const item = await this.{{update}}(ctx.params.id, ctx.validated.body);
    if (!item) throw HttpException.notFound({ code: "{{token}}_NOT_FOUND" });
    return item;
  }

  async remove(ctx: HttpContext<"/:id">) {
    if (!await this.{{delete}}(ctx.params.id))
      throw HttpException.notFound({ code: "{{token}}_NOT_FOUND" });
    return new Response(null, { status: 204 });
  }
}
