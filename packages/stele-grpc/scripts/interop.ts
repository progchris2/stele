// One short-lived Bun peer for the isolated lab supervisor. Only the public
// package entry points and the Inventory example participate in the RPC.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Code } from "@connectrpc/connect";
import { Http2SessionManager } from "@connectrpc/connect-node";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  OperationError,
  OperationHandler,
  OperationPolicy,
  StreamHandler,
  operation,
  streamOperation,
  type OperationContext,
  type OperationStream,
} from "stele-core";
import { bidi, clientStream, grpc, serverStream, unary } from "stele-grpc";
import { connectGrpc, GrpcError, type GrpcClient } from "stele-grpc/client";
import {
  reserve,
  type Receipt,
  type Reservation,
} from "stele-grpc/examples/inventory";
import { ReservationClient } from "stele-grpc/examples/reservation";
import {
  countStock,
  type CountLine,
  type CountSummary,
} from "stele-grpc/examples/count-stock";
import { checkStock } from "stele-grpc/examples/check-stock";
import {
  watchStock,
  type StockLevel,
  type StockQuery,
} from "stele-grpc/examples/watch-stock";
import { largeSku, largeStock } from "./large-stock";
import {
  duplexMessages,
  statuses,
  type Observation,
  type Server,
} from "../../../experiments/grpc-interop/scripts/matrix";

const [, , role, scenario, directory, port] = process.argv;
assert.ok(directory && scenario);
const tls = ["tls", "wrong-name", "unknown-ca"].includes(scenario);
const pem = (name: string) => readFileSync(join(directory!, name));
const credential = "Bearer test-a";
const exchange = scenario === "count" || scenario === "duplex";
const streaming = [
  "watch",
  "partial",
  "cancel-server",
  "slow",
  "deadline",
].includes(scenario);
const witness = scenario === "watch" || scenario === "deadline";
const methodForWatch = scenario === "slow" ? largeStock : watchStock;
const revision = 9_007_199_254_740_993n;
function level(i: number): StockLevel {
  const slow = scenario === "slow";
  return {
    sku: slow ? largeSku : "A",
    available: slow || i === 0 ? 1 : 0,
    revision: revision + BigInt(i),
  };
}

function answer(i: number): StockLevel {
  return { sku: "A-" + i, available: 1, revision: revision + BigInt(i) };
}

async function count(channel: GrpcClient, result: Observation) {
  for (const quantities of [[], [2, 3, 0xffff_ffff]]) {
    async function* lines() {
      for (const quantity of quantities) yield { sku: "A", quantity };
    }
    const response = await channel.clientStream(countStock, lines(), {
      credential,
      timeoutMs: 5000,
    });
    assert.deepEqual(response, {
      total: quantities.length ? 4_294_967_300n : 0n,
    });
    result.messages++;
  }
}

async function duplex(channel: GrpcClient, result: Observation) {
  const call = channel.bidi(checkStock, { credential, timeoutMs: 5000 });
  const replies = call.responses[Symbol.asyncIterator]();
  async function receive(i: number) {
    const next = await replies.next();
    assert.equal(next.done, false);
    assert.deepEqual(next.value, answer(i));
    result.messages++;
  }
  async function writeRest() {
    for (let i = 1; i < duplexMessages; i++) await call.send({ sku: "A-" + i });
    await call.end();
  }
  async function readRest() {
    for (let i = 1; i < duplexMessages; i++) await receive(i);
    assert.equal((await replies.next()).done, true);
  }
  try {
    await call.send({ sku: "A-0" });
    await receive(0);
    await Promise.all([writeRest(), readRest()]);
  } finally {
    call.cancel();
  }
}

async function observe(channel: GrpcClient, result: Observation) {
  const query = { sku: "A" };
  if (scenario === "watch") {
    const denied = channel
      .serverStream(watchStock, query, { credential: "Bearer test-c" })
      [Symbol.asyncIterator]();
    try {
      await assert.rejects(
        denied.next(),
        (err) =>
          err instanceof GrpcError && err.status === Code.PermissionDenied,
      );
      result.tenantDenied = true;
    } finally {
      await denied.return?.();
    }
  }
  const stop = new AbortController();
  const events = channel.serverStream(methodForWatch, query, {
    credential,
    signal: stop.signal,
    timeoutMs: scenario === "deadline" ? 750 : 5000,
  });
  for await (const event of events) {
    const index = result.messages++;
    assert.deepEqual(event, level(index));
    if (scenario === "watch") {
      if (index === 0) {
        const unit = { sku: "A", quantity: 1 };
        const [a, b] = await Promise.all([
          channel.unary(reserve, unit, { credential }),
          channel.unary(reserve, unit, { credential: "Bearer test-b" }),
        ]);
        result.valid &&= a.confirmed !== b.confirmed;
      } else stop.abort();
    } else if (scenario === "slow") {
      if (index === 0) {
        const other = await channel.unary(
          reserve,
          { sku: "A", quantity: 2 },
          { credential },
        );
        result.valid &&= !other.confirmed;
      }
      await Bun.sleep(0);
    }
  }
}

