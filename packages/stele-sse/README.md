# stele-sse

Private workspace package for server-sent events on Bun 1.4.2. Use it with
the matching `stele-core` 1.3.0 workspace or local archive.

## Server

### Encode an event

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

### Stream an HTTP response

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

If middleware replaces a downstream response and discards its stream,
call `await response.body?.cancel()` before returning the replacement or
throwing. Otherwise the request can stay active until shutdown, even if
nobody has read the body. When forwarding the same body, leave it open.

## Clients

Use `stele-sse/browser` for native EventSource and `stele-sse/fetch` for Bun.
Both export `subscribe<T>`, `Subscription<T>` and `SubscriptionMetrics`.
Use a same-origin URL with cookie authentication where needed. Keep tokens
out of the URL. The client accepts no custom headers. Validate the session
and authorize each new connection on the server.

### Resume a snapshot

Vigie returns the newest 20 samples first, plus an opaque cursor scoped to
the selected station. Start a subscription with that cursor to include
writes that arrive between the snapshot and the first connection. The
example keeps a local view of the latest temperatures. The Bun version
uses the same options with the import changed to `stele-sse/fetch`.

```ts
import { subscribe, SubscriptionMetrics } from "stele-sse/browser";

export async function watch(origin: URL, signal: AbortSignal) {
  const view: number[] = [];
  const metrics = new SubscriptionMetrics();

  function temperature(value: unknown): number {
    if (typeof value !== "object" || !value || !("temperature" in value) ||
        typeof value.temperature !== "number" || !Number.isFinite(value.temperature))
      throw new TypeError("Invalid reading");
    return value.temperature;
  }

  async function reload(signal: AbortSignal) {
    const url = new URL("/stations/north/snapshot", origin);
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error("Snapshot failed");
    const result: unknown = await response.json();
    if (typeof result !== "object" || !result ||
        !("samples" in result) || !Array.isArray(result.samples) ||
        !("cursor" in result) || typeof result.cursor !== "string" ||
        !/^[A-Za-z0-9_-]+$/.test(result.cursor))
      throw new TypeError("Invalid snapshot");
    signal.throwIfAborted();
    view.splice(0, view.length, ...result.samples.map(temperature));
    return result.cursor;
  }

  const cursor = await reload(signal);
  const stream = subscribe({
    mode: "resume",
    cursor, reload, signal, metrics,
    url(cursor) {
      const url = new URL("/stations/north/events?v=2", origin);
      if (cursor) url.searchParams.set("after", cursor);
      return url;
    },
    events: ["reading"],
    parse: (_name, data) => temperature(JSON.parse(data)),
    onEvent(value) {
      view.unshift(value);
      if (view.length > 20) view.pop();
    },
  });
  return { view, metrics, stream };
}
```

With `mode: "resume"`, omitting the initial cursor starts at the next
event. Each selected data event needs a valid ID. Use printable ASCII
IDs without spaces that survive both an HTTP header and a URL. Never
use a cursor to establish identity or grant access. Parse each selected
event before applying it synchronously. A parse or callback error rejects
`stream.done`. Replay may deliver duplicates, so apply updates idempotently
when that matters to your view.

On `reset` the client closes the old stream and calls `reload(signal)`.
Replace the view before resolving with the new cursor. A failed reload
or two consecutive resets without cursor progress reject `done`.
An `unavailable` event followed by EOF preserves the last confirmed ID.
Control frames must omit `id`. The client reserves `reset`, `unavailable`,
`open` and `error`. The server should emit IDs only for events that
participate in the subscription.

Use `mode: "live"` without `cursor` or `reload` for a feed that can tolerate
missed events. There is no catch-up guarantee. EventSource manages its own
ordinary reconnections and may send its last ID in either mode. A closed
EventSource cannot expose the HTTP status and rejects `done` on terminal
failure. The client only creates a new source after a successful reload.

Bun sends `Last-Event-ID` only for confirmed resume cursors. HTTP 204
finishes normally. Other non-200 statuses and the wrong MIME type reject
`done`. Network failures and EOF retry up to `maxRetries` times (default 3)
without a delivered event. `retryMs` defaults to 3000 ms. A server `retry`
field overrides it, capped at 2,147,483,647 ms. `maxFrameBytes` defaults
to 65,536 bytes per block. An oversized block is terminal.

Call `stream.close()` or abort the signal, then await `stream.done` for
reader and reload cleanup. Repeated closes are safe. Share a metrics
instance across subscriptions to read `metrics.snapshot()`. It reports
active connections, successful resumptions and resets without recording
URLs, station names, IDs or payloads.

### Local qualification

From the repository root with Bun and Node.js, run `bun install --frozen-lockfile`, then install
the matching Chromium headless shell and pull the Redis image used by
the pilot fixtures. Docker must be running.

```sh
(cd packages/stele-sse && bun run playwright install chromium --only-shell)
docker pull redis@sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99
bun run realtime:browser
```

The check installs an isolated Vigie archive. A write between the snapshot
and the first stream must appear in both clients. After disconnecting both
readers, the check inspects their last confirmed IDs and trims the Redis
history past that point. Each reader must reload once on `reset`, resume
with the new cursor and match a fresh snapshot. Vigie retains 500 entries
per station and displays the newest 20 readings.

The same command exercises the private WebSocket reservation example in
both runtimes. WebSocket groups carry live updates only. Use a snapshot
and a replayable source when consumers need to catch up after a gap.
