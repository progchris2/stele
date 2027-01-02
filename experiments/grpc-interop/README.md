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
observations. CI uploads only this file. Standard output includes the totals,
status counts and any rejected observations. Neither raw peer output nor
request or response bodies go into the report. The test script resolves
Node before `bun --bun` changes the executable search path for Vitest.
The lab rejects a Bun shim as the Node control. Tests exercise both Node
roles against Python for a partial response, the grpc-js Node client with
both DNS orders for TLS, and both Bun roles for cancellation, deadlines
and all three TLS cases.

Read [the decision record](decision.md) before interpreting a successful
command. Collection produces an empty `qualified` list. The checker rejects
incomplete evidence, duplicate or skipped rows, process failures, missed
cleanup, non-green Node controls, and unrecognized failures. After reviewing
both hosted reports, set `selected` in `scripts/interop.ts` on this PR and
record the decision here. A selected engine must pass every trial. Any
accepted rejection for the other candidate must be explicitly reviewed and
listed by exact engine, direction, scenario, result and status in the call to
`assess`. The current list is empty.
