---
title: "Routes and HTTP context"
description: "Declare typed paths, access request data and control responses."
---

Use a group prefix for the shared path. The path passed to `router.get` also goes into `HttpContext` so TypeScript knows the names of the parameters.

```ts
import { Application, Controller, type HttpContext, RouteGroup, type Router } from "stele-core";

class Chapters extends Controller {
  read(ctx: HttpContext<"/:id/:tab?">) {
    return { book: ctx.params.id, tab: ctx.params.tab ?? "summary",
      tags: ctx.query.getAll("tag") };
  }
}

class Books extends RouteGroup {
  override readonly prefix = "/books";
  register(router: Router) {
    router.get("/:id/:tab?", Chapters, "read");
  }
}

class Library extends Application {
  override readonly groups = [Books];
}

console.log((await new Library().inspect()).routes);
```

## Choose a path

| Pattern | Example | Value |
| --- | --- | --- |
| `/:id` | `/7` | `ctx.params.id` is a string |
| `/:id/:tab?` | `/7` | `ctx.params.tab` may be undefined |
| `/files/*rest` | `/files/a/b` | `ctx.params.rest` captures the remaining path |

Parameters stay URL-encoded. Decode once, catch malformed escapes and validate before use. A wildcard belongs at the end. Use unique parameter names, no navigation segments and at most 128 segments. Avoid patterns that differ only by a parameter name.

## Read and write

- `ctx.query` is a `URLSearchParams`. Use `getAll` for repeated keys.
- `ctx.request` is the Web request. Read `ctx.headers`, `ctx.method`, `ctx.pathname` and `ctx.requestId` directly. A body [validator](../validation/) already consumes the JSON stream.
- `ctx.signal` tracks client cancellation. `ctx.draining` signals shutdown. For a streamed response, register the producer with `ctx.track(response, producer)` and stop work on either signal.

## Choose a response

Use `get`, `post`, `put`, `patch`, `delete`, `head` or `options`. A GET can serve HEAD without the body. An action can return an object, string, Web response or a promise. Returning `undefined` produces 204. Use `Response.json(data, { status: 201 })` for a creation response.

## Encoded parameters

With `router.get("/users/:id", Users, "show")`, requesting `/users/John%20Doe` gives `ctx.params.id === "John%20Doe"`. Applying `decodeURIComponent` once gives `"John Doe"`. Treat a malformed escape as a 400. If the identifier must be a single segment, reject decoded slashes too. The [greeting example](../examples/) demonstrates explicit decoding.
