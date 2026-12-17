import { timingSafeEqual } from "node:crypto";
import {
  Application,
  ConfigService,
  Guard,
  HttpContext,
  HttpException,
  Middleware,
  Module,
  Next,
  Service,
} from "@stele/core";
import { BookingModule } from "./bookings";
import { Calendar, CalendarProbe } from "./calendar";

class Credentials extends Service {
  static readonly inject = [ConfigService];
  private value = Buffer.alloc(0);
  constructor(private readonly config: ConfigService) {
    super();
  }
  override async start() {
    const token = this.config.getOrThrow("API_TOKEN");
    if (!/^[a-zA-Z0-9_-]{32,128}$/.test(token))
      throw new Error("Invalid API_TOKEN");
    this.value = Buffer.from("Bearer " + token);
  }
  matches(input: string) {
    const actual = Buffer.from(input);
    return (
      actual.length === this.value.length && timingSafeEqual(actual, this.value)
    );
  }
  override async stop() {
    this.value.fill(0);
  }
}
class Access extends Guard {
  static readonly inject = [Credentials];
  constructor(private readonly credentials: Credentials) {
    super();
  }
  allows(ctx: HttpContext) {
    if (!this.credentials.matches(ctx.headers.get("authorization") ?? ""))
      throw HttpException.unauthorized({
        headers: { "WWW-Authenticate": "Bearer" },
      });
    return true;
  }
}
class Privacy extends Middleware {
  async handle(_ctx: HttpContext, next: Next) {
    const response = await next.run();
    response.headers.set("cache-control", "no-store");
    return response;
  }
}
class StorageModule extends Module {
  override readonly services = [Calendar];
  override readonly probes = [CalendarProbe];
}
export class Atelier extends Application {
  override readonly guards = [Access];
  override readonly middleware = [Privacy];
  override readonly modules = [StorageModule, BookingModule];
  constructor(
    config = new ConfigService({
      PORT: "4601",
      NODE_ENV: "production",
      ...process.env,
    }),
  ) {
    super({
      config,
      security: {
        allowedOrigins: config.getList("CORS_ALLOWED_ORIGINS"),
        allowedHeaders: [
          "Content-Type",
          "Authorization",
          "Idempotency-Key",
          "X-Request-ID",
        ],
      },
      probeCacheMs: 0,
      shutdownTimeoutMs: 3000,
    });
  }
  shutdown() {
    void this.stop().catch(this.failure.bind(this));
  }
  private failure() {
    console.error("Atelier shutdown failed");
    process.exitCode = 1;
  }
}
