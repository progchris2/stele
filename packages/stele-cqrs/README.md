# stele-cqrs

Use commands for writes and queries for reads. The bus runs in the caller's
process. Install the private `stele-cqrs@0.1.0` archive alongside
`stele-core@1.3.0` from the same checkout. No other extension is required.

### Run a local counter

Save this as `counter.ts` and run `bun run counter.ts`. A local tool or worker
can call the bus between `app.start()` and `app.stop()` without a CLI generator
or a listening socket. Here a worker increments a public counter. Only the
authenticated worker can write. An in-memory HTTP request reads the value
through a controller with the same bus injected.

```ts
import assert from "node:assert/strict";
import {
  Application, Controller, OperationHandler, OperationPolicy, RouteGroup,
  Token, value, type OperationContext, type Router,
} from "stele-core";
import { command, cqrs, query, type CqrsBus } from "stele-cqrs";

let count = 0;
class Increment extends OperationHandler<null, number> {
  async handle() { return ++count; }
}
class Read extends OperationHandler<null, number> {
  async handle() { return count; }
}
class WorkerOnly extends OperationPolicy<null> {
  async allows(_input: null, ctx: OperationContext) {
    return ctx.principal?.tenant === "shop" && ctx.principal.subject === "worker";
  }
}

const counter = {
  parseInput(raw: unknown) {
    if (raw !== null) throw new TypeError("Expected null");
    return raw;
  },
  parseOutput(raw: unknown) {
    if (typeof raw !== "number") throw new TypeError("Expected a number");
    return raw;
  },
};
const increment = command({
  ...counter, name: "counter.increment", handler: Increment, access: WorkerOnly,
});
const read = query({
  ...counter, name: "counter.read", handler: Read, access: "public",
});

// Stand-in for a session created by the server after authentication.
const credential = crypto.randomUUID();
const session = {
  principal: { tenant: "shop", subject: "worker" },
  expiresAtMs: Date.now() + 60_000,
};
const shop = cqrs({
  messages: [increment, read],
  resolveSession: (key) => key === credential ? session : undefined,
});
const Inventory = new Token<CqrsBus>("Inventory");
class Show extends Controller {
  static readonly inject = [Inventory] as const;
  constructor(private readonly bus: CqrsBus) { super(); }
  async show() {
    return new Response(String(await this.bus.ask(read, null)));
  }
}
class Routes extends RouteGroup {
  register(router: Router) { router.get("/count", Show, "show"); }
}
class CounterApp extends Application {
  override readonly groups = [Routes];
  override readonly providers = [value(Inventory, shop.bus)];
}

const app = new CounterApp({ transports: [shop.transport] });
await app.start();
try {
  assert.equal(app.port, undefined);
  await assert.rejects(shop.bus.execute(increment, null), { code: "denied" });
  await shop.bus.execute(increment, null, { credential });
  const response = await app.fetch(new Request("http://local/count"));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "1");
} finally {
  await app.stop();
}
```

Both parsers must return synchronously or throw. Declare `access: "public"`
or supply an `OperationPolicy` class. Core checks the parsed input and
the operation context in the same dependency scope as the handler.

Share the original descriptor. Copies have no binding. Each name identifies
one operation across both kinds in a catalogue. A handler class may serve
several distinct names. Use nonempty names without leading or trailing
whitespace. For WebSocket operations, use well-formed Unicode names of at
most 128 UTF-8 bytes.

## Local calls

Create one catalogue per application. Use `shop.bus.execute(command, input,
options)` to write and `shop.bus.ask(query, input, options)` to read. A second
transport can use `shop.binding(message)` to register the same Core operation.
The catalogue itself adds no HTTP routes.

Pass an opaque `credential` for protected operations. Configure
`resolveSession(credential)` on the catalogue to look up an authenticated
session synchronously on each call. Return `{ principal: { tenant, subject },
expiresAtMs }` or `undefined`. Complete external authentication beforehand.
Read identity only from the operation context. Never trust a tenant, subject
or role in the payload. Anonymous calls are allowed
only on public operations without a command ID.

Use plain options with `correlationId`, `signal` and an absolute Unix
`deadlineMs` when needed. The earlier of the session expiry and the caller's
deadline applies. Only writes accept `commandId`. Each execution gets its
own ID. The bus never retries or deduplicates commands. Even with the same
`commandId`, sending the same command twice can perform the write twice.

## Errors and limits

Handle failures by `OperationError.code` from Core.

| Code | Meaning |
| --- | --- |
| `invalid` | Unregistered descriptor, wrong message kind, invalid options or invalid input |
| `denied` | Missing or invalid session, or policy refusal |
| `overloaded` | All slots on this transport are occupied |
| `unavailable` | The bus has not started or is shutting down |
| `cancelled` | The call was aborted or its deadline elapsed |
| `internal` | Handler, cleanup or output validation failed |

Core limits each transport to 64 concurrent operations by default. Change
the local limit with `maxInFlight` on `cqrs()`. Other transports have their
own limits. Cancellation ends the caller's wait.
The operation still occupies its slot until cleanup finishes. If shutdown
times out, wait for that work to finish and call `app.stop()` again.
Cancellation and output errors do not roll back writes.
