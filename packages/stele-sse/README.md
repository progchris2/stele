# stele-sse

Private workspace package for server-sent events on Bun 1.4.2. Use it with
the matching `stele-core` 1.3.0 workspace or local archive.

## Encode an event

```ts
import { encode, type EventFrame } from "stele-sse";

const frame: EventFrame<{ temperature: number }> = {
  id: "100-0",
  event: "reading",
  data: { temperature: 17 },
};
const bytes = encode(frame, JSON.stringify);
```

`encode` returns one UTF-8 block ending in a blank line. The serializer
must return a string. Each line becomes a separate `data` field, including
empty lines. Event names and IDs cannot contain CR or LF. IDs also reject
NUL. Omit `id` to preserve the previous cursor or pass an empty string
to clear it. An optional `retry` sets the reconnection delay in milliseconds
and must be a nonnegative safe integer.
