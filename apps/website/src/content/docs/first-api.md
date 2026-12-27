---
title: "Your first API"
description: "Write and run a complete GET endpoint in a single TypeScript file."
---

Start in a Bun project with `stele-core@1.1.1` installed. Create `books.ts` next to `package.json`. This example looks up a book by its identifier and returns a JSON response.

```ts
import { Application, Controller, type HttpContext, HttpException, RouteGroup, type Router } from "stele-core";

class BookController extends Controller {
  show(ctx: HttpContext<"/:id">) {
    const { id } = ctx.params;
    if (id !== "7") {
      throw HttpException.notFound({ code: "BOOK_NOT_FOUND" });
    }
    return { id, title: "The Odyssey" };
  }
}

class BookRoutes extends RouteGroup {
  override readonly prefix = "/books";

  register(router: Router) {
    router.get("/:id", BookController, "show");
  }
}

class Library extends Application {
  override readonly groups = [BookRoutes];
}

const app = new Library();
await app.listen();
```

## Run the server

Stop any server using port 4444. Run `bun books.ts`, then try these requests from another terminal.

```bash
curl -i http://127.0.0.1:4444/books/7
curl -i http://127.0.0.1:4444/books/99
```

The first call returns `{"id":"7","title":"The Odyssey"}`. The second produces a 404 with code `BOOK_NOT_FOUND`. Stele serializes plain objects as JSON. You can also return a Web `Response` to set headers or a different status.

## Follow the request

1. `Library` registers the route group at startup.
2. `BookRoutes` adds the prefix to `/:id`. The controller receives a context typed against the local path.
3. Stele calls `BookController.show` on a shared instance. The action name is checked by TypeScript.
4. An expected failure becomes an HTTP problem document through `HttpException`.

## Next exercise

Add a list action at `/` in the same group. Then move the lookup into a [service](../services/) and cover both responses with an [in-memory test](../testing/). For a long-running process, keep the generated CLI entry point to handle shutdown signals.

## Extract a use case

Move the book lookup into a use case when another entry point needs it. Keep the 404 response in the HTTP adapter. Try the same split in the [task example](../patterns/).
