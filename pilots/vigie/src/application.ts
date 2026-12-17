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
} from "@stele/core";
import { z } from "zod";
import { History, StoreProbe } from "./history";
import { ReadingFeed } from "./feed";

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
    body: z.strictObject({
      temperature: z.number().min(-80).max(80),
      humidity: z.number().min(0).max(100),
    }),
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
    headers: z.object({
      "last-event-id": z
        .string()
        .regex(/^[0-9]{1,16}-[0-9]{1,10}$/)
        .optional(),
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
    return Response.json(
      await this.history.latest(params.station, Number(query.limit ?? 20)),
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  async stream(ctx: HttpContext<"/:station/events", Resume>) {
    const { params, headers } = ctx.validated;
    if (ctx.method === "HEAD")
      return new Response(null, {
        headers: { "Content-Type": "text/event-stream" },
      });
    const cursor =
      headers["last-event-id"] ??
      (await this.history.latest(params.station, 1))[0]?.id ??
      "0-0";
    return new ReadingFeed(
      this.history,
      params.station,
      AbortSignal.any([ctx.signal, ctx.draining]),
      cursor,
    ).response(ctx);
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
    router.get("/:station/events", Observations, "stream", {
      validator: Resume,
      docs: {
        summary: "Suivre les mesures SSE",
        responses: { 200: "text/event-stream" },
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
