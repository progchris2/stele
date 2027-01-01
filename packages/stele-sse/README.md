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

## Stream an HTTP response

Authorize the subscription and validate any cursor before calling `sse`.
The source owns replay and continuity. This finite example only sends a
sample and does not support replay.

```ts
import { Controller, type HttpContext } from "stele-core";
import { sse } from "stele-sse";

class Readings extends Controller {
  stream(ctx: HttpContext) {
    return sse(
      ctx,
      async function* (signal) {
        if (!signal.aborted) {
          yield { event: "reading", data: { temperature: 17 } };
        }
      },
      { serialize: JSON.stringify },
    );
  }
}
```

The response uses `text/event-stream; charset=utf-8`, disables caching and
requests no proxy buffering. HEAD sends the same headers without opening
the source. Each pull requests at most one frame. A pending read can serve
multiple heartbeat comments, with no timer running while demand is paused.

| Option               | Default  | Constraint                                                                                                  |
| -------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `serialize`          | required | Convert event data to a string.                                                                             |
| `maxFrameBytes`      | 65,536   | Limit the complete UTF-8 frame, including field names and delimiters. Allow at least 3 bytes for a comment. |
| `heartbeatMs`        | 5,000    | Use a positive integer below the active HTTP idle timeout, at most 2,147,483,647 ms.                        |
| `idleTimeoutSeconds` | 10       | Match the application's `transport.idleTimeoutSeconds` (0–255). Zero disables the HTTP idle limit.          |

Passing the timeout here only checks the heartbeat interval. Configure the
socket timeout in the application. Producer and encoding errors fail the
body stream. On disconnect, reader cancellation or shutdown, the helper
aborts the source signal and calls the iterator's `return()` if available.
Pass the signal to blocking I/O and release resources in `finally`.
`ctx.track` retains the request scope until both the pending read and cleanup
settle, even if the shutdown deadline expires.
