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
