import { expect, it, onTestFinished } from "vitest";
import { Application, InMemoryLoggerAdapter } from "stele-core";
import { unaryHarness } from "stele-transport/testing";
import { fixture, grant, success } from "./fixture";
import { connectGrpc, GrpcError } from "stele-grpc/client";
import { reserve } from "../examples/inventory";
import {
  ReservationClient,
  reservationDemo,
  reserveOperation,
} from "../examples/reservation";

const unit = { sku: "A", quantity: 1 };

async function demo() {
  let port = 0;
  let opens = 0;
  const app = reservationDemo((bound) => (port = bound));
  onTestFinished(() => app.stop());
  await app.listen(0);
  expect(port).toBeGreaterThan(0);
  expect(app.port).toBeGreaterThan(0);
  expect(port).not.toBe(app.port);
  const service = new ReservationClient(() => {
    opens++;
    return connectGrpc({ port });
  });
  onTestFinished(() => service.stop());
  await service.start();
  function http(input: unknown, account = "alice") {
    return app.fetch(
      new Request("http://127.0.0.1/reservations", {
        method: "POST",
        headers: {
          authorization: "Bearer " + account,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      }),
    );
  }
  return { app, service, http, opens: () => opens };
}

it("shares the last unit across HTTP and gRPC", async () => {
  const { http, service, opens } = await demo();
  expect(opens()).toBe(0);
  const inventory = service.inventory;
  const [httpReceipt, north, south] = await Promise.all([
    http(unit).then(async (response) => {
      expect(response.status).toBe(200);
      return reserve.output.parse(await response.json());
    }),
    inventory.reserve(unit, { credential: "Bearer bob" }),
    inventory.reserve(unit, { credential: "Bearer carol" }),
  ]);
  expect([httpReceipt, north].filter((r) => r.confirmed)).toHaveLength(1);
  expect(south).toMatchObject({
    confirmed: true,
    reservationId: expect.any(String),
  });
  expect(await (await http(unit, "carol")).json()).toEqual({
    confirmed: false,
  });
  expect(opens()).toBe(1);
  expect(service.stop()).toBe(service.stop());
  await service.stop();
  await expect(
    inventory.reserve(unit, { credential: "Bearer bob" }),
  ).rejects.toThrow();
  expect(opens()).toBe(1);
});

it("applies the same denial over HTTP, gRPC and the unary harness", async () => {
  const { http, service } = await demo();
  const unary = unaryHarness({
    name: "local",
    principal: { subject: "alice", tenant: "north" },
    operation: reserveOperation,
    parseResponse: reserve.output.parse,
  });
  class Local extends Application {}
  const local = new Local({
    logger: new InMemoryLoggerAdapter("error"),
    transports: [unary.definition],
  });
  onTestFinished(() => local.stop());
  await local.start();
  const input = { ...unit, sku: "B" };
  const error = await http(input);
  expect(error.status).toBe(403);
  expect(await error.json()).toMatchObject({ code: "denied" });
  await expect(
    service.inventory.reserve(input, { credential: "Bearer alice" }),
  ).rejects.toMatchObject({
    status: 7,
    indeterminate: false,
  });
  await expect(unary.client.call(input)).rejects.toMatchObject({
    code: "denied",
  });
  expect(await unary.client.call(unit)).toMatchObject({ confirmed: true });
  expect((await http({ ...unit, tenant: "south" })).status).toBe(400);
  expect((await http(unit, "unknown")).status).toBe(401);
  for (const options of [{}, { credential: "Bearer unknown" }])
    await expect(
      service.inventory.reserve(unit, options),
    ).rejects.toMatchObject({ status: 16, indeterminate: true });
  expect(await (await http({ ...unit, quantity: 2 })).json()).toEqual({
    confirmed: false,
  });
  expect(
    await service.inventory.reserve(unit, { credential: "Bearer alice" }),
  ).toMatchObject({ confirmed: true });
});

async function delayedOpen(options?: Parameters<typeof fixture>[0]) {
  const opening = Promise.withResolvers<void>();
  const server = fixture(options);
  await server.app.listen();
  let opens = 0;
  const service = new ReservationClient(async () => {
    opens++;
    await opening.promise;
    return connectGrpc({ port: server.ports[0]! });
  });
  onTestFinished(() => {
    opening.resolve();
    return service.stop();
  });
  return { service, server, release: opening.resolve, opens: () => opens };
}

it("keeps each reservation and identity through a shared opening", async () => {
  const { service, server, opens, release } = await delayedOpen({
    authenticate: async (token) => grant(token),
  });
  const input = { ...unit };
  const options = { credential: "A", commandId: "cmd1", correlationId: "c1" };
  const first = service.inventory.reserve(input, options);
  input.quantity = 2;
  options.credential = "B";
  options.commandId = "cmd2";
  options.correlationId = "c2";
  const second = service.inventory.reserve(input, options);
  release();
  await Promise.all([first, second]);
  expect(opens()).toBe(1);
  server.metric("active_sessions", 1);
  expect(
    server.calls.map((ctx, i) => [
      server.inputs[i]!.quantity,
      ctx.principal?.subject,
      ctx.commandId,
      ctx.correlationId,
    ]),
  ).toEqual(
    expect.arrayContaining([
      [1, "A", "cmd1", "c1"],
      [2, "B", "cmd2", "c2"],
    ]),
  );
  expect(server.calls).toHaveLength(2);
});

it("retains the original signal across a shared opening", async () => {
  const { service, release } = await delayedOpen();
  const options = { signal: new AbortController().signal };
  const pending = service.inventory.reserve(unit, options);
  options.signal = AbortSignal.abort();
  release();
  await expect(pending).resolves.toEqual(success);
});

it.each([
  [{ ...unit, quantity: 0 }, {}],
  [unit, null],
  [unit, false],
  [unit, 42],
  [unit, { principal: "forged" }],
  [unit, { credential: "a,b" }],
  [unit, { commandId: [1] }],
  [unit, { correlationId: "x\ny" }],
] as const)(
  "rejects invalid reservation arguments before opening (%#)",
  async (input, options) => {
    const { service, opens } = await demo();
    const pending = service.inventory.reserve(input, options as never);
    await expect(pending).rejects.toBeInstanceOf(GrpcError);
    await expect(pending).rejects.toMatchObject({
      status: 3,
      indeterminate: false,
    });
    expect(opens()).toBe(0);
  },
);

it("honors inherited and non-enumerable call limits before opening", async () => {
  class Cancelled {
    get signal() {
      return AbortSignal.abort();
    }
  }
  const { service, opens } = await demo();
  const expired = Object.defineProperty({}, "timeoutMs", { value: 0 });
  await expect(
    service.inventory.reserve(unit, new Cancelled()),
  ).rejects.toMatchObject({
    status: 1,
    indeterminate: false,
  });
  await expect(service.inventory.reserve(unit, expired)).rejects.toMatchObject({
    status: 4,
    indeterminate: false,
  });
  expect(opens()).toBe(0);
});

it("captures metadata getters once before waiting for a channel", async () => {
  const { service, server, release } = await delayedOpen({
    authenticate: async (token) => grant(token),
  });
  let account = "A";
  let reads = 0;
  class Options {
    get credential() {
      reads++;
      return account;
    }
    get commandId() {
      return "cmd-" + account;
    }
    get correlationId() {
      return "trace-" + account;
    }
  }
  const pending = service.inventory.reserve(unit, new Options());
  account = "B";
  release();
  await expect(pending).resolves.toEqual(success);
  expect(reads).toBe(1);
  expect(server.calls[0]).toMatchObject({
    principal: { subject: "A" },
    commandId: "cmd-A",
    correlationId: "trace-A",
  });
});

it("rejects pre-aborted and expired reservations before opening", async () => {
  const { service, opens } = await delayedOpen();
  const first = service.inventory.reserve(unit, {
    signal: AbortSignal.abort(),
  });
  const second = service.inventory.reserve(unit, { timeoutMs: 0 });
  void first.catch(() => {});
  void second.catch(() => {});
  expect(opens()).toBe(0);
  await expect(first).rejects.toMatchObject({
    status: 1,
    indeterminate: false,
  });
  await expect(second).rejects.toMatchObject({
    status: 4,
    indeterminate: false,
  });
});

it.each(["timeout", "abort", "stop"] as const)(
  "settles %s before the shared opening completes and never emits that command",
  async (reason) => {
    const { service, server, opens, release } = await delayedOpen();
    const control = new AbortController();
    const pending = service.inventory.reserve(unit, {
      signal: control.signal,
      timeoutMs: reason === "timeout" ? 100 : 3000,
    });
    const neighbor =
      reason === "stop"
        ? undefined
        : service.inventory.reserve({ ...unit, quantity: 2 });
    const result = pending.catch((error: unknown) => error);
    if (reason === "abort") control.abort();
    const stopped = reason === "stop" ? service.stop() : undefined;
    expect(opens()).toBe(1);
    // Keep the opening blocked until the cancellation is observable.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const guard = new Promise<"pending">((resolve) => {
      timer = setTimeout(() => resolve("pending"), 500);
    });
    const outcome = await Promise.race([result, guard]);
    clearTimeout(timer);
    release();
    if (neighbor) await expect(neighbor).resolves.toEqual(success);
    await stopped;
    await result;
    expect(outcome).toBeInstanceOf(GrpcError);
    expect(outcome).toMatchObject({
      status: reason === "timeout" ? 4 : reason === "abort" ? 1 : 14,
      indeterminate: false,
    });
    expect(server.inputs).toEqual(neighbor ? [{ ...unit, quantity: 2 }] : []);
    expect(opens()).toBe(1);
  },
);

it("forwards only the remaining budget after the shared opening", async () => {
  const { service, server, release } = await delayedOpen();
  const started = Date.now();
  const pending = service.inventory.reserve(unit, { timeoutMs: 2000 });
  await Bun.sleep(200);
  release();
  await expect(pending).resolves.toEqual(success);
  expect(server.calls).toHaveLength(1);
  // Allow for transport latency between building and receiving the headers.
  expect(server.calls[0]!.deadlineMs!).toBeLessThan(started + 2100);
});
