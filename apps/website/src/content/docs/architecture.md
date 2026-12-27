---
title: "Application architecture"
description: "Organize a strict object-oriented application and understand which objects are shared."
---

A Stele application is a tree of **classes**, assembled once per start. Pass a class to a registration and a method name to an action. Avoid callbacks, arrow properties and instances in the registration lists.

## Choose a boundary

| Class | Responsibility in a bookshop |
| --- | --- |
| `Application` | Compose modules, configure transport and own the process lifecycle |
| `Module` | Bundle a feature such as the catalogue |
| `RouteGroup` | Set a prefix, describe routes and attach access rules |
| `Controller` | Translate a request into an operation on a service |
| `Service` | Own business rules, resources or shared clients |

A small application can declare `groups` directly. As it grows, use a module to move a whole feature, including its access rules, into another application.

```ts
import { Application, Controller, Module, RouteGroup, type Router } from "stele-core";

class CatalogueController extends Controller {
  list() {
    return [{ id: "7", title: "The Odyssey" }];
  }
}

class CatalogueRoutes extends RouteGroup {
  override readonly prefix = "/books";
  register(router: Router) {
    router.get("/", CatalogueController, "list");
  }
}

class Catalogue extends Module {
  override readonly groups = [CatalogueRoutes];
}

class Bookshop extends Application {
  override readonly modules = [Catalogue];
}

console.log((await new Bookshop().inspect()).routes);
```

## Request lifetime

Middleware enters from application to module, group and route. Guards, validation and the controller follow. A response travels back through the waiting middleware. The [request context](../routing/) carries parameters and per-request state.

Controllers and services may handle concurrent calls. Never store a current user on `this`. Keep request data in local variables or `ctx.state`. Put resource acquisition in `Service.start()` because even inspection constructs components.

## When registration ends

The router closes after `register` completes. An invalid action, conflicting route or dependency cycle fails startup. Run `bun run routes` in the generated project to inspect the assembled graph before opening a port.

## Hexagonal architecture

Define the operation and its ports in plain TypeScript. Keep HTTP, SQL and document adapters at the edge of the module. The [task example](../patterns/) goes from input DTO to HTTP response. The [hexagonal template](../cli/) generates an application that uses this organization.
