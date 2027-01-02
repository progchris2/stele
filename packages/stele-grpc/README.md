# stele-grpc

Private workspace extension for Bun 1.4.2, with `stele-core` 1.3.0 and
`stele-transport` 0.1.0 from the same checkout. The runtime uses Protobuf-ES
descriptors and Connect-Node in native gRPC mode.

## Bind a generated method

The [Inventory example](examples/inventory.ts) defines the reservation and
receipt codecs. A codec projects generated messages to domain data with
`fromMessage`, validates that data with `parse`, and uses `toMessage` to
construct outgoing messages after applying the same validation. Keep
64-bit integers as `bigint`. For wire values that can lose information
during Protobuf decoding, supply `validateBinary`. The codec's `decode`
runs this guard first. An external decoder must call the guard before
decoding the payload.

`rpcMethod(descriptor, input, output)` infers the full RPC path and
cardinality from the generated method. The Stele operation has its own
name, handler and access policy. For instance, given an operation binding
named `allocate`, `unary(reserve, allocate)` routes
`/stele.inventory.v1.Inventory/Reserve` to that binding. Use
`serverStream(watchStock, watchOperation)` for a single request followed by
zero or more responses. The binding helpers check the descriptor, codecs
and operation kind before the listener opens.

## Regenerate the example

Follow the [interop lab installation instructions](../../experiments/grpc-interop/README.md)
and run `bun run --cwd experiments/grpc-interop generate` from the repository
root. This rebuilds `examples/generated/inventory_pb.ts` from the lab's single
Inventory schema. The generated example is tracked so workspace tests can
run without Python or the lab tools.

## Serve a unary operation

Bind a generated method with `unary(reserve, reserveOperation)` and pass
the resulting route in `grpc({ name, port, routes, authenticate })` to
the application's `transports`. Declare either a Core access policy or
`access: "public"` on every operation. Use `authenticate: "public"` only
for a public endpoint. A protected listener requires an asynchronous
verifier returning a trusted `{ principal: { subject, tenant }, expiresAtMs }`.
The verifier receives the exact authorization value and an abort signal.

`inspect()` and `start()` do not bind sockets. Use `app.listen()` with
`httpListen: false` for gRPC only, or `app.listen(0)` to run HTTP on a
separate ephemeral port too. The listener defaults to `127.0.0.1`.
Set `port: 0` and use `onBound(port)` to discover its port in tests.
Outside numeric loopback, set `tls: { cert, key }` on the listener.

The server checks framing, a one-message limit and access before dispatch.
By default there are 64 active calls, 65,536 bytes per uncompressed
message in either direction, 8,192 bytes per metadata block (sum of raw
header names and values, including transport headers), and 5,000 ms per
unary RPC. The matching client and server options are `maxInFlight`,
`maxMessageBytes`, `maxMetadataBytes` and `timeoutMs`. Unary calls and
subscriptions share the admission limit. Excess calls fail immediately.
Compression, client streaming and bidirectional streaming are unsupported.

At shutdown the listener stops admitting work. After Core settles its
dispatchers, a final response gets up to 25 ms to flush within its existing
RPC deadline. A blocked writer then resets its stream. Core may time out
earlier if the application has less shutdown time left. Monitor the
transport's active sessions, in-flight operations, queued messages and
queued bytes until cleanup finishes.

## Follow stock changes

The [stock example](examples/watch-stock.ts) uses the same injected stock
and access rule as the [reservation example](examples/reservation.ts).
Each tenant starts with one unit of A. A subscription registers before
taking the snapshot, so a sale during the first write still produces one
change. The only possible change occupies one notification slot. A new
subscription gets the current state without replaying earlier events.

Bind `watchStock` with `serverStream` and a Core `streamOperation`. An
opening policy validates the principal, then a message policy checks the
single query before the handler receives it. Read `call.input` before
sending anything. Await each `call.send(level)` and release local subscriptions
in `finally` when `ctx.signal` aborts. A host running streaming routes needs
`dispatchStream` at open. Older hosts can still serve unary routes.

Both client and listener use these limits per direction and per stream.

| Option | Default | Scope |
| --- | ---: | --- |
| `streamTimeoutMs` | 60,000 ms | Total budget including authentication and blocked writes |
| `maxQueuedMessages` | 32 | Complete envelopes and the one being assembled |
| `maxQueuedBytes` | 262,144 | Encoded bytes including each five-byte gRPC prefix |

An explicit `timeoutMs` sets both local budgets unless `streamTimeoutMs`
overrides it for subscriptions. The remaining call budget and credential
expiry can shorten the deadline. Delivering an event never resets it.

The server accepts exactly one request and waits for each HTTP/2 write
before pulling the next event. The client pauses the response while it
has complete frames waiting for a reader. A declared length over budget or
a burst that cannot fit fails with `RESOURCE_EXHAUSTED`. A push source
that cannot pause should throw `new OperationError("overloaded")` at
its own bound. If a blocked write prevents sending trailers at shutdown
or expiry, the listener resets that HTTP/2 stream and leaves its neighbours
open.

