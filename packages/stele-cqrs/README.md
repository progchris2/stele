# stele-cqrs

This private, experimental extension declares commands for writes and queries
for reads. It requires `stele-core@1.3.0`.

```ts
import { OperationHandler } from "stele-core";
import { query } from "stele-cqrs";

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
```

Use `command` with the same fields for a write. Both parsers must return
synchronously or throw. Supply an `OperationPolicy` class for protected
operations. Access must always be explicit.

Share the original descriptor. Copies have no binding. Each name identifies
one operation across both kinds in a catalogue. A handler class may serve
several distinct names. Use nonempty names without leading or trailing
whitespace. For WebSocket operations, use well-formed Unicode names of at
most 128 UTF-8 bytes.
