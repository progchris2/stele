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
  StreamHandler,
  streamOperation,
  type OperationStream,
  RouteGroup,
  Service,
  type HttpContext,
  type OperationContext,
  type Principal,
  type Router,
} from "stele-core";
import { Code, makeAnyClient } from "@connectrpc/connect";
import { bidi, clientStream, grpc, serverStream, unary } from "stele-grpc";
import {
  connectGrpc,
  GrpcError,
  type CallOptions,
  type GrpcClient,
  type BidiCall,
} from "stele-grpc/client";
import { watchStock, type StockQuery, type StockLevel } from "./watch-stock";
import {
  countStock,
  addQuantity,
  type CountLine,
  type CountSummary,
} from "./count-stock";
import { checkStock } from "./check-stock";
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
  permits({ sku }: StockQuery, principal?: Principal) {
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
  private readonly watchers = new Set<(tenant: string) => void>();

  // One unit per tenant can change only once. Register before reading the
  // snapshot so a sale during the first write cannot be missed.
  async watch(
    tenant: string,
    call: OperationStream<StockQuery, StockLevel>,
    signal: AbortSignal,
  ) {
    const changed = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const notify = (owner: string) => {
      if (tenant === owner) changed.resolve();
    };
    const stop = () => cancelled.resolve();
    this.watchers.add(notify);
    signal.addEventListener("abort", stop, { once: true });
    try {
      signal.throwIfAborted();
      if (!this.sold.has(tenant)) {
        await call.send({ sku: "A", available: 1, revision: 0n });
        await Promise.race([changed.promise, cancelled.promise]);
        if (signal.aborted) return;
      }
      await call.send({ sku: "A", available: 0, revision: 1n });
      await cancelled.promise;
    } finally {
      this.watchers.delete(notify);
      signal.removeEventListener("abort", stop);
    }
  }

  level(tenant: string, sku: string): StockLevel {
    return this.sold.has(tenant)
      ? { sku, available: 0, revision: 1n }
      : { sku, available: 1, revision: 0n };
  }

  reserve({ tenant }: Principal, { quantity }: Reservation): Receipt {
    // One unit of A per tenant. Check and commit before yielding.
    if (quantity > 1 || this.sold.has(tenant)) return { confirmed: false };
    this.sold.add(tenant);
    for (const notify of this.watchers) notify(tenant);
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

class Subscriber extends OperationPolicy<void> {
  async allows(_: void, ctx: OperationContext) {
    return (
      !!ctx.principal &&
      accounts.get(ctx.principal.subject)?.tenant === ctx.principal.tenant
    );
  }
}

class StockAccess extends OperationPolicy<StockQuery> {
  static readonly inject = [ReserveAccess];
  constructor(private readonly access: ReserveAccess) {
    super();
  }
  async allows(query: StockQuery, ctx: OperationContext) {
    return this.access.permits(query, ctx.principal);
  }
}

class WatchStock extends StreamHandler<StockQuery, StockLevel> {
  static readonly inject = [Stock];
  constructor(private readonly stock: Stock) {
    super();
  }
  async handle(
    call: OperationStream<StockQuery, StockLevel>,
    ctx: OperationContext,
  ) {
    for await (const _ of call.input)
      await this.stock.watch(ctx.principal!.tenant, call, ctx.signal);
  }
}

export const watchOperation = streamOperation<StockQuery, StockLevel>({
  name: "watchStock",
  parse: watchStock.input.parse,
  access: { open: Subscriber, message: StockAccess },
  handler: WatchStock,
});

class CountStock extends StreamHandler<CountLine, CountSummary> {
  async handle(call: OperationStream<CountLine, CountSummary>) {
    let total = 0n;
    for await (const { quantity } of call.input)
      total = addQuantity(total, quantity);
    await call.send({ total });
  }
}

export const countOperation = streamOperation<CountLine, CountSummary>({
  name: "countStock",
  parse: countStock.input.parse,
  access: { open: Subscriber, message: StockAccess },
  handler: CountStock,
});

class CheckStock extends StreamHandler<StockQuery, StockLevel> {
  static readonly inject = [Stock];
  constructor(private readonly stock: Stock) {
    super();
  }
  async handle(
    call: OperationStream<StockQuery, StockLevel>,
    ctx: OperationContext,
  ) {
    for await (const { sku } of call.input)
      await call.send(this.stock.level(ctx.principal!.tenant, sku));
  }
}

export const checkOperation = streamOperation<StockQuery, StockLevel>({
  name: "checkStock",
  parse: checkStock.input.parse,
  access: { open: Subscriber, message: StockAccess },
  handler: CheckStock,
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
    routes: [
      unary(reserve, reserveOperation),
      serverStream(watchStock, watchOperation),
      clientStream(countStock, countOperation),
      bidi(checkStock, checkOperation),
    ],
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

const metadataKeys = ["credential", "commandId", "correlationId"] as const;
const callKeys = new Set(["signal", "timeoutMs", ...metadataKeys]);

// Keep a caller's request, identity and cancellation signal together even if
// the same objects are reused while the shared channel is still opening.
function inventoryCall<I>(capture: () => I, options: CallOptions) {
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw new GrpcError(Code.InvalidArgument, false);
  try {
    if (Object.keys(options).some((key) => !callKeys.has(key)))
      throw new TypeError("Unknown call option");
    // A class getter or non-enumerable field still counts as a call option.
    const { signal, timeoutMs } = options;
    const call: CallOptions = {};
    if (signal !== undefined) call.signal = signal;
    if (timeoutMs !== undefined) call.timeoutMs = timeoutMs;
    for (const key of metadataKeys) {
      const value = options[key];
      if (value === undefined) continue;
      if (
        typeof value !== "string" ||
        !value ||
        value.trim() !== value ||
        /[^\x20-\x7e]|,/.test(value)
      )
        throw new TypeError("Invalid call metadata");
      call[key] = value;
    }
    return { request: capture(), call };
  } catch {
    throw new GrpcError(Code.InvalidArgument, false);
  }
}

// Bind the supported methods from the generated Inventory descriptor.
// Each Service owns a channel for a single endpoint and trust configuration.
export class ReservationClient extends Service {
  private connection?: Promise<GrpcClient>;
  private closing?: Promise<void>;
  private opened = false;
  private readonly waiting = new Set<PromiseWithResolvers<void>>();
  constructor(private readonly open: () => Promise<GrpcClient>) {
    super();
  }

  // One observer on the opening promise. A cancelled call must not retain
  // its input or credential while other callers are still waiting.
  private async acquire(deadline: number, signal?: AbortSignal) {
    if (!this.connection) {
      this.connection = this.open();
      const settle = () => {
        this.opened = true;
        for (const waiter of this.waiting) waiter.resolve();
      };
      void this.connection.then(settle, settle);
    }
    if (!this.opened) {
      const waiter = Promise.withResolvers<void>();
      this.waiting.add(waiter);
      const abort = () => waiter.reject(new GrpcError(Code.Canceled, false));
      const timer = setTimeout(
        () => waiter.reject(new GrpcError(Code.DeadlineExceeded, false)),
        Math.max(0, deadline - Date.now()),
      );
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      try {
        await waiter.promise;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        this.waiting.delete(waiter);
      }
    }
    return this.connection;
  }

  private async prepare<I>(
    capture: () => I,
    options: CallOptions,
    defaultTimeoutMs = 5_000,
    cancel?: AbortSignal,
  ) {
    const started = Date.now();
    if (this.closing) throw new GrpcError(Code.Unavailable, false);
    const { request, call } = inventoryCall(capture, options);
    const { signal: parent, timeoutMs = defaultTimeoutMs } = call;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      (parent !== undefined && !(parent instanceof AbortSignal))
    )
      throw new GrpcError(Code.InvalidArgument, false);
    if (cancel)
      call.signal = parent ? AbortSignal.any([parent, cancel]) : cancel;
    if (call.signal?.aborted) throw new GrpcError(Code.Canceled, false);
    const deadline = started + Math.min(timeoutMs, 0x7fff_ffff);
    if (deadline <= Date.now())
      throw new GrpcError(Code.DeadlineExceeded, false);
    const client = await this.acquire(deadline, call.signal);
    if (this.closing) throw new GrpcError(Code.Unavailable, false);
    if (call.signal?.aborted) throw new GrpcError(Code.Canceled, false);
    call.timeoutMs = deadline - Date.now();
    if (call.timeoutMs <= 0) throw new GrpcError(Code.DeadlineExceeded, false);
    return { client, request, call };
  }

  private watch(input: StockQuery, options: CallOptions = {}) {
    // A generator queues return() behind next(). Abort the opening or the
    // pending read directly, even when there has been no first message.
    const cancel = new AbortController();
    const ready = this.prepare(
      () => watchStock.input.parse(input),
      options,
      60_000,
      cancel.signal,
    ).then(({ client, request, call }) =>
      client.serverStream(watchStock, request, call)[Symbol.asyncIterator](),
    );
    return this.replies(ready, cancel);
  }

  private replies(
    ready: Promise<AsyncIterator<StockLevel>>,
    cancel: AbortController,
  ) {
    void ready.catch(() => {});
    let closed = false;
    let reading = false;
    const iterator: AsyncIterableIterator<StockLevel> = {
      [Symbol.asyncIterator]() {
        return this;
      },
      async next() {
        if (closed) return { done: true, value: undefined };
        if (reading) throw new GrpcError(Code.ResourceExhausted, false);
        reading = true;
        try {
          return await (await ready).next();
        } catch (error) {
          if (closed) return { done: true, value: undefined };
          closed = true;
          throw error;
        } finally {
          reading = false;
        }
      },
      async return() {
        closed = true;
        cancel.abort();
        const active = await ready.catch(() => undefined);
        await active?.return?.();
        return { done: true, value: undefined };
      },
    };
    return iterator;
  }

  private check(options: CallOptions = {}): BidiCall<StockQuery, StockLevel> {
    const cancel = new AbortController();
    const ready = this.prepare(
      () => undefined,
      options,
      60_000,
      cancel.signal,
    ).then(({ client, call }) => client.bidi(checkStock, call));
    const responses = this.replies(
      ready.then((active) => active.responses[Symbol.asyncIterator]()),
      cancel,
    );
    let ending: Promise<void> | undefined;
    let waiting = 0;
    return {
      async send(input) {
        if (ending) throw new GrpcError(Code.FailedPrecondition, false);
        // SKU is bounded to 32 bytes. Bound callers waiting on the shared dial
        // too, before the channel can enforce its own per-stream limits.
        if (waiting >= 32) throw new GrpcError(Code.ResourceExhausted, false);
        let query;
        try {
          query = checkStock.input.parse(input);
        } catch {
          throw new GrpcError(Code.InvalidArgument, false);
        }
        waiting++;
        try {
          const active = await ready;
          return active.send(query);
        } finally {
          waiting--;
        }
      },
      end: () => (ending ??= ready.then((active) => active.end())),
      responses,
      cancel: () => cancel.abort(),
    };
  }

  readonly inventory = makeAnyClient(Inventory, (method) => {
    if (method === checkStock.descriptor) return this.check.bind(this);
    if (method === countStock.descriptor)
      return async (
        input: AsyncIterable<CountLine>,
        options: CallOptions = {},
      ) => {
        const { client, request, call } = await this.prepare(
          () => input,
          options,
          60_000,
        );
        return client.clientStream(countStock, request, call);
      };
    if (method === watchStock.descriptor) return this.watch.bind(this);
    if (method !== reserve.descriptor) return null;
    return async (input: Reservation, options: CallOptions = {}) => {
      const { client, request, call } = await this.prepare(
        () => reserve.input.parse(input),
        options,
      );
      return client.unary(reserve, request, call);
    };
  }) as {
    countStock(
      input: AsyncIterable<CountLine>,
      options?: CallOptions,
    ): Promise<CountSummary>;
    checkStock(options?: CallOptions): BidiCall<StockQuery, StockLevel>;
    reserve(input: Reservation, options?: CallOptions): Promise<Receipt>;
    watchStock(
      input: StockQuery,
      options?: CallOptions,
    ): AsyncIterable<StockLevel>;
  };

  override stop() {
    for (const waiter of this.waiting)
      waiter.reject(new GrpcError(Code.Unavailable, false));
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