async function client() {
  const result: Observation = {
    status: "OK",
    messages: 0,
    initial: false,
    trailers: false,
    valid: true,
  };
  // Observe the Python application's markers on the real HTTP/2 stream.
  // This process owns a single client and exits after this scenario.
  const request = Http2SessionManager.prototype.request;
  Http2SessionManager.prototype.request = async function (...args) {
    const stream = await request.apply(this, args);
    if (streaming && args[1] !== watchStock.path) return stream;
    stream.once("response", (headers) => {
      result.initial =
        headers[":status"] === 200 && headers["x-start"] === "accepted";
    });
    stream.once("trailers", (headers) => {
      const expected =
        scenario === "partial" ? "7" : scenario === "cancel-server" ? "1" : "0";
      result.trailers =
        headers["x-end"] === "complete" && headers["grpc-status"] === expected;
    });
    return stream;
  };
  const channel = await connectGrpc({
    port: Number(port),
    ...(tls && {
      tls: {
        serverName: "localhost",
        ca: pem(scenario === "unknown-ca" ? "unknown.pem" : "ca.pem"),
      },
    }),
    ...(scenario === "oversize" && { maxMessageBytes: 131072 }),
  });
  const service = new ReservationClient(async () => channel);
  const unit = { sku: "A", quantity: 1 };
  try {
    if (scenario === "count") {
      await count(channel, result);
    } else if (scenario === "duplex") {
      await duplex(channel, result);
    } else if (streaming) {
      await observe(channel, result);
    } else if (scenario === "oversize") {
      const calibration = await service.inventory.reserve(
        { ...unit, quantity: 2 },
        { credential },
      );
      result.valid &&= !calibration.confirmed;
      // Preserve the valid domain request and add a well-formed 64 KiB
      // unknown bytes field. Only the sender's configured cap is raised.
      const padded = {
        ...reserve,
        input: {
          ...reserve.input,
          encode(input: Reservation) {
            return Buffer.concat([
              reserve.input.encode(input),
              Buffer.from([0x1a, 0x80, 0x80, 0x04]),
              Buffer.alloc(65536),
            ]);
          },
        },
      };
      await channel.unary(padded, unit, { credential });
      result.valid = false;
    } else {
      const receipt = await service.inventory.reserve(unit, {
        credential,
        timeoutMs: scenario === "expired" ? 0 : 5000,
      });
      result.messages++;
      result.valid = receipt.confirmed && receipt.reservationId === "r1";
    }
  } catch (error) {
    if (!(error instanceof GrpcError)) throw error;
    result.status = statuses[error.status]!;
    result.indeterminate = error.indeterminate;
    if (error.tlsFailure) result.tlsFailure = error.tlsFailure;
  } finally {
    try {
      if (witness) {
        const answer = await channel.unary(
          reserve,
          { sku: "ACK", quantity: 2 },
          { credential, timeoutMs: 2000 },
        );
        result.acknowledged =
          !answer.confirmed && answer.reservationId === "released";
      }
    } finally {
      Http2SessionManager.prototype.request = request;
      if (streaming || exchange) await channel.close();
      else await service.stop();
    }
  }
  console.log(JSON.stringify(result));
}

