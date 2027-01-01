import assert from "node:assert/strict";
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
  type HttpContext,
  type OperationContext,
  type Principal,
  type Router,
} from "stele-core";
import { tcp } from "stele-tcp";
import { connectTcp, type TcpClient, type TcpMethod } from "stele-tcp/client";

type Reservation = { sku: string };
type Receipt = { confirmed: boolean };
export const reserve: TcpMethod<Reservation, Receipt> = {
  name: "reserve",
  parseInput(raw) {
    if (
      !raw ||
      typeof raw !== "object" ||
      Object.keys(raw).length !== 1 ||
      !("sku" in raw) ||
      typeof raw.sku !== "string" ||
      !/^[A-Z0-9-]{1,32}$/.test(raw.sku)
    )
      throw new TypeError("Invalid reservation");
    return { sku: raw.sku };
  },
  parseOutput(raw) {
    if (
      !raw ||
      typeof raw !== "object" ||
      Object.keys(raw).length !== 1 ||
      !("confirmed" in raw) ||
      typeof raw.confirmed !== "boolean"
    )
      throw new TypeError("Invalid receipt");
    return { confirmed: raw.confirmed };
  },
};

// Loopback demonstration only. Both endpoints look up the tenant here.
const accounts = new Map<string, Principal>([
  ["alice", { subject: "alice", tenant: "north" }],
  ["bob", { subject: "bob", tenant: "north" }],
  ["carol", { subject: "carol", tenant: "south" }],
]);

class ReserveAccess extends OperationPolicy<Reservation> {
  permits({ sku }: Reservation, principal?: Principal) {
    return (
      sku === "A" &&
      !!principal &&
      accounts.get(principal.subject)?.tenant === principal.tenant
    );
  }

  async allows(input: Reservation, ctx: OperationContext) {
    return this.permits(input, ctx.principal);
  }
}

class Stock extends Service {
  private readonly sold = new Set<string>();

  reserve({ tenant }: Principal): Receipt {
    // One unit of A per tenant. Check and commit before yielding.
    const confirmed = !this.sold.has(tenant);
    this.sold.add(tenant);
    return { confirmed };
  }
}

class Reserve extends OperationHandler<Reservation, Receipt> {
  static readonly inject = [Stock];
  constructor(private readonly stock: Stock) {
    super();
  }
  async handle(_input: Reservation, ctx: OperationContext) {
    return this.stock.reserve(ctx.principal!);
  }
}

export const reserveOperation = operation({
  name: reserve.name,
  parse: reserve.parseInput,
  access: ReserveAccess,
  handler: Reserve,
});

class Shop extends Controller {
  static readonly inject = [Stock, ReserveAccess] as const;
  constructor(
    private readonly stock: Stock,
    private readonly access: ReserveAccess,
  ) {
    super();
  }

  async reserve(ctx: HttpContext) {
    const credential = ctx.headers
      .get("authorization")
      ?.match(/^Bearer (\S+)$/i)?.[1];
    const principal = credential && accounts.get(credential);
    if (!principal) throw HttpException.unauthorized();
    let input: Reservation;
    try {
      input = reserve.parseInput(await ctx.request.json());
    } catch {
      throw HttpException.badRequest({ code: "invalid" });
    }
    if (!this.access.permits(input, principal))
      throw HttpException.forbidden({ code: "denied" });
    return Response.json(this.stock.reserve(principal));
  }
}

class Routes extends RouteGroup {
  register(router: Router) {
    router.post("/reservations", Shop, "reserve");
  }
}

export function reservationTransport(onBound: (port: number) => void) {
  return tcp({
    name: "stock",
    port: 0,
    onBound,
    operations: [reserveOperation],
    async authenticate(credential, signal) {
      signal.throwIfAborted();
      const principal = accounts.get(credential);
      if (!principal) throw new Error("Invalid demo credential");
      return { principal, expiresAtMs: Date.now() + 60_000 };
    },
  });
}

export function reservationDemo(onBound: (port: number) => void): Application {
  class Demo extends Application {
    override readonly groups = [Routes];
  }
  return new Demo({
    config: new ConfigService({ HOST: "127.0.0.1", METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    transports: [reservationTransport(onBound)],
  });
}

// Share one connection only among calls made with the same credential.
export class ReservationClient extends Service {
  private connection?: Promise<TcpClient>;
  private closing?: Promise<void>;
  constructor(private readonly open: () => Promise<TcpClient>) {
    super();
  }
  async reserve(sku: string) {
    if (this.closing) throw new Error("Reservation client stopped");
    const client = await (this.connection ??= this.open());
    return client.call(reserve, { sku });
  }
  override stop() {
    // If dialing failed, the caller already received that error.
    return (this.closing ??=
      this.connection?.then(
        (client) => client.close(),
        () => undefined,
      ) ?? Promise.resolve());
  }
}

if (import.meta.main) {
  let port = 0;
  const app = reservationDemo((bound) => (port = bound));
  const service = new ReservationClient(() =>
    connectTcp({ port, credential: "bob" }),
  );
  try {
    await app.listen(0);
    const http = app.fetch(
      new Request("http://127.0.0.1/reservations", {
        method: "POST",
        headers: {
          authorization: "Bearer alice",
          "content-type": "application/json",
        },
        body: JSON.stringify({ sku: "A" }),
      }),
    );
    const receipts = await Promise.all([
      http.then(async (response) => reserve.parseOutput(await response.json())),
      service.reserve("A"),
    ]);
    assert.equal(receipts.filter((r) => r.confirmed).length, 1);
    console.log("One unit reserved across HTTP and TCP");
  } finally {
    await service.stop().finally(() => app.stop());
  }
}
