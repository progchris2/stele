# stele-udp

Private, optional extension for Bun 1.4.2. Use the local archives of
`stele-core` 1.3.0 and `stele-transport` 0.1.0 from the same checkout.
Existing applications need no migration. The listener and client run
independently of TCP. Only the mixed integration tests use `stele-tcp`
as a development dependency.

## Send and receive a measurement

Use one datagram per measurement. A missing sequence leaves a gap.
Repeated or out-of-order values are independent inputs. Use this for
telemetry that can tolerate loss, such as a periodic temperature reading.

```ts
import { Application, operation, OperationHandler } from "stele-core";
import { udp } from "stele-udp";
import { openUdp, type Datagram } from "stele-udp/client";

const temperature: Datagram<number> = {
  name: "temperature",
  parseInput(raw) {
    if (typeof raw !== "number" || !Number.isFinite(raw))
      throw new TypeError("Expected a finite temperature");
    return raw;
  },
};

const observed = Promise.withResolvers<number>();
class RecordTemperature extends OperationHandler<number, void> {
  async handle(value: number): Promise<void> {
    observed.resolve(value);
  }
}
class App extends Application {}
let port = 0;
const app = new App({
  httpListen: false,
  transports: [
    udp({
      name: "telemetry",
      port: 0,
      onBound: (bound) => (port = bound),
      authenticate: "public",
      operations: [
        operation({
          name: temperature.name,
          parse: temperature.parseInput,
          handler: RecordTemperature,
          access: "public",
        }),
      ],
    }),
  ],
});
try {
  await app.listen();
  const client = await openUdp({ port });
  try {
    await client.send(temperature, 21.5);
    const timer = setTimeout(
      () => observed.reject(new Error("Missing observation")),
      2_000,
    );
    try {
      await observed.promise;
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await client.close();
  }
} finally {
  await app.stop();
}
```

The promise in this example observes the handler in the same process.
The listener never sends a reply. The repository example uses a typed
`Sample` with a sensor name, integer sequence and finite value.

## Client and wire format

A shared client belongs to a Service. Open it on first use and close it in
`stop()`. The destination is fixed at open time. The port must be 1–65,535.
Use a literal IPv4 loopback address in 127/8 or `::1` for `hostname`.
The default is `127.0.0.1`. The client binds an ephemeral port on
`127.0.0.1` or `::1` according to the destination family.

Each `send` runs the synchronous validator and encodes its result in one
UTF-8 JSON datagram. The only fields are `v: 1`, `type: "datagram"`,
`operation` (up to 128 bytes), `input` and an optional `proof` (up to
512 bytes) supplied per send. Names and proofs must contain non-whitespace
text. Use plain JSON data. Values that would be silently omitted or
converted, such as undefined fields, dates, sparse arrays, non-finite
numbers and negative zero, are rejected.

The full packet, including the envelope and proof, must fit in
`maxDatagramBytes` (1,200 by default, configurable from 1 to 65,507).
This application limit gives no guarantee about the path MTU. There is no
application fragmentation. Loopback traffic is unencrypted and a source
address provides no identity. Keep proofs and payloads out of logs.

A resolved promise means Bun accepted the packet locally. Delivery, order
and uniqueness are all uncertain. There is no acknowledgement, response
timer, output queue or retry. A send option `signal` can cancel before
emission only. Closing the client is idempotent. If `close()` fails,
sends remain disabled. Call `close()` again to release the socket.

| `UdpError.code` | Meaning                                         |
| --------------- | ----------------------------------------------- |
| `invalid`       | Invalid options, contract, input or packet size |
| `cancelled`     | Signal aborted before emission                  |
| `overloaded`    | Socket refused local admission                  |
| `unavailable`   | Closed client or socket failure                 |

## Listener and security

The listener accepts the same loopback addresses and packet limits.
`port: 0` lets the OS choose a free port. Core rejects duplicate fixed
ports even across TCP and UDP. Neither `inspect()` nor `start()` binds
ports. With `httpListen: false`, `listen()` starts just the declared
listeners. With HTTP enabled, `listen(0)` also binds an ephemeral HTTP
port. `onBound` runs before admission starts. Wait for `listen` to resolve.