async function serve() {
  const stats: Server & { decoded: number } = {
    calls: 0,
    mutations: 0,
    cancelled: 0,
    decoded: 0,
    authHeaders: 0,
    valid: true,
  };
  const released = Promise.withResolvers<void>();
  const sold = Promise.withResolvers<void>();
  function whenStopped(ctx: OperationContext) {
    const signal = AbortSignal.any([ctx.signal, ctx.draining]);
    return new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }
  class Allow extends OperationPolicy<Reservation> {
    async allows(input: Reservation, ctx: OperationContext) {
      return (
        (input.sku === "A" || (witness && input.sku === "ACK")) &&
        ctx.principal?.tenant === "north"
      );
    }
  }
  class Open extends OperationPolicy<void> {
    async allows(_: void, ctx: OperationContext) {
      return ctx.principal?.tenant === "north";
    }
  }
  class AllowStock extends OperationPolicy<StockQuery> {
    async allows(input: StockQuery) {
      return input.sku === "A";
    }
  }
  class AllowQuery extends OperationPolicy<StockQuery> {
    async allows(input: StockQuery) {
      return /^A-[0-9]+$/.test(input.sku);
    }
  }
  class Count extends StreamHandler<CountLine, CountSummary> {
    async handle(call: OperationStream<CountLine, CountSummary>) {
      stats.calls++;
      let total = 0n;
      for await (const line of call.input) {
        total += BigInt(line.quantity);
        if (total > 0xffff_ffff_ffff_ffffn) throw new OperationError("invalid");
      }
      await call.send({ total });
    }
  }
  class Check extends StreamHandler<StockQuery, StockLevel> {
    async handle(call: OperationStream<StockQuery, StockLevel>) {
      stats.calls++;
      let received = 0;
      for await (const { sku } of call.input) {
        assert.equal(sku, "A-" + received);
        received++;
        if (received < duplexMessages) await call.send(answer(received - 1));
      }
      assert.equal(received, duplexMessages);
      // Only a peer that has half-closed its input can read the last reply.
      await call.send(answer(received - 1));
    }
  }
  class Watch extends StreamHandler<StockQuery, StockLevel> {
    async handle(
      call: OperationStream<StockQuery, StockLevel>,
      ctx: OperationContext,
    ) {
      for await (const query of call.input) {
        assert.equal(query.sku, "A");
        stats.calls++;
        if (scenario === "slow") {
          for (let i = 0; i < 128; i++) await call.send(level(i));
          return;
        }
        await call.send(level(0));
        if (scenario === "partial") throw new OperationError("denied");
        if (scenario === "cancel-server") throw new OperationError("cancelled");
        const end = whenStopped(ctx);
        if (scenario === "watch") {
          await Promise.race([sold.promise, end]);
          ctx.signal.throwIfAborted();
          await call.send(level(1));
        }
        await end;
        if (ctx.signal.aborted) {
          stats.cancelled++;
          released.resolve();
        }
      }
    }
  }
  class Reserve extends OperationHandler<Reservation, Receipt> {
    async handle(input: Reservation, ctx: OperationContext): Promise<Receipt> {
      stats.calls++;
      if (input.sku === "ACK") {
        await Promise.race([released.promise, whenStopped(ctx)]);
        ctx.signal.throwIfAborted();
        return { confirmed: false, reservationId: "released" };
      }
      if (input.quantity > 1 || stats.mutations) return { confirmed: false };
      stats.mutations++;
      sold.resolve();
      if (scenario === "loss") {
        console.log("cut");
        await whenStopped(ctx);
        stats.cancelled++;
        released.resolve();
      }
      return { confirmed: true, reservationId: "r1" };
    }
  }
  const method = {
    ...reserve,
    input: {
      ...reserve.input,
      validateBinary(bytes: Uint8Array) {
        stats.decoded++;
        reserve.input.validateBinary!(bytes);
      },
    },
  };
  const binding = operation({
    name: "reserve",
    handler: Reserve,
    access: Allow,
    parse: reserve.input.parse,
  });
  const watch = streamOperation({
    name: "watch",
    handler: Watch,
    parse: watchStock.input.parse,
    access: { open: Open, message: AllowStock },
  });
  const tally = streamOperation<CountLine, CountSummary>({
    name: "count",
    handler: Count,
    parse: countStock.input.parse,
    access: { open: Open, message: AllowStock },
  });
  const check = streamOperation<StockQuery, StockLevel>({
    name: "check",
    handler: Check,
    parse: checkStock.input.parse,
    access: { open: Open, message: AllowQuery },
  });
  let bound = 0;
  class App extends Application {}
  const app = new App({
    httpListen: false,
    config: new ConfigService({ METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    transports: [
      grpc({
        name: "lab",
        port: 0,
        onBound: (value) => {
          bound = value;
        },
        routes: [
          unary(method, binding),
          serverStream(methodForWatch, watch),
          clientStream(countStock, tally),
          bidi(checkStock, check),
        ],
        ...(tls && {
          tls: {
            key: pem("key.pem"),
            cert: pem(scenario === "wrong-name" ? "wrong.pem" : "server.pem"),
          },
        }),
        async authenticate(token) {
          stats.authHeaders++;
          if (
            scenario === "watch" &&
            (token === "Bearer test-b" || token === "Bearer test-c")
          )
            return {
              principal:
                token === "Bearer test-c"
                  ? { subject: "carol", tenant: "south" }
                  : { subject: "bob", tenant: "north" },
              expiresAtMs: Date.now() + 60000,
            };
          if (token !== credential) {
            stats.valid = false;
            throw new Error("Invalid lab credential");
          }
          return {
            principal: { subject: "alice", tenant: "north" },
            expiresAtMs: Date.now() + 60000,
          };
        },
      }),
    ],
  });
  const stopped = Promise.withResolvers<void>();
  process.once("SIGTERM", () => stopped.resolve());
  let snapshot;
  try {
    await app.listen();
    if (scenario === "watch") {
      await app.stop();
      assert.equal(app.hasPendingWork(), false);
      await app.listen();
      stats.restarted = true;
    }
    console.log(bound);
    await stopped.promise;
    if (scenario === "loss" && stats.calls) {
      const timeout = setTimeout(() => {
        stats.valid = false;
        released.resolve();
      }, 2000);
      await released.promise;
      clearTimeout(timeout);
    }
    snapshot = JSON.stringify(stats);
  } finally {
    await app.stop();
  }
  console.log(snapshot);
}

if (role === "client") await client();
else if (role === "server") await serve();
else throw new Error("Unknown interop role");
