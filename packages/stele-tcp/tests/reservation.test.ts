import { once } from "node:events";
import { createConnection, type Socket } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import { Application, ConfigService, InMemoryLoggerAdapter } from "stele-core";
import { unaryHarness } from "stele-transport/testing";
import { connectTcp } from "stele-tcp/client";
import {
  ReservationClient,
  reservationDemo,
  reservationTransport,
  reserve,
  reserveOperation,
} from "../examples/reservation";

async function demo() {
  let port = 0;
  const app = reservationDemo((bound) => (port = bound));
  onTestFinished(() => app.stop());
  await app.listen(0);
  expect(port).toBeGreaterThan(0);
  expect(app.port).toBeGreaterThan(0);
  expect(port).not.toBe(app.port);
  async function connect(credential: string) {
    const client = await connectTcp({ port, credential });
    onTestFinished(() => client.close());
    return client;
  }
  function http(input: unknown, credential = "alice") {
    return app.fetch(
      new Request("http://127.0.0.1/reservations", {
        method: "POST",
        headers: {
          authorization: "Bearer " + credential,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      }),
    );
  }
  return { app, port, connect, http };
}

it("shares the last unit across HTTP and TCP", async () => {
  const { connect, http } = await demo();
  const north = await connect("bob");
  const receipts = await Promise.all([
    http({ sku: "A" }).then(async (response) => {
      expect(response.status).toBe(200);
      return reserve.parseOutput(await response.json());
    }),
    north.call(reserve, { sku: "A" }),
  ]);
  expect(receipts.filter((r) => r.confirmed)).toHaveLength(1);
  const south = await connect("carol");
  expect(await south.call(reserve, { sku: "A" })).toEqual({ confirmed: true });
  const again = await http({ sku: "A" }, "carol");
  expect(await again.json()).toEqual({ confirmed: false });
});

it("applies the same denial over HTTP, TCP and the unary harness", async () => {
  const { connect, http } = await demo();
  const tcp = await connect("alice");
  const unary = unaryHarness({
    name: "local",
    principal: { subject: "alice", tenant: "north" },
    operation: reserveOperation,
    parseResponse: reserve.parseOutput,
  });
  class Local extends Application {}
  const local = new Local({
    logger: new InMemoryLoggerAdapter("error"),
    transports: [unary.definition],
  });
  onTestFinished(() => local.stop());
  await local.start();
  const input = { sku: "B" };
  const error = await http(input);
  expect(error.status).toBe(403);
  expect(await error.json()).toMatchObject({ code: "denied" });
  await expect(tcp.call(reserve, input)).rejects.toMatchObject({
    code: "denied",
    indeterminate: false,
  });
  await expect(unary.client.call(input)).rejects.toMatchObject({
    code: "denied",
  });
  expect(await unary.client.call({ sku: "A" })).toEqual({ confirmed: true });
  expect((await http({ sku: "A", tenant: "south" })).status).toBe(400);
  expect((await http({ sku: "A" }, "unknown")).status).toBe(401);
  await expect(connect("unknown")).rejects.toMatchObject({
    code: "disconnected",
  });
});

it("opens the shared service lazily and closes it once across concurrent stops", async () => {
  const { port } = await demo();
  const close = vi.fn();
  const open = vi.fn(async () => {
    const client = await connectTcp({ port, credential: "alice" });
    return {
      call: client.call.bind(client),
      async close() {
        close();
        await client.close();
      },
    };
  });
  const service = new ReservationClient(open);
  onTestFinished(() => service.stop());
  await service.start();
  expect(open).not.toHaveBeenCalled();
  const receipts = await Promise.all([
    service.reserve("A"),
    service.reserve("A"),
  ]);
  expect(receipts.filter((r) => r.confirmed)).toHaveLength(1);
  expect(open).toHaveBeenCalledTimes(1);
  await Promise.all([service.stop(), service.stop()]);
  expect(close).toHaveBeenCalledTimes(1);
  await expect(service.reserve("A")).rejects.toThrow();
  expect(open).toHaveBeenCalledTimes(1);
});

// This peer knows the wire format only. Never assume a read is a full frame.
async function* frames(socket: Socket) {
  let pending = Buffer.alloc(0);
  for await (const chunk of socket) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const length = pending.readUInt32BE();
      expect(length).toBeLessThanOrEqual(65_536);
      if (pending.length < 4 + length) break;
      yield JSON.parse(pending.subarray(4, 4 + length).toString("utf8"));
      pending = pending.subarray(4 + length);
    }
  }
}

it("serves an independent node:net peer on an ephemeral TCP-only listener", async () => {
  let port = 0;
  class Shop extends Application {}
  const app = new Shop({
    config: new ConfigService({ METRICS_PORT: "0" }),
    logger: new InMemoryLoggerAdapter("error"),
    httpListen: false,
    transports: [reservationTransport((bound) => (port = bound))],
  });
  onTestFinished(() => app.stop());
  await app.inspect();
  expect(port).toBe(0);
  await app.listen();
  expect(app.port).toBeUndefined();
  expect(port).toBeGreaterThan(0);
  const socket = createConnection({ host: "127.0.0.1", port });
  onTestFinished(() => {
    socket.destroy();
  });
  await once(socket, "connect");
  const reader = frames(socket);
  async function exchange(message: object) {
    const body = Buffer.from(JSON.stringify({ v: 1, ...message }));
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(body.byteLength);
    socket.write(Buffer.concat([prefix, body]));
    return (await reader.next()).value;
  }
  expect(await exchange({ type: "hello", credential: "alice" })).toEqual({
    v: 1,
    type: "ready",
  });
  const call = { type: "call", operation: "reserve", id: "été" };
  expect(
    await exchange({ ...call, input: { sku: "A", tenant: "south" } }),
  ).toMatchObject({
    ok: false,
    code: "invalid",
  });
  expect(
    await exchange({ ...call, id: "réserver", input: { sku: "A" } }),
  ).toEqual({
    v: 1,
    type: "result",
    id: "réserver",
    ok: true,
    value: { confirmed: true },
  });
});
