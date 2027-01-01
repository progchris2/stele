# stele-udp

Private workspace extension for Bun 1.4.2. Use the local archives of
`stele-core` 1.3.0 and `stele-transport` 0.1.0 from the same checkout.
The client has no TCP dependency.

## Send a measurement

With a UDP receiver listening on port 9000 on the same machine:

```ts
import { openUdp, type Datagram } from "stele-udp/client";

const temperature: Datagram<number> = {
  name: "temperature",
  parseInput(raw) {
    if (typeof raw !== "number" || !Number.isFinite(raw))
      throw new TypeError("Expected a finite temperature");
    return raw;
  },
};

const client = await openUdp({ port: 9000 });
try {
  await client.send(temperature, 21.5);
} finally {
  await client.close();
}
```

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
emission only. Closing the client is idempotent.

| `UdpError.code` | Meaning                                         |
| --------------- | ----------------------------------------------- |
| `invalid`       | Invalid options, contract, input or packet size |
| `cancelled`     | Signal aborted before emission                  |
| `overloaded`    | Socket refused local admission                  |
| `unavailable`   | Closed client or socket failure                 |

Run `bun --bun vitest run packages/stele-udp/tests` at the repository root.
