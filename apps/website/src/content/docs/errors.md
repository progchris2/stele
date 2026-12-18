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

A client receives `application/problem+json`. Check the HTTP status first, then use `code` to choose an action. Show `requestId` in a support report so an operator can find the request. Avoid branching on translated titles.

| Status | Typical action |
| --- | --- |
| 400 or 415 | Fix input or send JSON with the correct content type |
| 403 | Check the origin and access policy |
| 404 | Check the path and identifier |
| 409 | Resolve the conflict before retrying |
| 429 | Respect the retry delay |
| 500 or 503 | Correlate logs and inspect readiness before retrying |

## Trace a real failure

In the [playground](/playground/) select **User**, enter `42` and inspect `USER_NOT_FOUND`. Switch to `1` to recover. Unexpected exceptions become a generic 500. Keep stack traces, secrets and raw database errors out of public details and logs.