Any local sender can spoof a sensor name, sequence or source address.
Public traffic has no principal. To protect an operation, supply
`async authenticate(proof, signal)` to `udp`, validate a fresh proof
on each packet and return a trusted `{ subject, tenant }`. Pass the
proof in `client.send(message, input, { proof })`. Declare an
`OperationPolicy` for `access` and authorize the verified principal
against the input. Reject replayed or expired proofs in the verifier
if required. There is no session, encryption or replay cache. For
traffic crossing hosts, terminate an authenticated, encrypted tunnel
on loopback. Keep bodies, proofs and identities out of logs.

Each admitted message gets its own operation scope. Truncated, oversized
and malformed datagrams are discarded. The adapter and Core each enforce
`maxInFlight` (default 64) separately. The adapter reserves a slot before
verification and holds it until dispatch returns or rejects. Core counts
an operation until its handler and cleanup finish. Excess messages are
dropped without a queue.

The local `timeoutMs` budget defaults to 5,000 ms and includes authentication.
If a handler keeps running after timeout, the adapter can verify another
packet while Core still counts the first operation. With `maxInFlight: 1`,
Core rejects that second dispatch as `overloaded` until the first operation
finishes. Observe the supplied abort signal. Withdrawal
closes the socket, cancels pending verification and lets admitted work
drain until Core's shutdown deadline. A handler that ignores cancellation
can keep work pending. After it finishes, call `stop()` again.

An error on an open socket increments the error counter. An error on
the current unexpectedly closed listener triggers application shutdown.
Bun 1.4.2 has no dedicated UDP close callback. A silent socket closure
without an error can go undetected. The adapter does not poll.

## Metrics

`app.metrics` labels counters by transport. `stele_transport_rejected_total`
counts refusals before dispatch, including failed verification and capacity
limits. `stele_transport_errors_total` counts socket errors. Core tracks
`stele_operation_active` and `stele_operation_duration_seconds_count` by
outcome after dispatch. UDP has no active sessions or queued messages.
These counters cannot measure network loss without sender observations.

## Run from the repository root

```sh
bun install --frozen-lockfile
bun run view:prepare
bun run packages/stele-udp/examples/telemetry.ts
bun --bun vitest run packages/stele-udp/tests packages/stele-tcp/tests
bun run packages/stele-udp/scripts/load.ts
bun run packages/stele-udp/scripts/measure.ts
```

The load check sends 1,000 numbered measurements in bursts of 40 to a
real loopback socket. It records local acceptance and refusal, actual
socket sends and retries, arrivals and duplicate IDs before admission,
admission refusals, successful operations and handling failures. The
benchmark counts packets from other addresses or ports, malformed packets
and readings outside the run as `unexpected` and excludes them from its
measurements. This source filter applies only to the benchmark. `lost`
counts locally accepted IDs unseen at the observation cutoff, up to one
second after sending. It includes packets that might have arrived later.
The check allows network loss and duplicate arrivals. It requires some
delivery, no retries, at most 16 concurrent handlers, no processing errors
and no pending work, sessions or queued bytes after shutdown.

One handler waits for withdrawal so `shutdownMs` measures a drain under
load. The p95 in milliseconds runs from the start of each send to handler
entry for admitted measurements, including socket instrumentation.
RSS in bytes covers the sender and listener process after shutdown.
The HTTP comparison runs the same echo route in separate processes with
Core alone and with an idle UDP listener. Each runs 100 warmups and three
series of 1,000 sequential requests. It reports request p95 through body
read, errors and process RSS after each series. RSS samples are snapshots.

Repeat shutdown and pressure checks three times on Linux and macOS.
The package verifier installs the private archives in isolated consumers
and checks that only public packages enter the candidate directory.
Use disposable database services for persistence checks.

```sh
bun run verify
bun audit
git diff --check
(
  set -e
  stage=$(mktemp -d)
  trap 'rm -rf -- "$stage"' EXIT
  STELE_CANDIDATE_DIR="$stage" bun run packages/core/scripts/verify-package.ts
)
bun run test:persistence
bun run realtime:browser
bun run realtime:load
bun run pilots:verify
bun run site:verify
```

On the same machine with OrbStack, run `bun run benchmark:load --runs=3`
on the clean baseline and candidate. Compare their IDs with
`bun run benchmark:compare "$baseline" "$candidate"`. Report those results
separately from the HTTP comparison and the UDP workload.
