---
title: "Middleware and guards"
description: "Wrap a request, attach response headers and deny access before an action runs."
---

Use a `Middleware` for work around the action and a `Guard` for a yes-or-no decision. This example requires an explicit JSON preference as a simple exercise. A client header is not proof of identity.

```ts
import { Controller, Guard, type HttpContext, Middleware, type Next, RouteGroup, type Router } from "stele-core";

class RequireJson extends Guard {
  allows(ctx: HttpContext) {
    return ctx.headers.get("accept") === "application/json";
  }
}

class Correlation extends Middleware {
  async handle(ctx: HttpContext, next: Next) {
    const response = await next.run();
    response.headers.set("x-correlation-id", ctx.requestId);
    return response;
  }
}

class Status extends Controller {
  read() { return { online: true }; }
}

export class StatusRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/status", Status, "read", {
      middleware: [Correlation], guards: [RequireJson],
    });
  }
}
```

## Request order

1. Middleware enters at application, module, group and route level.
2. Guards run in the same scope order. Returning `false` produces 403.
3. Stele validates inputs, then calls the action.
4. Middleware resumes in reverse order when `next.run()` resolves.

Call `next.run()` once or return a response immediately. For example, a cache hit can skip the remaining chain. For immutable response headers, copy the response before editing them.

## Scope

Move a list into the `middleware` or `guards` property of the module to cover the whole feature. A guard runs before validation, so it cannot depend on the validated body. Keep authorization decisions server-side. Built-in health endpoints bypass the business chain.

## Handle failures

A second `next.run()` throws `next.run() is only allowed once during handle()`. It never repeats the action. An outer middleware can catch a downstream exception. If it escapes the chain, an `HttpException` keeps its public status and problem details. Any other error, including an uncaught double call, becomes a generic 500. Stele does not roll back an action that has already completed.

## Distinguish 401 and 403

This in-memory test uses two fictional identities. Missing or unknown credentials raise `HttpException.unauthorized()` with the default Bearer challenge. Returning `false` denies an identified guest with 403. Only the reader reaches the controller. Replace the test tokens with an injected credential verification service before deploying.

```ts
import { Application, Controller, Guard, type HttpContext, HttpException,
  InMemoryLoggerAdapter, RouteGroup, type Router } from "stele-core";

// Test identities only. In production, use a service that verifies credentials.
class CanRead extends Guard {
  allows(ctx: HttpContext) {
    const auth = ctx.headers.get("authorization");
    if (auth === "Bearer demo-reader") return true;
    if (auth === "Bearer demo-guest") return false;
    throw HttpException.unauthorized();
  }
}

class Reports extends Controller {
  list() { return { reports: [] }; }
}

class ReportRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/reports", Reports, "list", { guards: [CanRead] });
  }
}

class Api extends Application {
  override readonly groups = [ReportRoutes];
}

const app = new Api({ logger: new InMemoryLoggerAdapter("error") });
await app.start();
try {
  for (const [token, expected] of [["", 401], ["demo-guest", 403], ["demo-reader", 200]] as const) {
    const headers = new Headers();
    if (token) headers.set("Authorization", "Bearer " + token);
    const res = await app.fetch(new Request("http://local/reports", { headers }));
    if (res.status !== expected) throw new Error("Unexpected status");
    if (expected === 401 && res.headers.get("WWW-Authenticate") !== "Bearer")
      throw new Error("Missing challenge");
  }
} finally {
  await app.stop();
}
```
