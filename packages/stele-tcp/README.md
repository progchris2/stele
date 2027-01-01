# stele-tcp

Private workspace extension for Bun 1.4.2. Use the matching local archives
of `stele-core` 1.3.0 and `stele-transport` 0.1.0 from the same checkout.
The experimental Core host must expose `accepting()` in network mode.
The package root exports the server and framing API. Import the Bun client
from `stele-tcp/client`. Core alone has no dependency on either entry point.

## Make a typed call

This loopback example listens on an OS-assigned TCP port with HTTP disabled.

```ts
import { Application, OperationHandler, operation } from "stele-core";
import { tcp } from "stele-tcp";
import { connectTcp, type TcpMethod } from "stele-tcp/client";

function text(value: unknown) {
  if (typeof value !== "string") throw new TypeError("Expected text");
  return value;
}
const echo: TcpMethod<string, string> = {
  name: "echo",
  parseInput: text,
  parseOutput: text,
};
class Echo extends OperationHandler<string, string> {
  async handle(input: string) {
    return input;
  }
}
class App extends Application {}
let port = 0;
const app = new App({
  httpListen: false,
  transports: [
    tcp({
      name: "local",
      port: 0,
      onBound: (bound) => (port = bound),
      authenticate: "public",
      operations: [
        operation({ name: echo.name, parse: text, handler: Echo, access: "public" }),
      ],
    }),
  ],
});
try {
  await app.listen();
  const client = await connectTcp({ port });
  try {
    const reply: string = await client.call(echo, "hello", {
      signal: AbortSignal.timeout(1_000),
    });
    if (reply !== "hello") throw new Error("Unexpected reply");
  } finally {
    await client.close();
  }
} finally {
  await app.stop();
}
```

`inspect()` and `start()` open no sockets. With HTTP enabled, `listen(0)`
also binds an ephemeral HTTP port at `app.port`. The TCP `onBound` callback
receives the actual port **before** admission begins. Wait for `listen` to
resolve before connecting. Bun reports bind failures synchronously.
Bun 1.4.2 provides no callback for permanent listener loss after binding.
Peer errors stay local to the affected socket.

Both client parsers must return synchronously or throw. The client encodes
the result of `parseInput` and validates a successful reply with `parseOutput`.
Validate the input independently on the server. Use plain JSON values from
the local JavaScript realm, including finite numbers, dense arrays and plain
objects with enumerable string data properties. Null prototypes are allowed.
Convert class instances and values from other realms before sending them.
Cycles, getters, symbols, sparse arrays and implicit `toJSON` conversions
are unsupported. An undefined handler result becomes JSON `null`.

## Authentication and lifecycle

Cleartext requires a literal IPv4 loopback address or `::1`. The default is
`127.0.0.1`. Elsewhere, supply server `tls: { key, cert }` and client
`tls: { ca, serverName }`. The client checks the chain and the intended
name before sending a credential. The server name defaults to `hostname`.
Verification cannot be disabled.

With `authenticate: "public"` the server passes neither a principal nor a
command ID to Core. For protected calls, pass a `credential` to `connectTcp`
and implement `async authenticate(credential, signal)` on the server. Verify
it and return `{ principal: { subject, tenant }, expiresAtMs }` using a
server-controlled identity and a future Unix timestamp in milliseconds.
Do not derive identity from the peer address or accept it in the payload.
Keep credentials, identities and bodies out of logs. Declare an operation
policy or explicitly select `access: "public"`. Core creates a new scope and
checks access on each dispatch. Grant expiry closes the connection.

Honor the authenticator's abort signal and the handler's `ctx.signal`.
Watch `ctx.draining` for shutdown. Withdrawal closes idle connections.
While a peer still has accepted calls, it can send `cancel` and new calls
receive `unavailable`. The connection closes after the last reply is
written. Any queued output has at most one `idleTimeoutMs` window to drain
after the last call ends. Late input cannot extend it. Grant expiry or
final transport closure can end this window sooner.

Cancellation cannot stop code that ignores its signal. Core tracks the
handler until it settles, even if its peer has already received `cancelled`
and disconnected. A pending authenticator also retains its slot until it
settles. If a shutdown deadline expires, check `app.hasPendingWork()` and
await `stop()` again after work settles.

## Limits

| Scope | Options | Default |
| --- | --- | --- |
| Both | `maxFrameBytes` | 65,536 body bytes |
| Both | `maxQueuedFrames`, `maxQueuedBytes` | 32 frames, 262,144 unsent bytes per socket |
| Both | `frameTimeoutMs`, `timeoutMs` | 5,000 ms each for partial frames and calls |
| Server | `maxConnections`, `maxInFlight` | 128 peers, 64 concurrent calls per transport |
| Server | `helloTimeoutMs`, `authTimeoutMs`, `idleTimeoutMs` | 5,000, 5,000 and 30,000 ms |
| Client | `connectTimeoutMs`, `maxPending` | 5,000 ms through `ready`, 64 pending calls |

Use positive safe integers. Timers are capped at 2,147,483,647 ms.
The server refuses excess calls with `overloaded` without queuing business
work. An overflowing writer closes that connection. A client that has
reached `maxPending` rejects additional calls locally.

## Framing

