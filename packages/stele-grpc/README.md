# stele-grpc

Private workspace extension for Bun 1.4.2, with `stele-core` 1.3.0 and
`stele-transport` 0.1.0 from the same checkout. Install matching local
archives. This experimental package is private. The runtime uses Protobuf-ES
descriptors and Connect-Node in native gRPC mode over HTTP/2. Neither Core
nor an HTTP-only application needs the RPC engine. The TCP and UDP adapters
are development dependencies for mixed listener tests.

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
`/stele.inventory.v1.Inventory/Reserve` to that binding. The helpers check
the descriptor, codecs and operation kind before the listener opens.

| Inventory method | Server binding from `stele-grpc` | `GrpcClient` call and result |
| --- | --- | --- |
| Reserve | `unary(reserve, reserveOperation)` | `unary(method, input, options)` → `Promise<O>` |
| WatchStock | `serverStream(watchStock, watchOperation)` | `serverStream(method, input, options)` → `AsyncIterable<O>` |
| CountStock | `clientStream(countStock, countOperation)` | `clientStream(method, source, options)` → `Promise<O>` |
| CheckStock | `bidi(checkStock, checkOperation)` | `bidi(method, options)` → `BidiCall<I, O>` |

Use Core's `operation` for unary methods and `streamOperation<I, O>` for
the others. One injection scope covers the whole RPC, including handler
cleanup. A protected stream checks access on opening and for each input
before the handler sees it.

## Regenerate the example

Follow the [interop lab installation instructions](../../experiments/grpc-interop/README.md)
and run `bun run --cwd experiments/grpc-interop generate` from the repository
root. This rebuilds `examples/generated/inventory_pb.ts` and the lab's
Python bindings from [inventory.proto](../../experiments/grpc-interop/proto/stele/inventory/v1/inventory.proto).
The generated TypeScript example is tracked so workspace tests can run
without Python or the lab tools.

Evolve messages additively. Give new fields fresh numbers, tolerate unknown
fields on the wire and reserve both the names and numbers of removed fields.
Keep existing RPC paths, cardinalities and field types stable. Generation
checks Buf compatibility against the lab's tracked baseline. Regenerate
both peers and rerun the matrix after a schema change.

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

The server checks framing, unary cardinality and credentials before dispatch.
By default there are 64 active calls, 65,536 bytes per uncompressed
message in either direction, 8,192 bytes per metadata block (sum of raw
header names and values, including transport headers), and 5,000 ms per
unary RPC. The matching client and server options are `maxInFlight`,
`maxMessageBytes`, `maxMetadataBytes` and `timeoutMs`. All four modes share
the admission limit. Excess calls fail immediately. Compression, gRPC-Web
and the Connect wire protocol are unsupported.

An occupied port rolls back startup. Losing a required listener withdraws
the whole application. During `app.stop()`, new RPCs are refused even on
an existing connection. Streams receive cancellation immediately. An
admitted unary handler can finish during the drain budget. Core signals
cancellation at the shutdown deadline. After dispatchers settle, a final
response gets up to 25 ms to flush within its RPC deadline. A blocked
writer then resets its stream.

Observe `ctx.draining` and `ctx.signal` in handlers. If work outlives the
budget, `stop()` can reject while Core retains its dependencies. Let the
work settle and retry `stop()` before restarting. Monitor active sessions,
in-flight operations, queued messages and queued bytes until cleanup finishes.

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

## Stream limits

The client and listener apply these defaults to all three streaming modes.

| Option | Default | Scope |
| --- | ---: | --- |
| `streamTimeoutMs` | 60,000 ms | Total budget including authentication and blocked writes |
| `maxQueuedMessages` | 32 | Per direction per stream, including a write in progress or a partial frame |
| `maxQueuedBytes` | 262,144 | Per direction per stream, including each five-byte gRPC prefix |

An explicit `timeoutMs` sets both local budgets unless `streamTimeoutMs`
overrides it for streams. The remaining call budget and credential
expiry can shorten the deadline. Delivering an event never resets it.

The server reads at most one incoming stream envelope at a time and
waits for each HTTP/2 write before pulling the next event. The client
pauses the response while it has complete frames waiting for a reader.
The queue limits cover adapter buffers. HTTP/2 and socket buffers, decoded
objects and the application's own queues use additional memory. The example
client also limits `checkStock` to 32 sends waiting for its shared channel
to open. A declared length over budget or a burst that cannot fit fails
with `RESOURCE_EXHAUSTED`. A push source
that cannot pause should throw `new OperationError("overloaded")` at
its own bound. If a blocked write prevents sending trailers at shutdown
or expiry, the listener resets that HTTP/2 stream and leaves its neighbours
open.

## Read a server stream

