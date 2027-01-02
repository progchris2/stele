import assert from "node:assert/strict";
import { rpcMethod } from "stele-grpc";
import { Inventory } from "./generated/inventory_pb";
import { watchStock } from "./watch-stock";

export const checkStock = rpcMethod(
  Inventory.method.checkStock,
  watchStock.input,
  watchStock.output,
);

if (import.meta.main) {
  const { reservationDemo, ReservationClient } = await import("./reservation");
  const { connectGrpc } = await import("stele-grpc/client");
  let port = 0;
  const app = reservationDemo((bound) => (port = bound));
  const service = new ReservationClient(() => connectGrpc({ port }));
  try {
    await app.listen(0);
    const options = { credential: "Bearer alice" };
    const call = service.inventory.checkStock(options);
    const replies = call.responses[Symbol.asyncIterator]();
    await call.send({ sku: "A" });
    assert.equal((await replies.next()).value.available, 1);
    await service.inventory.reserve({ sku: "A", quantity: 1 }, options);
    await call.send({ sku: "A" });
    await call.end();
    assert.equal((await replies.next()).value.available, 0);
    assert.ok((await replies.next()).done);
    process.stdout.write("Read stock before and after the reservation\n");
  } finally {
    await service.stop().finally(() => app.stop());
  }
}
