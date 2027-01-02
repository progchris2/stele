import { expect, it, onTestFinished } from "vitest";
import { Application, InMemoryLoggerAdapter } from "stele-core";
import { unaryHarness } from "stele-transport/testing";
import { connectGrpc } from "stele-grpc/client";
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
