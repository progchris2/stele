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
import { makeAnyClient } from "@connectrpc/connect";
import { grpc, unary } from "stele-grpc";
import {
  connectGrpc,
  type CallOptions,
  type GrpcClient,
} from "stele-grpc/client";
import { Inventory } from "./generated/inventory_pb";
import { reserve, type Reservation, type Receipt } from "./inventory";

// Loopback demonstration only. Both endpoints look up the tenant here.
const accounts = new Map<string, Principal>([
  ["alice", { subject: "alice", tenant: "north" }],
  ["bob", { subject: "bob", tenant: "north" }],
  ["carol", { subject: "carol", tenant: "south" }],
]);

function account(header: string | null) {
  const credential = header?.match(/^Bearer (\S+)$/i)?.[1];
  return credential && accounts.get(credential);
}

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

  reserve({ tenant }: Principal, { quantity }: Reservation): Receipt {
    // One unit of A per tenant. Check and commit before yielding.
    if (quantity > 1 || this.sold.has(tenant)) return { confirmed: false };
    this.sold.add(tenant);
    return { confirmed: true, reservationId: crypto.randomUUID() };
  }
}

class Reserve extends OperationHandler<Reservation, Receipt> {
  static readonly inject = [Stock];
  constructor(private readonly stock: Stock) {
    super();
  }
  async handle(input: Reservation, ctx: OperationContext) {
    return this.stock.reserve(ctx.principal!, input);
  }
}

export const reserveOperation = operation({
  name: "reserve",
  parse: reserve.input.parse,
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
    const principal = account(ctx.headers.get("authorization"));
    if (!principal) throw HttpException.unauthorized();
    let input: Reservation;
    try {
      input = reserve.input.parse(await ctx.request.json());
    } catch {
      throw HttpException.badRequest({ code: "invalid" });
    }
    if (!this.access.permits(input, principal))
      throw HttpException.forbidden({ code: "denied" });
    return Response.json(this.stock.reserve(principal, input));
  }
}

class Routes extends RouteGroup {
  register(router: Router) {
    router.post("/reservations", Shop, "reserve");
  }
}

export function reservationTransport(onBound: (port: number) => void) {
  return grpc({
    name: "stock",
    port: 0,
    onBound,
    routes: [unary(reserve, reserveOperation)],
    async authenticate(credential, signal) {
      signal.throwIfAborted();
      const principal = account(credential);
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

// Build only the unary binding from the generated Inventory descriptor.
// Each Service owns a channel for a single endpoint and trust configuration.
export class ReservationClient extends Service {
  private connection?: Promise<GrpcClient>;
  private closing?: Promise<void>;
  constructor(private readonly open: () => Promise<GrpcClient>) {
    super();
  }

  readonly inventory = makeAnyClient(Inventory, (method) => {
    if (method !== reserve.descriptor) return null;
    return async (input: Reservation, options?: CallOptions) => {
      if (this.closing) throw new Error("Reservation client stopped");
      const client = await (this.connection ??= this.open());
      return client.unary(reserve, input, options);
    };
  }) as {
    reserve(input: Reservation, options?: CallOptions): Promise<Receipt>;
  };

  override stop() {
    return (this.closing ??=
      this.connection?.then(
        (client) => client.close(),
        () => undefined,
      ) ?? Promise.resolve());
  }
}

if (import.meta.main) {
  let port = 0;
  let opens = 0;
  const app = reservationDemo((bound) => {
    port = bound;
  });
  const service = new ReservationClient(() => {
    opens++;
    return connectGrpc({ port });
  });
  const unit = { sku: "A", quantity: 1 };
  try {
    await app.listen(0);
    const http = app.fetch(
      new Request("http://127.0.0.1/reservations", {
        method: "POST",
        headers: {
          authorization: "Bearer alice",
          "content-type": "application/json",
        },
        body: JSON.stringify(unit),
      }),
    );
    const receipts = await Promise.all([
      http.then(async (response) =>
        reserve.output.parse(await response.json()),
      ),
      service.inventory.reserve(unit, { credential: "Bearer bob" }),
      service.inventory.reserve(unit, { credential: "Bearer alice" }),
    ]);
    assert.equal(receipts.filter((receipt) => receipt.confirmed).length, 1);
    assert.equal(opens, 1);
  } finally {
    await service.stop().finally(() => app.stop());
  }
  process.stdout.write(
    "One unit reserved across HTTP and gRPC on one shared channel\n",
  );
}
