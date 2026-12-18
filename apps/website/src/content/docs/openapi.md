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

```ts
import { Application, Controller, RouteGroup, Router } from "stele-core";

class Books extends Controller {
  list() { return []; }
}
class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/books", Books, "list", {
      docs: { summary: "List books", tags: ["Library"], responses: { 200: "Book list" } },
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
- Declare response shapes and authentication requirements separately when consumers need them. Stele does not infer them from code.

## Serve a document

Stele leaves publication to the application. The [playground contract](/api/openapi.json) describes the three live examples. The [implementation](https://github.com/progchris2/stele/blob/develop/apps/playground/src/application.ts) builds that document once when the service starts.
