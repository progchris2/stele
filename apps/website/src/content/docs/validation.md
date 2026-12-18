---
title: "Input validation"
description: "Check and transform request data with a class and Standard Schema V1."
---

Install `bun add zod@4.6.7` to run this example. The validator declares a JSON body. TypeScript infers the transformed result from the second type argument of `HttpContext`.

```ts
import { Controller, type HttpContext, RouteGroup, type Router, Validator } from "stele-core";
import { z } from "zod";

export class MessageInput extends Validator {
  override readonly bodyRequired = true;
  readonly schemas = {
    body: z.strictObject({ text: z.string().trim().min(3).max(120) }),
  };
}

export class MessageController extends Controller {
  preview(ctx: HttpContext<"/messages", MessageInput>) {
    const { text } = ctx.validated.body;
    return { text, length: text.length };
  }
}

export class MessageRoutes extends RouteGroup {
  override readonly prefix = "/api";

  register(router: Router) {
    router.post("/messages", MessageController, "preview", {
      validator: MessageInput,
      docs: {
        summary: "Preview a message without storing it",
        responses: { 200: "Trimmed message", 400: "Invalid input", 415: "Expected JSON" },
      },
    });
  }
}
```

## Try a success and a failure

In the [complete example](../examples/), compare `"  Hello  "` with `"Hi"`. The first call returns `{"text":"Hello","length":5}` after trimming. The second fails before the controller runs.

## Where to validate

Declare at least one of `body`, `params`, `query` and `headers` in `schemas`. Each accepts a Standard Schema V1 implementation. Only `body` reads the request stream. Access the outputs through `ctx.validated` and avoid reading the same stream twice.

## Failure modes

| Input | HTTP result |
| --- | --- |
| Missing body when `bodyRequired` is true | 400 |
| Malformed JSON or failed schema | 400 |
| Request larger than the configured maximum | 413 |
| Non-empty body with unsupported media type | 415 |

Without `bodyRequired` the schema decides how to handle absence. JSON `null` always reaches the schema. The required flag is also reflected in the [OpenAPI document](../openapi/).

## Inspect a 400 response

With `MessageRoutes` registered, send `{"text":"Hi"}` to `POST /api/messages` with `Content-Type: application/json` and `X-Request-ID: demo-400`. The string is shorter than three characters. The controller does not run. Stele returns HTTP 400 with `application/problem+json`. Without the correlation header, expect a generated ID. Branch on the stable `code` field.

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "Request validation failed.",
  "instance": "/api/messages",
  "code": "VALIDATION_ERROR",
  "requestId": "demo-400"
}
```
