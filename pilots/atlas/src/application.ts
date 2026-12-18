import { timingSafeEqual } from "node:crypto";
import {
  Application,
  ConfigService,
  Guard,
  type HttpContext,
  HttpException,
  type Inject,
  Middleware,
  Module,
  type Next,
  Service,
} from "stele-core";
import { Archives, ArchiveProbe } from "./archive";
import { hotels, type Hotel } from "./dataset";
import { ReportRoutes } from "./reports";

class Credentials extends Service {
  static readonly inject = [ConfigService] as const satisfies Inject<
    typeof Credentials
  >;
  private readonly tokens = new Map<Hotel, Buffer>();
  constructor(private readonly config: ConfigService) {
    super();
  }
  override async start() {
    const distinct = new Set<string>();
    for (const hotel of hotels) {
      const key = hotel.toUpperCase() + "_TOKEN";
      const token = this.config.getOrThrow(key);
      if (!/^[a-zA-Z0-9_-]{32,128}$/.test(token) || distinct.has(token))
        throw new Error("Invalid or duplicate " + key);
      distinct.add(token);
      this.tokens.set(hotel, Buffer.from("Bearer " + token));
    }
  }
  identify(header: string) {
    const value = Buffer.from(header);
    for (const [hotel, token] of this.tokens) {
      if (value.length === token.length && timingSafeEqual(value, token))
        return hotel;
    }
    throw HttpException.unauthorized();
  }
  override async stop() {
    for (const token of this.tokens.values()) token.fill(0);
    this.tokens.clear();
  }
}

class HotelAccess extends Guard {
  static readonly inject = [Credentials] as const satisfies Inject<
    typeof HotelAccess
  >;
  constructor(private readonly credentials: Credentials) {
    super();
  }
  allows(ctx: HttpContext<"/hotels/:hotel/reports">) {
    return (
      this.credentials.identify(ctx.headers.get("authorization") ?? "") ===
      ctx.params.hotel
    );
  }
}

class PrivateReports extends Middleware {
  async handle(_ctx: HttpContext, next: Next) {
    const response = await next.run();
    response.headers.set("cache-control", "private, no-store");
    return response;
  }
}

class ReportModule extends Module {
  override readonly services = [Credentials, Archives];
  override readonly groups = [ReportRoutes];
  override readonly guards = [HotelAccess];
  override readonly middleware = [PrivateReports];
  override readonly probes = [ArchiveProbe];
}

export class Atlas extends Application {
  override readonly modules = [ReportModule];
  constructor(
    config = new ConfigService({
      HOST: "127.0.0.1",
      PORT: "4603",
      NODE_ENV: "production",
      ...process.env,
    }),
  ) {
    super({ config, probeCacheMs: 0, shutdownTimeoutMs: 3000 });
  }
  shutdown() {
    void this.stop().catch(this.failure.bind(this));
  }
  private failure() {
    console.error("Atlas shutdown failed");
    process.exitCode = 1;
  }
}
