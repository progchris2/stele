import {
  Controller,
  type HttpContext,
  type Inject,
  RouteGroup,
  type Router,
  Validator,
} from "stele-core";
import { z } from "zod";
import { Archives } from "./archive";
import { hotels } from "./dataset";

const hotelParams = z.strictObject({ hotel: z.enum(hotels) });
const noQuery = z.strictObject({});

class Page extends Validator {
  readonly schemas = {
    params: hotelParams,
    query: z.strictObject({
      page: z
        .string()
        .regex(/^[1-9][0-9]{0,3}$/)
        .optional(),
      limit: z.enum(["25", "50", "100"]).optional(),
    }),
  };
}

class FullIndex extends Validator {
  readonly schemas = { params: hotelParams, query: noQuery };
}

class ById extends Validator {
  readonly schemas = {
    params: hotelParams.extend({ id: z.string().regex(/^[1-9][0-9]{0,5}$/) }),
    query: noQuery,
  };
}

class Reports extends Controller {
  static readonly inject = [Archives] as const satisfies Inject<typeof Reports>;
  constructor(private readonly archives: Archives) {
    super();
  }

  page(ctx: HttpContext<"/", Page>) {
    const { params, query } = ctx.validated;
    return this.archives
      .forHotel(params.hotel)
      .page(Number(query.page ?? 1), Number(query.limit ?? 50));
  }

  async list(ctx: HttpContext<"/all", FullIndex>) {
    const { hotel } = ctx.validated.params;
    return this.json(await this.archives.forHotel(hotel).all());
  }

  async show(ctx: HttpContext<"/:id", ById>) {
    const { hotel, id } = ctx.validated.params;
    return this.json(await this.archives.forHotel(hotel).detail(Number(id)));
  }

  private json(bytes: Uint8Array) {
    return new Response(bytes, {
      headers: { "content-type": "application/json" },
    });
  }
}

export class ReportRoutes extends RouteGroup {
  override readonly prefix = "/hotels/:hotel/reports";
  register(router: Router) {
    const errors = {
      400: "Paramètres invalides",
      401: "Jeton absent ou invalide",
      403: "Hôtel interdit",
      503: "Archive indisponible",
    };
    router.get("/", Reports, "page", {
      validator: Page,
      docs: {
        summary:
          "Résumés par ordre d’identifiant, page 1 de 50 éléments par défaut",
        responses: { 200: "Page de résumés", ...errors },
      },
    });
    router.get("/all", Reports, "list", {
      validator: FullIndex,
      docs: {
        summary: "Index complet",
        responses: { 200: "Tous les résumés", ...errors },
      },
    });
    router.get("/:id", Reports, "show", {
      validator: ById,
      docs: {
        summary: "Prévisions sur 365 jours",
        responses: { 200: "Rapport", 404: "Rapport inconnu", ...errors },
      },
    });
  }
}
