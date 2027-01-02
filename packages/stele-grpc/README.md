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
`/stele.inventory.v1.Inventory/Reserve` to that binding. Only unary
routes are supported in this phase.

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
RPC. The matching client and server options are `maxInFlight`,
`maxMessageBytes`, `maxMetadataBytes` and `timeoutMs`. Admission rejects
excess work immediately. Compression and streaming are unsupported.

At shutdown the listener stops admitting work. After Core settles its
dispatchers, a final response gets up to 25 ms to flush within its existing
RPC deadline. A blocked writer then resets its stream. Core may time out
earlier if the application has less shutdown time left. Monitor the
transport's active sessions, in-flight operations, queued messages and
queued bytes until cleanup finishes.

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
  const receipt = await inventory.reserve(
    { sku: "A", quantity: 1 },
    { credential: "Bearer alice", timeoutMs: 1000 },
  );
  if (!receipt.confirmed) throw new Error("Out of stock");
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
and `commandId`. Only the last three become application metadata, as
`authorization`, `x-correlation-id` and `x-command-id`. Use a single
printable ASCII value without commas or surrounding spaces. Only
authenticated commands pass a command ID to Core. For nested RPCs, pass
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
bun run --cwd packages/stele-grpc test
bun run packages/stele-grpc/scripts/load.ts
bun run packages/stele-grpc/scripts/measure.ts
bun run packages/core/scripts/verify-package.ts
```

The example races HTTP and gRPC against one injected stock service.
The load check exercises ten clients, saturation and shutdown in three
rounds. The HTTP comparison uses separate processes with and without a
gRPC listener. The package check installs matching local archives into
an isolated consumer and verifies both types and a real call. The
[lab](../../experiments/grpc-interop/README.md) runs grpcio in both roles.