Call `client.serverStream(method, input, options)` or use the generated
`inventory.watchStock` method. The call starts immediately. Consume the
returned iterable once and read to completion to receive the final status.
An error after valid events still rejects the next read. Leaving a
`for await` loop with `break` cancels the subscription. For manual reads,
use the iterator's `return()` even if a `next()` is pending. A concurrent
`next()` fails with `RESOURCE_EXHAUSTED` while the first read stays active.
The parent signal applies to queued events through response validation,
including events buffered before the network call ended.

## Send a client stream

Pass an `AsyncIterable<I>` to `client.clientStream(method, source, options)`.
The writer awaits each send before requesting another value. Normal
exhaustion closes the send side. The handler must read to the peer's
half-close and send exactly one response. A missing, premature or second
response fails the RPC.

The [CountStock example](examples/count-stock.ts) validates each positive
`uint32` quantity, adds it to a checked `uint64` total and discards the line.
`await inventory.countStock(lines(), options)` yields `{ total: 0n }` for
an empty stream.

Pass the same abort signal to the RPC and to any blocking work in your
source. On cancellation the client requests iterator cleanup with
`return()`. A source stuck in `next()` or ignoring `return()` can outlive
the RPC. The network result does not wait for that cleanup.

## Exchange messages in both directions

The [CheckStock example](examples/check-stock.ts) uses the generated
`inventory` client from [the service below](#call-from-a-service).
`inventory.checkStock()` returns a `BidiCall<StockQuery, StockLevel>`,
whose type is exported by `stele-grpc/client`. Read `responses` once.
Run the reader alongside the writer so either side can make progress
while its peer waits for space.

```ts
const call = inventory.checkStock({ credential: "Bearer alice" });
try {
  const replies = Array.fromAsync(call.responses);
  const write = async () => {
    await call.send({ sku: "A" });
    await call.send({ sku: "A" });
    await call.end();
  };
  const [levels] = await Promise.all([replies, write()]);
  console.log(levels.length);
} finally {
  call.cancel();
}
```

`send(input): Promise<void>` captures a validated input and waits for its
write. `end(): Promise<void>` is idempotent and closes only the send side
after queued writes. Later sends fail with `FAILED_PRECONDITION`. Continue
reading through the final status, including replies after half-close.
Use `for await` for long streams instead of collecting the whole response.
`cancel(): void`, an aborted parent signal or early exit from the response
iterator stops both directions and wakes pending reads and writes.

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
a command ID to Core only for an authenticated unary call. Streams retain
their correlation IDs even when a peer also supplies a command ID.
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
`indeterminate === false`. For unary and server-streaming calls, an explicit
invalid-argument, access-denied or unimplemented response with no message
is also treated as a refusal.

For client-streaming and bidirectional calls, a local validation failure
before the first write is definitive. Once a request message may have
reached the server, a failed call has `indeterminate === true`, even if
local validation or a remote policy rejects a later message. The status
still identifies the failure. A local rejection of an individual `send()`
applies only to that message.

Other errors after transmission can follow a commit. These include lost
responses, timeouts, cancellation, invalid output, a remote size limit,
grant expiry and an error after partial data. When `indeterminate` is
true, check authoritative state before issuing a new command. A command
ID does not provide persistent deduplication. The adapter never retries
a command or resumes a stream, even when a later call needs a new connection.

## Run from the repository root

```sh
bun run packages/stele-grpc/examples/reservation.ts
bun run packages/stele-grpc/examples/watch-stock.ts
bun run packages/stele-grpc/examples/count-stock.ts
bun run packages/stele-grpc/examples/check-stock.ts
bun run --cwd packages/stele-grpc test
bun run packages/stele-grpc/scripts/load.ts
bun run packages/stele-grpc/scripts/measure.ts
bun run packages/core/scripts/verify-package.ts
```

Each of the three load trials runs 1,000 unary calls across ten clients.
With one reader stalled, a healthy channel concurrently runs a unary
call, counts 128 lines and receives 128 duplex replies. The trial also
checks early exit from a subscription, saturation and shutdown. The HTTP
comparison measures the same route in separate processes, HTTP alone and
HTTP with an idle gRPC listener declaring four methods. Each process warms
up with 100 requests then runs three series of 1,000. The package check
installs matching local archives into an isolated consumer and verifies
types, all four modes and the absence of TCP and UDP adapters.

After [setting up the independent Python peer](../../experiments/grpc-interop/README.md),
run `bun run --cwd experiments/grpc-interop interop --target stele` for
84 trials per operating system. Fourteen scenarios run three times each
with Bun and Python taking turns as the client. The Bun peer runs from
isolated installations of the local production archives. The duplex probe
requires the first reply before sending a second query, reads and writes
concurrently, verifies 64 ordered replies and receives the last one only
after half-close.
