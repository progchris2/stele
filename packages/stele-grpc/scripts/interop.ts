// One short-lived Bun peer for the isolated lab supervisor. Only the public
// package entry points and the Inventory example participate in the RPC.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Http2SessionManager } from "@connectrpc/connect-node";
import {
  Application,
  ConfigService,
  InMemoryLoggerAdapter,
  OperationHandler,
  OperationPolicy,
  operation,
  type OperationContext,
} from "stele-core";
import { grpc, unary } from "stele-grpc";
import { connectGrpc, GrpcError } from "stele-grpc/client";
import { reserve, type Receipt, type Reservation } from "../examples/inventory";
import { ReservationClient } from "../examples/reservation";
import {
  statuses,
  type Observation,
  type Server,
} from "../../../experiments/grpc-interop/scripts/matrix";

const [, , role, scenario, directory, port] = process.argv;
assert.ok(directory && scenario);
const tls = ["tls", "wrong-name", "unknown-ca"].includes(scenario);
const pem = (name: string) => readFileSync(join(directory!, name));
const credential = "Bearer test-a";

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
    stream.once("response", (headers) => {
      result.initial =
        headers[":status"] === 200 && headers["x-start"] === "accepted";
    });
    stream.once("trailers", (headers) => {
      result.trailers =
        headers["x-end"] === "complete" && headers["grpc-status"] === "0";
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
    if (scenario === "oversize") {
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
    await service.stop();
    Http2SessionManager.prototype.request = request;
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
  class Allow extends OperationPolicy<Reservation> {
    async allows(input: Reservation, ctx: OperationContext) {
      return input.sku === "A" && ctx.principal?.tenant === "north";
    }
  }
  class Reserve extends OperationHandler<Reservation, Receipt> {
    async handle(input: Reservation, ctx: OperationContext): Promise<Receipt> {
      stats.calls++;
      if (input.quantity > 1 || stats.mutations) return { confirmed: false };
      stats.mutations++;
      if (scenario === "loss") {
        console.log("cut");
        if (!ctx.signal.aborted)
          await new Promise<void>((resolve) =>
            ctx.signal.addEventListener("abort", () => resolve(), {
              once: true,
            }),
          );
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
        routes: [unary(method, binding)],
        ...(tls && {
          tls: {
            key: pem("key.pem"),
            cert: pem(scenario === "wrong-name" ? "wrong.pem" : "server.pem"),
          },
        }),
        async authenticate(token) {
          stats.authHeaders++;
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
