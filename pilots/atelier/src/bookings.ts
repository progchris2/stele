import {
  Controller,
  HttpContext,
  HttpException,
  Middleware,
  Next,
  Module,
  RouteGroup,
  type Router,
  Validator,
} from "@stele/core";
import { z } from "zod";
import { SQLiteError } from "bun:sqlite";
import { Calendar } from "./calendar";

class Reserve extends Validator {
  override readonly bodyRequired = true;
  readonly schemas = {
    headers: z.object({
      "idempotency-key": z.string().regex(/^[A-Za-z0-9_-]{8,96}$/),
    }),
    body: z.strictObject({
      room: z.enum(["studio", "loft"]),
      subject: z.string().trim().min(1).max(120),
      startsAt: z.iso.datetime({ offset: true }),
      minutes: z.int().min(15).max(480),
    }),
  };
}
class ById extends Validator {
  readonly schemas = { params: z.object({ id: z.uuid() }) };
}
class Agenda extends Validator {
  readonly schemas = {
    query: z.strictObject({
      room: z.enum(["studio", "loft"]),
      day: z.iso.date(),
    }),
  };
}

class Bookings extends Controller {
  static readonly inject = [Calendar];
  constructor(private readonly calendar: Calendar) {
    super();
  }
  async reserve(ctx: HttpContext<"/", Reserve>) {
    const { headers, body } = ctx.validated;
    const startsAt = Date.parse(body.startsAt);
    const { booking, created } = await this.calendar.reserve(
      headers["idempotency-key"],
      {
        room: body.room,
        subject: body.subject,
        startsAt,
        endsAt: startsAt + body.minutes * 60000,
      },
    );
    return Response.json(booking, {
      status: created ? 201 : 200,
      headers: { Location: "/bookings/" + booking.id },
    });
  }
  show(ctx: HttpContext<"/:id", ById>) {
    return this.calendar.find(ctx.validated.params.id);
  }
  cancel(ctx: HttpContext<"/:id", ById>) {
    return this.calendar.cancel(ctx.validated.params.id);
  }
  agenda(ctx: HttpContext<"/", Agenda>) {
    const { room, day } = ctx.validated.query;
    return this.calendar.list(room, day);
  }
}
class BookingRoutes extends RouteGroup {
  override readonly prefix = "/bookings";
  register(router: Router) {
    router.post("/", Bookings, "reserve", {
      validator: Reserve,
      docs: {
        summary: "Réserver une salle",
        responses: {
          201: "Créée",
          200: "Demande rejouée",
          409: "Conflit",
          503: "Verrou temporaire",
        },
      },
    });
    router.get("/", Bookings, "agenda", {
      validator: Agenda,
      docs: { summary: "Planning du jour UTC" },
    });
    router.get("/:id", Bookings, "show", { validator: ById });
    router.delete("/:id", Bookings, "cancel", {
      validator: ById,
      docs: {
        responses: {
          204: "Annulée",
          404: "Inconnue",
          503: "Verrou temporaire",
        },
      },
    });
  }
}
class Contention extends Middleware {
  async handle(_ctx: HttpContext, next: Next) {
    try {
      return await next.run();
    } catch (error) {
      if (
        error instanceof SQLiteError &&
        /^SQLITE_(BUSY|LOCKED)(_|$)/.test(error.code ?? "")
      )
        throw HttpException.serviceUnavailable(1, { code: "CALENDAR_BUSY" });
      throw error;
    }
  }
}

export class BookingModule extends Module {
  override readonly middleware = [Contention];
  override readonly groups = [BookingRoutes];
}
