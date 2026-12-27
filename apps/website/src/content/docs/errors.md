---
title: "HTTP errors"
description: "Return a stable error code and trace failures with the request identifier."
---

Throw `HttpException` for a failure that callers can act on. Choose a stable machine-readable code and public text. This controller reports an unknown book.

```ts
import { Controller, HttpException } from "stele-core";

export class Books extends Controller {
  missing() {
    throw new HttpException({
      status: 404,
      code: "BOOK_NOT_FOUND",
      title: "Book not found",
      detail: "No book matches this identifier.",
    });
  }
}
```

## Handle a problem response

By default, a client receives `application/problem+json`. Check the HTTP status first, then use `code` to choose an action. Show `requestId` in a support report so an operator can find the request. Avoid branching on translated titles.

| Status | Typical action |
| --- | --- |
| 400 or 415 | Fix input or send JSON with the correct content type |
| 403 | Check the origin and access policy |
| 404 | Check the path and identifier |
| 409 | Resolve the conflict before retrying |
| 413 | Reduce the body size or check the [server and route limits](../configuration/) |
| 429 | Respect the retry delay |
| 500 or 503 | Correlate logs and inspect readiness before retrying |

## Trace a real failure

In the [user lookup example](../examples/), replace `/api/users/2` with `/api/users/42` to see `USER_NOT_FOUND`. Unexpected exceptions become a generic 500. Keep stack traces, secrets and raw database errors out of public details and logs.

Use `formatError(problem, headers)` in the application options to customize the response. Preserve the status and headers clients rely on. For diagnostics, `onError(error, requestId)` receives the original unexpected error. It skips `HttpException`, and a failure in the hook leaves the 500 response intact.
