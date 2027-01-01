import {
  Application,
  ConfigService,
  Controller,
  HttpException,
  InMemoryLoggerAdapter,
  Logger,
  RouteGroup,
  Service,
  Token,
  value,
  type HttpContext,
  type Router,
  type ServiceOverride,
} from "stele-core";
import { DatabaseService } from "stele-database";
import { CommittedPublicationError, event, LocalEvents } from "stele-events";

type Availability = { sku: string; remaining: number };
type Receipt = Availability & { confirmed: boolean };
type Identity = { tenant: string; subject: string };

export interface AvailabilitySink {
  send(tenant: string, data: Availability): Promise<void>;
}
const AvailabilitySink = new Token<AvailabilitySink>("AvailabilitySink");

const StockReserved = event("StockReserved", (raw): Identity & Availability => {
  if (
    !raw ||
    typeof raw !== "object" ||
    !("tenant" in raw) ||
    typeof raw.tenant !== "string" ||
    !("subject" in raw) ||
    typeof raw.subject !== "string" ||
    !("sku" in raw) ||
    typeof raw.sku !== "string" ||
    !("remaining" in raw) ||
    typeof raw.remaining !== "number" ||
    !Number.isSafeInteger(raw.remaining) ||
    raw.remaining < 0
  )
    throw new TypeError("Invalid StockReserved event");
  const { tenant, subject, sku, remaining } = raw;
  return { tenant, subject, sku, remaining };
});

class AvailabilitySubscriber extends Service {
  static readonly inject = [LocalEvents, AvailabilitySink] as const;
  private remove?: () => void;

  constructor(
    private readonly events: LocalEvents,
    private readonly sink: AvailabilitySink,
  ) {
    super();
  }
  override async start() {
    this.remove = this.events.subscribe(
      StockReserved,
      ({ tenant, sku, remaining }) =>
        this.sink.send(tenant, { sku, remaining }),
    );
  }
  override async stop() {
    this.remove?.();
  }
}

class StockService extends Service {
  static readonly inject = [DatabaseService, LocalEvents, Logger] as const;
  constructor(
    private readonly db: DatabaseService,
    private readonly events: LocalEvents,
    private readonly logger: Logger,
  ) {
    super();
  }

  override async start() {
    await this.db.query(`CREATE TABLE stock (
      tenant TEXT NOT NULL, sku TEXT NOT NULL, remaining INTEGER NOT NULL,
      PRIMARY KEY (tenant, sku)
    )`);
    await this.db.query(
      "INSERT INTO stock VALUES ('north', 'A', 1), ('south', 'A', 1)",
    );
  }

  async reserve(sku: string, { tenant, subject }: Identity): Promise<Receipt> {
    try {
      return await this.events.transaction(this.db, async (tx, pending) => {
        const { rows } = await tx.query<{ remaining: number }>(
          `UPDATE stock SET remaining = remaining - 1
           WHERE tenant = ? AND sku = ? AND remaining > 0 RETURNING remaining`,
          [tenant, sku],
        );
        const stock = rows[0];
        if (stock)
          pending.add(StockReserved, {
            tenant,
            subject,
            sku,
            remaining: stock.remaining,
          });
        return { sku, confirmed: !!stock, remaining: stock?.remaining ?? 0 };
      });
    } catch (error) {
      if (!(error instanceof CommittedPublicationError)) throw error;
      this.logger.error("Availability delivery failed after commit");
      return error.result;
    }
  }
}

// Fixed active sessions for app.fetch() fixtures. These IDs are public test
// data. Only the server-side directory supplies the tenant and subject.
const sessions = new Map<string, Identity>([
  ["demo-alice", { tenant: "north", subject: "alice" }],
  ["demo-bob", { tenant: "north", subject: "bob" }],
  ["demo-carol", { tenant: "south", subject: "carol" }],
]);

class Shop extends Controller {
  static readonly inject = [StockService] as const;
  constructor(private readonly stock: StockService) {
    super();
  }

  async reserve(ctx: HttpContext) {
    const identity = sessions.get(ctx.headers.get("x-demo-session") ?? "");
    if (!identity) throw HttpException.unauthorized();
    const body: unknown = await ctx.request.json().catch(() => undefined);
    if (
      !body ||
      typeof body !== "object" ||
      Object.keys(body).length !== 1 ||
      !("sku" in body) ||
      body.sku !== "A"
    )
      throw HttpException.badRequest();
    return Response.json(await this.stock.reserve(body.sku, identity));
  }
}

class Routes extends RouteGroup {
  register(router: Router) {
    router.post("/reserve", Shop, "reserve");
  }
}

export function reservationDemo(
  sink: AvailabilitySink,
  overrides: readonly ServiceOverride[] = [],
): Application {
  class Demo extends Application {
    override readonly services = [AvailabilitySubscriber];
    override readonly groups = [Routes];
    override readonly providers = [value(AvailabilitySink, sink)];
  }
  return new Demo({
    config: new ConfigService({ DATABASE_URL: "sqlite://:memory:" }),
    logger: new InMemoryLoggerAdapter("error"),
    overrides,
    httpListen: false,
  });
}

if (import.meta.main) {
  const app = reservationDemo({
    async send(tenant, data) {
      console.log("Availability", tenant, data);
    },
  });
  try {
    await app.start();
    await Promise.all(
      ["demo-alice", "demo-bob"].map(async (session) => {
        const response = await app.fetch(
          new Request("http://demo/reserve", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-demo-session": session,
            },
            body: JSON.stringify({ sku: "A" }),
          }),
        );
        if (!response.ok)
          throw new Error(`Reservation failed (HTTP ${response.status})`);
        console.log("Receipt", await response.json());
      }),
    );
  } finally {
    await app.stop();
  }
}
