# stele-tcp

Private workspace extension for Bun 1.4.2. Use the matching local archives
of `stele-core` 1.3.0 and `stele-transport` 0.1.0 from the same checkout.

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

Run `bun --bun vitest run packages/stele-tcp/tests` at the workspace root.
