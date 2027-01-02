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
