import { timingSafeEqual } from "node:crypto";
import {
  Application,
  ConfigService,
  Controller,
  Guard,
  HttpContext,
  HttpException,
  Module,
  RouteGroup,
  Router,
  Service,
  Validator,
} from "stele-core";
import { sse } from "stele-sse";
import { z } from "zod";
import { History, reading, StoreProbe } from "./history";
import { cursorFor, position, readings, unavailable } from "./feed";

class AccessKey extends Service {
  static readonly inject = [ConfigService];
  private key = Buffer.alloc(0);
  constructor(private readonly config: ConfigService) {
    super();
  }
  override async start() {
    const token = this.config.getOrThrow("API_TOKEN");
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token))
      throw new Error("Invalid API_TOKEN");
    this.key = Buffer.from("Bearer " + token);
  }
  accepts(header: string) {
    const value = Buffer.from(header);
    return value.length === this.key.length && timingSafeEqual(value, this.key);
  }
  override async stop() {
    this.key.fill(0);
  }
}
class Writer extends Guard {
  static readonly inject = [AccessKey];
  constructor(private readonly token: AccessKey) {
    super();
  }
  allows(ctx: HttpContext) {
    if (!this.token.accepts(ctx.headers.get("authorization") ?? ""))
      throw HttpException.unauthorized({
        headers: { "WWW-Authenticate": "Bearer" },
      });
    return true;
  }
}

// Both stations are public for every read, including reconnects. A cursor
// only selects a position within the station validated for this request.
class Station extends Validator {
  protected readonly station = z.object({
    station: z.enum(["north", "south"]),
  });
  readonly schemas = { params: this.station };
}
class Measure extends Station {
  override readonly bodyRequired = true;
  override readonly schemas = {
    params: this.station,
    body: reading,
  };
}
class Latest extends Station {
  override readonly schemas = {
    params: this.station,
    query: z.strictObject({
      limit: z
        .string()
        .regex(/^(?:[1-9]|[1-4][0-9]|50)$/)
        .optional(),
    }),
  };
}
class Resume extends Station {
  override readonly schemas = {
    params: this.station,
    query: z.strictObject({
      v: z.literal("2").optional(),
      after: z.string().max(256).optional(),
    }),
    headers: z.object({
      "last-event-id": z.string().max(256).optional(),
    }),
  };
}
class Observations extends Controller {
  static readonly inject = [History];
  constructor(private readonly history: History) {
    super();
  }
  async record(ctx: HttpContext<"/:station/readings", Measure>) {
    const { params, body } = ctx.validated;
    return Response.json(await this.history.record(params.station, body), {
      status: 201,
    });
  }
  async recent(ctx: HttpContext<"/:station/readings", Latest>) {
    const { params, query } = ctx.validated;
    if (ctx.method === "HEAD") return this.head();
    return Response.json(
      await this.history.latest(params.station, Number(query.limit ?? 20)),
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  private head() {
    return new Response(null, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  }
  async snapshot(ctx: HttpContext<"/:station/snapshot", Station>) {
    if (ctx.method === "HEAD") return this.head();
    const { station } = ctx.validated.params;
    const { samples, cursor } = await this.history.snapshot(station);
    return Response.json(
      { samples, cursor: cursorFor(station, cursor) },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  async stream(ctx: HttpContext<"/:station/events", Resume>) {
    const {
      params: { station },
      query,
      headers,
    } = ctx.validated;
    const mode = query.v === "2" ? "resume" : "legacy";
    if (mode === "legacy" && query.after !== undefined)
      throw HttpException.badRequest();
    const supplied = headers["last-event-id"] ?? query.after;
    let cursor =
      supplied === undefined ? "" : position(station, supplied, mode);
    if (cursor === undefined) throw HttpException.badRequest();
    const options = { serialize: JSON.stringify, heartbeatMs: 2000 };
    if (supplied === undefined && ctx.method !== "HEAD") {
      // Establish the boundary before returning the response. The first
      // pull can happen after another reading has already been published.
      try {
        cursor = (await this.history.latest(station, 1))[0]?.id ?? "";
      } catch {
        return sse(ctx, unavailable, options);
      }
    }
    return sse(
      ctx,
      (signal) => readings(this.history, station, cursor, mode, signal),
      options,
    );
  }
}
class Monitoring extends RouteGroup {
  override readonly prefix = "/stations";
  register(router: Router) {
    router.post("/:station/readings", Observations, "record", {
      guards: [Writer],
      validator: Measure,
      docs: {
        summary: "Enregistrer une mesure",
        responses: {
          201: "Enregistrée",
          401: "Authentification requise",
          503: "Stockage indisponible",
        },
      },
    });
    router.get("/:station/readings", Observations, "recent", {
      validator: Latest,
      docs: { summary: "Historique du plus récent au plus ancien" },
    });
    router.get("/:station/snapshot", Observations, "snapshot", {
      validator: Station,
      docs: {
        summary: "Lire les 20 dernières mesures et leur curseur de reprise",
        responses: { 200: "Vue et curseur", 503: "Stockage indisponible" },
      },
    });
    router.get("/:station/events", Observations, "stream", {
      validator: Resume,
      docs: {
        summary: "Suivre les mesures SSE",
        responses: {
          200: "text/event-stream",
          400: "Curseur ou profil invalide",
        },
      },
    });
  }
}
class MonitoringModule extends Module {
  override readonly groups = [Monitoring];
  override readonly probes = [StoreProbe];
}
export class Vigie extends Application {
  override readonly modules = [MonitoringModule];
  constructor(
    config = new ConfigService({
      PORT: "4602",
      NODE_ENV: "production",
      ...process.env,
    }),
  ) {
    super({
      config,
      probeCacheMs: 0,
      probeBudgetMs: 250,
      shutdownTimeoutMs: 1600,
      rateLimit: {
        excludeHealth: true,
        limit: config.getNumber("MAX_REQUESTS", 360),
        windowMs: 60000,
      },
    });
  }
  shutdown() {
    void this.stop().catch(this.failure.bind(this));
  }
  private failure() {
    console.error("Vigie shutdown failed");
    process.exitCode = 1;
  }
}