Call `client.serverStream(method, input, options)` or use the generated
`inventory.watchStock` method. The call starts immediately. Consume the
returned iterable once and read to completion to receive the final status.
An error after valid events still rejects the next read. Leaving a
`for await` loop with `break` cancels the subscription. For manual reads,
use the iterator's `return()` even if a `next()` is pending. A concurrent
`next()` fails with `RESOURCE_EXHAUSTED` while the first read stays active.
The parent signal applies to queued events through response validation,
including events buffered before the network call ended.

## Call from a service

The [reservation example](examples/reservation.ts) uses Connect's
`makeAnyClient` with the generated Inventory descriptor. Its
`ReservationClient` service opens one channel lazily for a fixed target and
trust configuration. Inject one service per such configuration, share it
between callers and close it in `stop()`. This example uses public demo
accounts valid only on loopback. Alice and Bob share the north tenant's
one unit of A, while Carol belongs to the south tenant.

```ts
import { connectGrpc } from "stele-grpc/client";
import { reservationDemo, ReservationClient } from "stele-grpc/examples/reservation";

let port = 0;
const app = reservationDemo((bound) => (port = bound));
const service = new ReservationClient(() => connectGrpc({ port }));
try {
  await app.listen(0);
  const { inventory } = service;
  const updates = inventory.watchStock(
    { sku: "A" },
    { credential: "Bearer bob" },
  );
  for await (const level of updates) {
    if (level.available === 0) break;
    const receipt = await inventory.reserve(
      { sku: "A", quantity: 1 },
      { credential: "Bearer alice", timeoutMs: 1000 },
    );
    if (!receipt.confirmed) throw new Error("Out of stock");
  }
} finally {
  await service.stop().finally(() => app.stop());
}
```

For another service, call `client.unary(method, input, options)` using your
own generated descriptor and codecs. The runtime entry points are
`stele-grpc` and `stele-grpc/client`. Neither loads Inventory. The separate
example exports include the generated messages in the private archive.

Use `connectGrpc({ hostname, port, tls: { ca, serverName } })` for TLS.
System trust and the target hostname apply when those TLS fields are
omitted. A verified chain, matching name and HTTP/2 negotiation precede
request headers. Plaintext is available only on numeric loopback and
requires omitting `tls`. There is no plaintext fallback.

Each call accepts a `signal`, `timeoutMs`, `credential`, `correlationId`
and `commandId`. The client sends credentials and correlation IDs as
`authorization` and `x-correlation-id`. It validates `commandId` on all
calls and sends `x-command-id` only for unary calls. The listener passes
a command ID to Core only for an authenticated unary call. A subscription
retains its correlation ID even when a peer also supplies a command ID.
Use a single printable ASCII value without commas or surrounding spaces.
For nested RPCs, pass
the parent signal and its remaining budget, for example
`Math.max(0, ctx.deadlineMs - Date.now())` when a deadline is present.
The client budget includes validation and TLS. The listener uses the
earliest of the remaining client budget, its own limit and access expiry.
The example's `inventory.reserve` defaults to 5 seconds, including the
wait for the shared channel. To allow 10 seconds, set `timeoutMs: 10_000`
on both `connectGrpc` and the call to `inventory.reserve`.

## Handle an uncertain result

`GrpcError.status` is the numeric gRPC status. The client requires one
canonical terminal status and checks the raw response frame before
Protobuf conversion. HTTP 200 alone cannot confirm a reservation.
Preflight failures, including local saturation and failed TLS, have
`indeterminate === false`. An explicit invalid-argument, access-denied
or unimplemented response with no message is also treated as a refusal.
Other errors after transmission can follow a commit. These include lost
responses, timeouts, cancellation, invalid output, a remote size limit,
grant expiry and an error after partial data. When `indeterminate` is
true, check authoritative state before issuing a new command. A command
ID does not provide persistent deduplication. No command is replayed,
even when a later call needs a new connection.

## Run from the repository root

```sh
bun run packages/stele-grpc/examples/reservation.ts
bun run packages/stele-grpc/examples/watch-stock.ts
bun run --cwd packages/stele-grpc test
bun run packages/stele-grpc/scripts/load.ts
bun run packages/stele-grpc/scripts/measure.ts
bun run packages/core/scripts/verify-package.ts
```

Each of the three load trials runs 1,000 unary calls across ten clients.
It then stalls one reader, checks a neighbouring unary call and a healthy
subscription, leaves that subscription early, saturates admission and stops
the application. The HTTP comparison uses separate processes with and
without a gRPC listener. The package check installs matching local archives
into an isolated consumer and verifies types, a reservation and stock events.

After [setting up the independent Python peer](../../experiments/grpc-interop/README.md),
run `bun run --cwd experiments/grpc-interop interop --target stele` for
72 trials. Seven unary and five streaming scenarios each run three times
with Bun and Python taking turns as the client.
