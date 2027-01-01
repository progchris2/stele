# stele-events

This private, experimental extension delivers typed events within one Stele
application. Use direct publication to wait for local work, or collect events
during a write and notify subscribers after commit. Neither mode requires a
CLI generator.

## Direct publication

This example needs only `stele-core` and `stele-events`. It opens no database
connection or network port.

```ts
import { event, LocalEvents } from "stele-events";

const reserved = event("StockReserved", (value) => {
  if (typeof value !== "string") throw new TypeError("Expected a SKU");
  return value;
});
const events = new LocalEvents();
await events.start();
try {
  const remove = events.subscribe(reserved, (sku) => console.log(sku));
  await events.publish(reserved, "A");
  remove();
  await events.publish(reserved, "B"); // No subscribers left.
} finally {
  await events.stop();
}
```

In a Stele application, declare `static readonly inject = [LocalEvents] as const`
on the subscribing service and receive the instance in its constructor.
Subscribe in `start()` and call the returned removal function in `stop()`.
Each application owns its subscriptions. Shutdown refuses new work, waits for
accepted work, then clears the registrations. A handler must never await its
own service's shutdown or the application's shutdown, since both wait for the
handler to return. Register again on restart.

Share the same contract object between publisher and subscriber. Two calls
to `event` with the same name create distinct contracts. Both the input and
the parser result must be cloneable JSON data. Use strings, booleans, finite
numbers, null, dense arrays and plain objects with enumerable string data
properties. Cycles, accessors, class instances and shared memory are rejected.
A parse or cloning failure prevents delivery. Each handler receives its own
copy of the parsed data.

`publish` waits for handlers one at a time in registration order. Adding or
removing a subscription during delivery affects the next publication. If
handlers fail, the remaining handlers still run and `publish` rejects with
an `AggregateError` whose `errors` list follows invocation order. Independent
publications can overlap. A slow handler delays the caller and later handlers
of that publication.

## After commit

Pass the owner of the **outermost** transaction to `events.transaction`.
Its `transaction` method must run the callback once and resolve only after
commit. With the contract above, a stock service can use this pattern.

```ts
const receipt = await events.transaction(db, async (tx, pending) => {
  const result = await reserveStock(tx, "A");
  if (result.confirmed) pending.add(reserved, "A");
  return result;
});
```

Use the supplied `tx` and `pending` for operations that join the write.
`pending.add` validates and copies each event immediately. The batch closes
when the callback returns and holds at most 64 events. A 65th addition throws
a `RangeError`. Inside the callback, direct publication and nested
`events.transaction` calls on the same service reject. **A direct `publish`
inside a separately opened SQL transaction runs immediately**, even if that
transaction later rolls back.

If the write or commit fails, no batch events are delivered. Once the owner
confirms commit, the service delivers events in addition order, taking a new
subscriber list for each event. It waits for the entire batch before returning
the result. Delivery failures raise `CommittedPublicationError` with
`committed === true`, the original `result` and an `errors` array of per-event
aggregate errors. Keep the receipt and report the delivery failure separately.
Retrying the write could debit stock twice.

Events stay in memory. A crash between commit and delivery can lose them.
There is no durable journal, automatic retry or cross-process delivery.

## Run from the repository root

```sh
bun run packages/stele-events/examples/reservation.ts
bun run --cwd packages/stele-events test
bun run packages/stele-events/scripts/measure.ts
```

The SQLite demo uses `app.fetch()` and an in-memory database. Alice and Bob
compete for one unit of SKU A in the north tenant. Only one receipt confirms
the sale and only one availability message is sent. Its payload contains
`sku` and `remaining`. The server uses the tenant for routing. The fixed
`x-demo-session` values `demo-alice`, `demo-bob` and `demo-carol` (south) are
public test identities. Use real authentication in deployed applications.

The measurement runs the same loopback HTTP route in separate processes with
Core alone and with one awaited subscriber. Each process warms up with 100
requests, then runs three series of 1,000 sequential requests. Compare the
calls, effects, errors, p95 latency in milliseconds and RSS in bytes for each
series on the same machine.
