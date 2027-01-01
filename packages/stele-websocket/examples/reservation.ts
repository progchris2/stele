import {
  Application,
  ConfigService,
  Controller,
  HttpException,
  InMemoryLoggerAdapter,
  operation,
  OperationHandler,
  OperationPolicy,
  RouteGroup,
  Service,
  UpgradeHandshake,
  value,
  type HttpContext,
  type OperationContext,
  type Principal,
  type Router,
  type SessionGrant,
} from "stele-core";
import {
  websocket,
  type GroupDecision,
  type LocalGroups,
} from "stele-websocket";
import {
  reserve,
  type Availability,
  type Receipt,
  type Reservation,
} from "./contract";

type User = "alice" | "bob" | "carol";
type Tenant = "north" | "south";

// Test accounts, never a production login. Only the server chooses the tenant.
class Directory {
  readonly tenants = new Map<string, Tenant>([
    ["alice", "north"],
    ["bob", "north"],
    ["carol", "south"],
  ]);
  constructor(readonly origin: string) {}

  current(principal: Principal | undefined): principal is Principal {
    return (
      !!principal && this.tenants.get(principal.subject) === principal.tenant
    );
  }

  requireOrigin(ctx: HttpContext) {
    if (ctx.headers.get("origin") !== this.origin)
      throw HttpException.forbidden();
  }
}

class Sessions extends UpgradeHandshake {
  static readonly inject = [Directory];
  private readonly grants = new Map<string, SessionGrant>();

  constructor(private readonly directory: Directory) {
    super();
  }

  issue(raw: unknown) {
    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      Object.keys(raw).length !== 1 ||
      !("user" in raw) ||
      typeof raw.user !== "string"
    )
      throw HttpException.badRequest();
    const subject = raw.user;
    const tenant = this.directory.tenants.get(subject);
    if (!tenant) throw HttpException.badRequest();
    const now = Date.now();
    for (const [id, grant] of this.grants)
      if (grant.expiresAtMs <= now) this.grants.delete(id);
    const id = crypto.randomUUID();
    this.grants.set(id, {
      principal: { subject, tenant },
      expiresAtMs: now + 60_000,
    });
    return new Response(null, {
      status: 204,
      headers: {
        "Set-Cookie": `reservation=${id}; Path=/; Max-Age=60; HttpOnly; SameSite=Strict`,
        "Cache-Control": "no-store",
      },
    });
  }

  async accept(ctx: HttpContext): Promise<SessionGrant> {
    this.directory.requireOrigin(ctx);
    const cookie = ctx.headers
      .get("cookie")
      ?.match(/(?:^|;\s*)reservation=([^;]+)/);
    const grant = cookie?.[1] && this.grants.get(cookie[1]);
    if (!grant || grant.expiresAtMs <= Date.now())
      throw HttpException.unauthorized();
    if (!this.directory.current(grant.principal))
      throw HttpException.forbidden({ code: "denied" });
    return grant;
  }
}

class ReserveAccess extends OperationPolicy<Reservation> {
  static readonly inject = [Directory];
  constructor(private readonly directory: Directory) {
    super();
  }
  permits({ sku }: Reservation, principal?: Principal) {
    return sku === "A" && this.directory.current(principal);
  }
  async allows(input: Reservation, ctx: OperationContext) {
    return this.permits(input, ctx.principal);
  }
}

class AvailabilityAccess extends OperationPolicy<GroupDecision> {
  static readonly inject = [Directory];
  constructor(private readonly directory: Directory) {
    super();
  }
  async allows({ group }: GroupDecision, ctx: OperationContext) {
    return group === "availability" && this.directory.current(ctx.principal);
  }
}

class Notifications {
  groups: LocalGroups<Availability> | undefined;
}

class StockService extends Service {
  static readonly inject = [Notifications];
  private readonly sold = new Set<string>();
  constructor(private readonly notifications: Notifications) {
    super();
  }

  async reserve({ sku }: Reservation, { tenant }: Principal): Promise<Receipt> {
    // One unit of A per tenant. Commit before the first await.
    const confirmed = !this.sold.has(tenant);
    if (confirmed) {
      this.sold.add(tenant);
      await this.notifications.groups?.publish(tenant, "availability", {
        sku,
        remaining: 0,
      });
    }
    return { sku, confirmed, remaining: 0 };
  }
}

class Reserve extends OperationHandler<Reservation, Receipt> {
  static readonly inject = [StockService];
  constructor(private readonly stock: StockService) {
    super();
  }
  async handle(input: Reservation, ctx: OperationContext) {
    return this.stock.reserve(input, ctx.principal!);
  }
}

async function body(ctx: HttpContext): Promise<unknown> {
  try {
    return await ctx.request.json();
  } catch {
    throw HttpException.badRequest();
  }
}

class Shop extends Controller {
  static readonly inject = [
    Directory,
    Sessions,
    ReserveAccess,
    StockService,
  ] as const;
  constructor(
    private readonly directory: Directory,
    private readonly sessions: Sessions,
    private readonly access: ReserveAccess,
    private readonly stock: StockService,
  ) {
    super();
  }
  home() {
    return new Response(
      "<!doctype html><title>Local reservation demo</title>",
      {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }
  async login(ctx: HttpContext) {
    this.directory.requireOrigin(ctx);
    return this.sessions.issue(await body(ctx));
  }
  async reserve(ctx: HttpContext) {
    const { principal } = await this.sessions.accept(ctx);
    let input: Reservation;
    try {
      input = reserve.parseInput(await body(ctx));
    } catch {
      throw HttpException.badRequest({ code: "invalid" });
    }
    if (!this.access.permits(input, principal))
      throw HttpException.forbidden({ code: "denied" });
    return Response.json(await this.stock.reserve(input, principal));
  }
}

class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/", Shop, "home");
    router.post("/session", Shop, "login");
    router.post("/reservations", Shop, "reserve");
  }
}

/** Loopback-only test application. Choose the exact port before declaring the origin. */
export function reservationDemo(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new RangeError("Invalid port");
  const origin = new URL(`http://127.0.0.1:${port}`).origin;
  const directory = new Directory(origin);
  const notifications = new Notifications();
  class Demo extends Application {
    override readonly groups = [Routes];
    override readonly providers = [
      value(Directory, directory),
      value(Notifications, notifications),
    ];
  }
  const socket = websocket<Availability>({
    name: "stock",
    path: "/ws",
    upgrade: { handshake: Sessions, origins: [origin] },
    operations: [
      operation({
        name: reserve.name,
        parse: reserve.parseInput,
        access: ReserveAccess,
        handler: Reserve,
      }),
    ],
    groups: {
      access: AvailabilityAccess,
      onOpen(groups, signal) {
        notifications.groups = groups;
        signal.addEventListener(
          "abort",
          () => {
            if (notifications.groups === groups)
              notifications.groups = undefined;
          },
          { once: true },
        );
      },
    },
  });
  const app = new Demo({
    config: new ConfigService({
      HOST: "127.0.0.1",
      PORT: String(port),
      METRICS_PORT: "0",
    }),
    security: {
      allowedOrigins: [origin],
      contentSecurityPolicy: `default-src 'none'; script-src 'self'; connect-src 'self' ws://127.0.0.1:${port}; frame-ancestors 'none'`,
    },
    logger: new InMemoryLoggerAdapter("error"),
    transports: [socket],
  });
  return {
    app,
    origin,
    revoke(user: User) {
      directory.tenants.delete(user);
    },
    move(user: User, tenant: Tenant) {
      directory.tenants.set(user, tenant);
    },
  };
}