`lengthPrefixed` writes a four-byte unsigned big-endian body length followed
by that many bytes. For example, UTF-8 `été` starts with `00 00 00 05`.
The wire protocol limits each incoming and outgoing body to 65,536 bytes by
default, excluding the prefix. Configure a positive integer in the unsigned
32-bit range. The raw framing encoder only enforces the format's size range.

```ts
import { lengthPrefixed } from "stele-tcp";

const decoder = lengthPrefixed.decoder(65_536);
const frame = lengthPrefixed.encode(new TextEncoder().encode("été"));
const bodies: Uint8Array[] = [];
decoder.push(frame.subarray(0, 2), (body) => bodies.push(body));
decoder.push(frame.subarray(2), (body) => bodies.push(body));
decoder.finish();
```

A custom `TcpFraming` is trusted code. Its `encode(body)` must return stable
bytes that remain valid while queued. Its `decoder(maxFrameBytes)` must create
a fresh `TcpDecoder` per connection, bound its own state and copy any bytes
needed after `push` returns. It must handle arbitrary chunk boundaries, emit
each complete body synchronously in order and reset `pending` before each
emission. After a push, `pending` must be true exactly when a frame is
incomplete, including a partial prefix. Reject truncation in `finish()`.
Discard the decoder on error. The protocol checks the body limit independently
of the framing in both directions.

## Wire messages

Each body is one UTF-8 JSON object with `v: 1` and a `type`. Only these
additional envelope fields are accepted.

| Direction | Type | Fields |
| --- | --- | --- |
| Client to server | `hello` | Optional `credential` |
| Server to client | `ready` | None |
| Client to server | `call` | `id`, `operation`, `input`, optional `commandId` and `deadlineMs` |
| Client to server | `cancel` | `id` |
| Server to client | `result` | `id`, `ok: true`, `value` |
| Server to client | `result` | `id`, `ok: false`, `code` |

Identifiers and operation names are nonblank strings of at most 128 UTF-8
bytes. A credential is a nonblank string of at most 1,024 UTF-8 bytes.
`deadlineMs` is a positive safe integer in milliseconds since the Unix epoch.
Inputs and successful values must be JSON data. Failure codes are `invalid`,
`denied`, `overloaded`, `unavailable`, `cancelled` and `internal`. Identity
fields such as `principal` and `tenant` are forbidden in the envelope.

Send one `hello` and wait for `ready` before sending any calls. Malformed
frames, premature traffic and duplicate active IDs close the connection.
Results may arrive out of order. Use a fresh ID per call. The typed client
ignores late results and never reuses IDs on the same connection.

## Uncertain outcomes

`client.call(method, input, { timeoutMs, signal, commandId })` starts the
deadline before parsing input. The server uses the earliest of its timeout,
the client's deadline and grant expiry. Aborting or timing out removes an
unsent request. A started frame must finish to preserve the stream, and
`cancel` is best effort.

`TcpError.code` covers the six operation codes above plus `disconnected`,
`timeout`, `protocol` and `tls`. Inspect `indeterminate` before deciding
what to do next. Local validation and admission failures before emission
are definitive. Once the first request byte has been accepted, connection
loss, local timeout or cancellation can leave the outcome unknown. A server
`internal` or `cancelled` result and a rejected output parser can also
follow a commit. Reconcile with authoritative state before issuing another
command. Core passes an authenticated `commandId` through without storing
or deduplicating results. The client never reconnects or replays automatically.

## Run from the repository root

The workspace demo uses `app.fetch()` and a real TCP client to compete for
one unit of A. The server assigns the demo accounts Alice and Bob to the
north tenant and Carol to the south. The account names are public test
credentials. Replace them before deployment. Both paths use the same stock
service and rule. `ReservationClient` shows how a `Service` can open a
connection lazily for one identity, share it and close it once in `stop()`.

```sh
bun install --frozen-lockfile
bun run view:prepare
bun run packages/stele-tcp/examples/reservation.ts
bun --bun vitest run packages/stele-tcp/tests
bun run packages/stele-tcp/scripts/load.ts
bun run packages/stele-tcp/scripts/measure.ts
```

The load check sends 100 calls per fast client across nine connections.
A tenth client stops reading after `ready`. Only its replies are large.
Bursts of 16 stay below the 32-call limit even with all fast clients busy.
The slow reader can hit its queue limit and disconnect on the first burst.
The check requires 900 distinct fast replies, no replay, one slow closure
and no pending work or queued bytes after shutdown. The latency p95 in
milliseconds covers all 900 fast calls, including those after the slow
reader disconnects. The script samples RSS in bytes after shutdown and
does not measure peak memory. It also reports losses, refusals and errors.
The HTTP comparison runs the same route in separate processes with Core
alone and with an idle TCP listener. Each runs 100 warmups and three series
of 1,000 requests.

For release qualification, repeat pressure and shutdown tests three times
on macOS and Linux. Use OpenSSL for disposable test certificates, a browser
for real-time checks and disposable database services for persistence.
The archive verifier installs isolated consumers from local tarballs and
checks candidate manifests, including renamed archives. Only public packages
belong in the temporary staging directory.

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

On one machine with OrbStack, run `bun run benchmark:load --runs=3` on
the clean baseline and again on the candidate. Compare the resulting IDs
with `bun run benchmark:compare "$baseline" "$candidate"`. Keep these pilot
results separate from the direct HTTP comparison and the TCP workload.
