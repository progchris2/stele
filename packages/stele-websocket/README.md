# stele-websocket

Private workspace extension for Bun 1.4.2 with the matching local
`stele-core` 1.3.0 and `stele-transport` 0.1.0 packages.

## Server

Pass a transport definition to the application. The example uses an
application-owned `Authenticate` class extending `UpgradeHandshake` and a
`reserve` binding declared with Core's `operation({ name, parse, access, handler })`.

```ts
import { websocket } from "stele-websocket";

const socket = websocket({
  name: "stock",
  path: "/ws",
  upgrade: {
    handshake: Authenticate,
    origins: ["https://shop.example"],
  },
  operations: [reserve],
});

const app = new Shop({ transports: [socket] });
await app.listen(0);
```

The HTTP listener checks the origin and runs the handshake before opening
the session. Use a server-side credential check and return a grant containing
`principal: { tenant, subject }` and an absolute Unix `expiresAtMs`. An absent
Origin needs an explicit `allowMissingOrigin: true` for non-browser clients.
Use WSS in production.

Core parses the input and runs the binding's access policy for **each** call.
Use a policy that checks current permissions for the authenticated principal
and resource. The session expires even without traffic. Disconnection,
expiry or shutdown aborts the operation signal. Handlers should cooperate
with cancellation. Core tracks their cleanup through shutdown.

## JSON text protocol

```json
{"v":1,"type":"call","id":"r1","operation":"reserve","input":{"sku":"A"},"commandId":"c9"}
{"v":1,"type":"result","id":"r1","ok":true,"value":{"reserved":true}}
{"v":1,"type":"result","id":"r2","ok":false,"code":"denied"}
```

`decodeCall` requires exactly the call fields shown above, with `commandId`
optional. Unknown fields, including a client-supplied principal, are rejected.
Identifiers and operation names must contain non-whitespace text and fit
in 128 UTF-8 bytes. The request `id` correlates a single reply. Concurrent
requests may finish out of order. An active ID must be unique on its socket.
Use a separate stable `commandId` for application-level command tracking.

The public failure codes are `invalid`, `denied`, `overloaded`, `unavailable`,
`cancelled` and `internal`. Return JSON-compatible values. An oversized or
unserializable result becomes `internal`. A failed send never re-executes the
operation. If a reply is lost, the effect may already have occurred.

| Setting | Default | Scope |
| --- | ---: | --- |
| `transport.maxPayloadLength` on the application | 65,536 bytes | Bun listener, before decoding |
| `maxResponseBytes` | 65,536 bytes | Encoded result including its envelope |
| `maxSessions` | 256 | Reserved or connected peers per transport |
| `maxCallsPerSession` | 16 | Active IDs per socket |
| `maxInFlight` | 64 | Operations per transport, including cleanup |

Excess calls receive `overloaded` without waiting for a slot. Full session
capacity returns HTTP 503. The adapter closes binary messages with 1003,
invalid envelopes with 1007, duplicate active IDs or expired grants with
1008, and failed sends with 1011. When even an error cannot fit it closes
with 1009. Shutdown uses 1001.

## Portable client

Import `connect` and the `Method<I, O>` type from `stele-websocket/client`.
The client and the example contract use Web APIs only. A method supplies a
name and two synchronous parsers, `parseInput(raw)` and `parseOutput(raw)`.
Throw on invalid input or output. The client sends the parsed input and
resolves the call with the parsed output. Every request has a new correlation
ID. Late replies to expired or cancelled requests are ignored.

- Calls accept `{ commandId?, signal?, timeoutMs? }`. The default deadline is
  10 seconds, also used for opening a socket and for group acknowledgements.
  Aborting a call stops the local wait. The server may still finish it.
- Pass a stable application `commandId` for writes. A sent command without a
  usable reply rejects with `SocketError` carrying `code: "indeterminate"`,
  the same `commandId` and the underlying `cause`. The server can report
  `internal` or `cancelled` after a write has committed, for example when
  its receipt is too large. These command outcomes are also indeterminate,
  with the server code in `cause.code`. Other server refusals and calls
  without a command ID retain their protocol error code. Check the business
  outcome before deciding what to do next. The client never retries a call.
  The example keeps no durable receipt or deduplication history.
- `maxResponseBytes` defaults to 65,536 UTF-8 bytes per incoming text frame.
  Oversized, non-text and malformed envelopes close the client.
- Reconnection is off by default. With `reconnect: { maxAttempts: 2, delayMs: 250 }`
  the client can open at most two additional sockets over its lifetime.
  Each attempt authenticates again. Calls during downtime fail immediately.
  Pass a connection-wide `signal` or call `await client.close()` to cancel
  retries, release pending requests and initiate socket closure.
- `subscribe(group, parse, receive)` resolves after authorization and returns
  an idempotent unsubscribe function. Use one subscription per group on a
  client. Reconnection requests fresh authorization for each desired group.
  Only live events after its acknowledgement are delivered. A denied group
  is removed. Set `onSubscriptionError(group, error)` for failures during
  restoration, delivery or departure. An unconfirmed departure retires that
  session to avoid retaining a subscription on the server.

## Local reservation demo

This loopback fixture has three **test accounts**. It accepts a test name
without a password and issues a random, one-minute HttpOnly cookie. Never
expose this login in production. Alice and Bob share the north tenant.
Carol belongs to the south tenant. Each tenant starts with one unit of SKU A.
Choose an available port before constructing the application so the HTTP
and WebSocket origin checks include the exact port.

```ts
import { reservationDemo } from "stele-websocket/examples/reservation";

const demo = reservationDemo(4603);
await demo.app.listen(4603);
// Use demo.revoke("alice") or demo.move("alice", "south") during the test.
// Call await demo.app.stop() when the test ends.
```

Open `http://127.0.0.1:4603/` for the same-origin test page. Load the
following browser code from a same-origin bundle. The page itself only
provides the origin. Both HTTP and WebSocket requests use the session cookie.

```ts
import { connect } from "stele-websocket/client";
import { parseAvailability, reserve } from "stele-websocket/examples/contract";

const login = await fetch("/session", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ user: "alice" }),
});
if (!login.ok) throw new Error("Test login failed");

const url = new URL("/ws", location.href);
url.protocol = "ws:";
const client = await connect(url);
try {
  const leave = await client.subscribe("availability", parseAvailability, (item) => {
    document.title = item.sku + " remaining " + item.remaining;
  });
  const result = await client.call(reserve, { sku: "A" }, {
    commandId: crypto.randomUUID(),
  });
  leave();
  if (!result.confirmed) throw new Error("Out of stock");
} finally {
  await client.close();
}
```

For Bun, use `createSocket(url)` in the connection options. Create a fresh
Bun WebSocket with `Origin` set to `demo.origin` and `Cookie` set to the
cookie pair returned by the test login. Keep credentials out of URLs and
logs. See `tests/reservation.test.ts` for an executable example with three
independent sessions. Run it from the workspace root with
`bun --bun vitest run packages/stele-websocket/tests/reservation.test.ts`.

`POST /reservations` accepts the same JSON input as `reserve`. Both paths
use the same policy and stock service, scoped to this application. The
first reservation returns `{ sku: "A", confirmed: true, remaining: 0 }` and
publishes `{ sku: "A", remaining: 0 }` to authorized subscribers of
`availability` in the same tenant. The next reservation in that tenant
returns `confirmed: false`. Another SKU, revoked access or a changed tenant
produces `denied` (HTTP 403). New connections with stale cookies are refused.
