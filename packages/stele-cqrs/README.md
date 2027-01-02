# stele-cqrs

This private, experimental extension declares commands for writes and queries
for reads. It requires `stele-core@1.3.0`.

```ts
import { Application, OperationHandler } from "stele-core";
import { cqrs, query } from "stele-cqrs";

class Length extends OperationHandler<string, number> {
  async handle(text: string) {
    return text.length;
  }
}

export const length = query({
  name: "text.length",
  parseInput(raw) {
    if (typeof raw !== "string") throw new TypeError("Expected text");
    return raw;
  },
  parseOutput(raw) {
    if (typeof raw !== "number") throw new TypeError("Expected a number");
    return raw;
  },
  handler: Length,
  access: "public",
});

class App extends Application {}
const local = cqrs({ messages: [length] });
const app = new App({ transports: [local.transport] });
await app.start();
try {
  const size = await local.bus.ask(length, "stock"); // 5
} finally {
  await app.stop();
}
```

Use `command` with the same fields for a write. Both parsers must return
synchronously or throw. Supply an `OperationPolicy` class for protected
operations. Access must always be explicit.

Share the original descriptor. Copies have no binding. Each name identifies
one operation across both kinds in a catalogue. A handler class may serve
several distinct names. Use nonempty names without leading or trailing
whitespace. For WebSocket operations, use well-formed Unicode names of at
most 128 UTF-8 bytes.

## Local calls

Create one catalogue per application. `app.start()` enables local calls
without opening a port. Use `local.bus.execute(command, input, options)` to
write and `local.bus.ask(query, input, options)` to read. A second transport
can use `local.binding(message)` to register the same Core operation.
Inject the bus with a Core `Token<CqrsBus>` and `value(token, local.bus)`.

Pass an opaque `credential` for protected operations. Configure
`resolveSession(credential)` on the catalogue to look up an authenticated
session synchronously on each call. Return `{ principal: { tenant, subject },
expiresAtMs }` or `undefined`. Complete external authentication beforehand.
Read identity only from the operation context. Anonymous calls are allowed
only on public operations without a command ID.

Use plain options with `correlationId`, `signal` and an absolute Unix
`deadlineMs` when needed. The earlier of the session expiry and the caller's
deadline applies. Only writes accept `commandId`. Each execution gets its
own ID. The bus never retries or deduplicates commands. Sending the same
command twice can perform the write twice.

Core limits each transport to 64 concurrent operations by default. Change
the local limit with `maxInFlight`. Cancellation ends the caller's wait.
The operation still occupies its slot until cleanup finishes. If shutdown
times out, wait for that work to finish and call `app.stop()` again.
