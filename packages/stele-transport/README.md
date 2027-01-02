# stele-transport

This optional, private package provides in-memory test adapters for Bun 1.4.2. Use the workspace or install local archives of both this package and the matching `stele-core` 1.3.0 candidate. The exact peer version alone cannot establish compatibility with a published build. HTTP applications can use Core alone. The private `stele-websocket`, `stele-tcp` and `stele-udp` adapters use this package for network traffic. None persists command outcomes.

`defineTransport` from `stele-transport` validates and copies a declaration. Core validates the registered operations, dependencies, extension compatibility and endpoint conflicts when compiling the application.

## Test clients

### Reserve a seat in memory

Both clients use the same booking service. The second reservation returns `false` because the first call took the seat. Every message runs the policy again.

```ts
import assert from "node:assert/strict";
import {
  Application, operation, OperationHandler, OperationPolicy, Service,
  type OperationContext,
} from "stele-core";
import { sessionHarness, unaryHarness } from "stele-transport/testing";

class Bookings extends Service {
  readonly seats = new Set<string>();
}

class Member extends OperationPolicy<string> {
  async allows(_seat: string, ctx: OperationContext) {
    return ctx.principal?.tenant === "theatre" && ctx.principal.subject === "alex";
  }
}

class Reserve extends OperationHandler<string, boolean> {
  static readonly inject = [Bookings] as const;
  constructor(private readonly bookings: Bookings) {
    super();
  }
  async handle(seat: string) {
    if (this.bookings.seats.has(seat)) return false;
    this.bookings.seats.add(seat);
    return true;
  }
}

const reserve = operation({
  name: "reserve",
  access: Member,
  handler: Reserve,
  parse(raw: unknown) {
    if (typeof raw !== "string" || !/^[A-Z][1-9]$/.test(raw))
      throw new TypeError("Invalid seat");
    return raw;
  },
});
const options = {
  operation: reserve,
  principal: { tenant: "theatre", subject: "alex" },
  parseResponse(raw: unknown) {
    if (typeof raw !== "boolean") throw new TypeError("Invalid reply");
    return raw;
  },
};
const unary = unaryHarness({ name: "counter", ...options });
const sessions = sessionHarness({ name: "kiosk", ...options });
class Theatre extends Application {}
const app = new Theatre({ transports: [unary.definition, sessions.definition] });

await app.start();
try {
  assert.equal(await unary.client.call("B4"), true);
  const session = sessions.client.connect();
  try {
    assert.equal(await session.send("B4"), false);
  } finally {
    await session.close();
  }
} finally {
  await app.stop();
}
```

### Test a stream

Pass a `streamOperation` binding to `streamHarness` and register its definition on your application. This example exposes a public stream. For protected data, set `access: { open: OpenPolicy, message: MessagePolicy }` and supply a trusted `principal` when constructing the harness. Core checks both policies just as it would on a network call.

```ts
import assert from "node:assert/strict";
import {
  Application, StreamHandler, streamOperation, type OperationStream,
} from "stele-core";
import { streamHarness } from "stele-transport/testing";

function text(value: unknown) {
  if (typeof value !== "string") throw new TypeError("Expected text");
  return value;
}
class Uppercase extends StreamHandler<string, string> {
  async handle(call: OperationStream<string, string>) {
    for await (const line of call.input) await call.send(line.toUpperCase());
  }
}
const lines = streamHarness({
  name: "local",
  operation: streamOperation({
    name: "uppercase", handler: Uppercase, parse: text, access: "public",
  }),
  parseResponse: text,
});
class App extends Application {}
const app = new App({ transports: [lines.definition] });
await app.start();
try {
  const replies: string[] = [];
  await lines.client.call({
    input: (async function* () { yield "a"; yield "b"; })(),
    async send(line) { replies.push(line); },
  });
  assert.deepEqual(replies, ["A", "B"]);
} finally {
  await app.stop();
}
```

The source is an async iterable. Each output passes through `parseResponse` before the harness awaits your writer. One scope spans all messages, the final write and producer cleanup. A later refusal rejects the call and leaves earlier outputs intact. A host without `dispatchStream` rejects a stream harness at opening. Existing unary and session clients still work on that host.

### Input, identity and limits

Core takes a snapshot of Bun-serializable input before parsing. Use data that works without custom prototypes. Uncloneable data and parser failures produce an `OperationError` with code `invalid`. All clients validate replies with your `parseResponse` function.

Set a trusted test principal when constructing the harness. A caller cannot supply one in call options. Ignore identity claims in the payload. Every operation requires an `OperationPolicy` or explicit `access: "public"`. Protected calls without a principal and policies that reject or throw produce `denied`. Core omits internal causes and stack traces from operation errors. Keep payloads, credentials and identities out of logs and transport names.

`call` and `send` accept `correlationId`, `commandId`, `deadlineMs` (absolute Unix milliseconds) and `signal` as options. A command ID requires a principal even for a public operation. The command identity is `[tenant, subject, operation, commandId]` across transports. Core propagates it without storing results, deduplicating calls or retrying. Each attempt gets its own execution ID.

Each adapter defaults to 64 concurrent operations. To change the limit, register `defineTransport({ ...unary.definition, maxInFlight: 8 })` in place of `unary.definition`. Excess calls fail with `overloaded` immediately. Cancellation can reject the caller with `cancelled` while the handler continues. Its slot stays occupied through cleanup.

### Sessions and shutdown

`start()` opens no sockets. Use `listen(0)` to run the same clients alongside HTTP. A session belongs to one application run. Each send gets a fresh operation scope. Closing the session prevents further sends. Reconnect after a restart, since an old session returns `unavailable`. Stop the application before reusing a harness in another application.

When a required listener reports a fatal failure, Core withdraws all traffic and starts shutdown. If `stop()` rejects with work still pending, check `app.hasPendingWork()`, let the work settle and await `app.stop()` again before restarting. Shared services remain available to unfinished operations. A deadline cannot force a handler that ignores cancellation to finish.
