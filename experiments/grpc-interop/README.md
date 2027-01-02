# Inventory gRPC interop lab

This private project sits outside the Stele workspaces. Its only schema is
[`inventory.proto`](proto/stele/inventory/v1/inventory.proto). Run all commands
from the repository root with Bun 1.4.2, Node.js (tested with 26.0.0 for the
local Buf and plugin wrappers as well as the control probes), OpenSSL and
standard CPython 3.14. The Python lock covers
macOS arm64 and glibc Linux x86_64 and arm64.

## Install and run

```sh
lab=experiments/grpc-interop
bun install --cwd "$lab" --frozen-lockfile
python3.14 -m venv "$lab/.venv"
"$lab/.venv/bin/python" -m pip install --require-hashes -r "$lab/python/requirements.lock"
bun run --cwd "$lab" generate
bun run --cwd "$lab" reference
bun run --cwd "$lab" test
bun run --cwd "$lab" typecheck
bun run --cwd "$lab" lint
bun run --cwd "$lab" format:check
bun run --cwd "$lab" interop
```

`generate` lints the schema and checks Buf FILE compatibility against
`tests/baseline.binpb` before rebuilding the ignored `gen/` directory.
The baseline is the initial FileDescriptorSet, kept under version control.
Generation never refreshes it. The tests renumber a field in a temporary
copy and require Buf to report the break. The local generators produce
Protobuf-ES messages and service descriptors in `gen/es`, ts-proto messages
and grpc-js bindings in `gen/grpc`, Python bindings in `gen/python`, and the
current descriptor set in `gen/inventory.binpb`.

Check that two generations are byte-for-byte identical after installation.

```sh
(
  set -eu
  stage=$(mktemp -d)
  trap 'rm -rf "$stage"' EXIT
  bun run --cwd "$lab" generate
  cp -R "$lab/gen" "$stage/first"
  bun run --cwd "$lab" generate
  diff -r "$stage/first" "$lab/gen"
)
```

## Python reference

`reference` starts two Python processes. The server announces its ephemeral
loopback port after starting. The client uses one channel with retries disabled
and a five-second timeout per RPC. The supervisor caps each process at 15 seconds.

The fixture gives each tenant one unit of SKU A. Two accounts race to reserve
the same unit. The client checks the initial revision of 9,007,199,254,740,993
and the stock change, then cancels the subscription. It also checks empty and
nonempty counts, and reads duplex responses before a second write and after
closing its send side. The expected terminal statuses are `OK` for Reserve,
CountStock and CheckStock, and `CANCELLED` for WatchStock. Only statuses go
to stdout. The test accounts are local fixtures for loopback use.

## Interoperability matrix

Run `bun run --cwd experiments/grpc-interop interop` after generation. Each
of the 336 rows pairs one generated TypeScript endpoint with the independent
grpcio endpoint. The same candidate files run directly under Bun and Node.
Direction names describe the TypeScript role. Four workers run isolated
pairs with fresh loopback ports. A port announcement gates the client and a
server signal gates the TCP cut. Each client has a 10-second watchdog and
each server an 18-second watchdog. After both exit cleanly the harness binds
the server port again. Ephemeral certificates live in a private temporary
directory removed on exit.

The ignored `.tmp/matrix.json` contains per-case status, timing, versions and
observations. The comparison job uploads only this file. Standard output includes the totals,
status counts and any rejected observations. Neither raw peer output nor
request or response bodies go into the report. The test script resolves
Node before `bun --bun` changes the executable search path for Vitest.
The lab rejects a Bun shim as the Node control. Tests exercise both Node
roles against Python for a partial response, the grpc-js Node client with
both DNS orders for TLS, and both Bun roles for cancellation, deadlines
and all three TLS cases.

The [decision record](decision.md) explains why phase 5B uses Connect-Node
with Protobuf-ES. A successful run ends with
`{"qualified":["connect-node"],"mode":"qualification"}`. The checker requires
all 336 rows, rejects missing, duplicate or skipped cases, and fails on
process or cleanup errors. Every Connect-Node trial and every Node control
must pass. The lab keeps grpc-js as a comparison with no exemptions.

## Qualify all four Stele RPC modes

Install the root workspaces as well as the lab and generate
the Python bindings as described above. Run these commands from the full
checkout.

```sh
bun install --frozen-lockfile
bun run --cwd experiments/grpc-interop interop --target stele
```

The supervisor packs the local Core, transport, gRPC and tooling packages.
It installs those archives once in a temporary directory outside the
workspace, with production dependencies only. The Bun peer imports the
public packages and their examples from that installation. The lab copies
only the probe scripts and the scenario table, disables automatic package
installation for each peer and removes the installation with the fixture.
The installed graph must exclude the TCP and UDP test packages.

The supervisor runs the Bun endpoint from
`packages/stele-grpc/scripts/interop.ts` against grpcio. The seven Reserve,
five WatchStock, one CountStock and one CheckStock cases each run three
times with each peer as client, for 84 measurements. The unary cases cover
a successful receipt, an expired deadline,
a lost response after mutation, a calibrated oversize request, verified
TLS, an untrusted CA and a wrong host name. A lost command must have one
application attempt, one mutation, server cancellation and, for the Stele
client, an explicitly indeterminate outcome. A failed handshake must
identify the certificate problem and expose no credential to the verifier.
The oversized request must reach the receiver without entering the decoder.
The Stele sender adds a valid unknown payload field to a valid reservation
to cross the wire limit without bypassing the domain parser.

The watch probe restarts the Stele listener, denies an account from another
tenant before any event, then observes the initial stock and the single
change after two competing reservations. The same channel stays open until
a read-only fixture request (Reserve with SKU `ACK`) confirms the server
observed cancellation or deadline expiry. Two other probes check non-OK
trailers after a valid event. A slow reader verifies all 128 large messages
in order while a neighbouring unary call completes.

CountStock checks an empty request stream and a three-line sum above the
32-bit range. Each call must produce one summary after the client closes
its send side. CheckStock requires a reply to the first query before the
second is sent. Independent read and write loops then verify 64 numbered
queries and their ordered 64-bit revisions. The server withholds the final
reply until it observes the end of the request stream.

The Stele client probe observes grpcio's original initial and trailing
markers on the HTTP/2 stream using the public Connect-Node session API.
Against the Stele listener, grpcio obtains the protocol status via
`call.code()` and confirms that both metadata blocks are available. The
adapter emits no lab-specific markers. The package's wire tests separately
inspect HTTP 200, content type and the unique terminal status.

The ignored `.tmp/stele.json` contains only case identifiers, platform,
versions, timing, statuses, flags and counters. A failing or missing trial
fails the command. The original 336-row comparison stays independent of
the root install and continues to write `.tmp/matrix.json`.
