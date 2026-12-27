---
title: "Routes and OpenAPI"
description: "Inspect the application and export an OpenAPI 3.1.1 document without listening on a port."
---

Run these scripts in a generated project. The first lists registered routes. The second writes a machine-readable contract.

```bash
bun run routes
bun run openapi > openapi.json
```

## Describe an operation

Add `docs` to the fourth argument of a route registration. Each response maps a status to a description. To generate a document with your own title and version, use `inspect()` as shown here.

Install Zod with `bun add zod@4.6.7` for this example. `docs.responseSchema` describes the JSON response body. It documents the response without validating it at runtime.

```ts
import { Application, Controller, RouteGroup, type Router } from "stele-core";
import { z } from "zod";

class Books extends Controller {
  list() { return []; }
}
class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/books", Books, "list", {
      docs: {
        summary: "List books", tags: ["Library"], responses: { 200: "Book list" },
        responseSchema: z.array(z.object({ title: z.string() })),
      },
    });
  }
}
class Library extends Application {
  override readonly groups = [Routes];
}

const catalog = await new Library().inspect();
console.log(JSON.stringify(catalog.openApi({ title: "Library", version: "1.0.0" })));
```

## How to read the contract

- Inspect `catalog.routes` for controller names, actions, guards, middleware and validated fields. Inspection constructs components but skips resource startup on a stopped app.
- A Standard JSON Schema input converter can emit inline schemas for the `draft-2020-12` target. Resolve `$ref` and `$dynamicRef` first. Without a converter, look for `x-stele-validation`.
- Optional paths expand into up to 32 variants. A wildcard produces an empty variant and one with `x-stele-wildcard`. Ambiguous forms are rejected.
- Pass `{ securitySchemes }` as the second argument of `catalog.openApi`. Use guard class names as keys. If you map one guard on a route, map all its guards. The resulting operation requires all of them together.

## Serve a document

Download the [example contract](../api/openapi.json). This JSON file is generated from all three route groups at build time. Its paths describe the operations you can run locally.

Stele only exposes a contract when you register a route. In this example a service prepares the document once at startup. The second application instance has identical static routes. Inspection skips service startup, so it never starts a second server or recurses. Use the same route configuration for inspection and serving. Restrict access with a guard if the contract is private.

The test calls `GET /openapi.json` in memory. In a server entry point replace the test after construction with `await app.listen();`.

```ts
import { Application, Controller, InMemoryLoggerAdapter, RouteGroup,
  type Router, Service } from "stele-core";

class Contract extends Service {
  private document?: object;

  override async start() {
    const catalog = await new Api().inspect();
    this.document = catalog.openApi({ title: "Books", version: "1.0.0" });
  }

  read() {
    if (!this.document) throw new Error("Missing contract");
    return this.document;
  }
}

class Library extends Controller {
  static readonly inject = [Contract] as const;
  constructor(private readonly contract: Contract) { super(); }
  books() { return []; }
  specification() { return this.contract.read(); }
}

class LibraryRoutes extends RouteGroup {
  register(router: Router) {
    router.get("/books", Library, "books");
    router.get("/openapi.json", Library, "specification");
  }
}

class Api extends Application {
  override readonly groups = [LibraryRoutes];
}

const app = new Api({ logger: new InMemoryLoggerAdapter() });
await app.start();
try {
  const res = await app.fetch(new Request("http://local/openapi.json"));
  const doc = await res.json() as { openapi: string; paths: Record<string, unknown> };
  if (res.status !== 200 || doc.openapi !== "3.1.1" || !doc.paths["/books"])
    throw new Error("Unexpected contract");
} finally {
  await app.stop();
}
```
