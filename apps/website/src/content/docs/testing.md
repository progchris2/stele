---
title: "Testing an API"
description: "Exercise routes in memory and replace a real dependency with a class."
---

Save the following as `clock.test.ts` and run `bun test clock.test.ts`. A fixed clock makes the assertion independent of wall time.

```ts
import { expect, test } from "bun:test";
import { Application, Controller, RouteGroup, type Router, Service, ServiceOverride } from "stele-core";

class Clock extends Service {
  now() { return Date.now(); }
}
class FixedClock extends Clock {
  override now() { return 42; }
}
class TimeController extends Controller {
  static readonly inject = [Clock] as const;
  constructor(private readonly clock: Clock) { super(); }
  read() { return { now: this.clock.now() }; }
}
class TimeRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/time", TimeController, "read");
  }
}
class Api extends Application {
  override readonly groups = [TimeRoutes];
}

test("GET /time", async () => {
  const app = new Api({ overrides: [new ServiceOverride(Clock, FixedClock)] });
  await app.start();
  try {
    const response = await app.fetch(new Request("http://local/time"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ now: 42 });
  } finally {
    await app.stop();
  }
});
```

## Pick the right test

- `app.inspect()` checks wiring and metadata without running service startup or binding a port.
- `app.start()` followed by `app.fetch(request)` exercises the application, guards and schema validation in memory. Give the request an absolute URL.
- `app.listen(0)` and a real request to `http://127.0.0.1:` plus `app.port` also cover transport, body limits, quota enforcement and metrics.

## Isolate state

Create one app per concurrent test. Place cleanup in `finally`. Stop the app before switching modes. Include a denied request, malformed JSON, an unknown record and a shutdown test alongside the success path. Compare status and stable codes instead of snapshotting generated request IDs.

## Test a use case without HTTP

Start with the business rule. The [task example](../patterns/) also verifies a repository round trip. Exercise real adapters separately, using a disposable database.

```ts
import { expect, test } from "bun:test";

function titleOf(input: { title: string }) {
  const title = input.title.trim();
  if (!title) throw new Error("Missing title");
  return title;
}

test("a task needs a non-empty title", () => {
  expect(titleOf({ title: "  Ship  " })).toBe("Ship");
  expect(() => titleOf({ title: "  " })).toThrow("Missing title");
});
```
