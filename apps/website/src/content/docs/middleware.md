---
title: "Middleware and guards"
description: "Wrap a request, attach response headers and deny access before an action runs."
---

Use a `Middleware` for work around the action and a `Guard` for a yes-or-no decision. This example requires an explicit JSON preference as a simple exercise. A client header is not proof of identity.

```ts
import { Controller, Guard, HttpContext, Middleware, Next, RouteGroup, Router } from "stele-core";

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
