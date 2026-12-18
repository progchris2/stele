---
title: "Services and injection"
description: "Share a service across components and close its resources safely."
---

A service is a class extending `Service`. To inject it, list its constructor in `static readonly inject` on the receiving class. Match that list to the constructor parameters in the same order. See the [complete user lookup](../examples/).

```ts
import { Controller, type HttpContext, HttpException, RouteGroup, type Router, Service } from "stele-core";

export class Users extends Service {
  find(id: string) {
    if (id === "1") return { id: 1, name: "Ada Lovelace" };
    if (id === "2") return { id: 2, name: "Grace Hopper" };
    throw HttpException.notFound({ code: "USER_NOT_FOUND" });
  }
}

export class UserController extends Controller {
  static readonly inject = [Users] as const;

  constructor(private readonly users: Users) {
    super();
  }

  show(ctx: HttpContext<"/:id">) {
    return this.users.find(ctx.params.id);
  }
}

export class UserRoutes extends RouteGroup {
  override readonly prefix = "/api/users";

  register(router: Router) {
    router.get("/:id", UserController, "show", {
      docs: { summary: "Look up a user", responses: { 200: "User", 404: "Unknown user" } },
    });
  }
}
```

## How resolution works

Register `UserRoutes` in the `groups` of an application or module. Stele constructs the controller and resolves `Users` on demand while compiling the route. No container lookup or manual service registration is needed for injected dependencies. Put a class in `services` to start it even when nothing injects it.

Each class resolves to a shared instance for that application start. A service can inject another service. Cycles, missing required arguments and non-service dependencies fail startup. Stele cannot infer the semantic order of your parameters.

## Resource ownership

Open sockets and pools in `override async start()`. Release them in `override async stop()`, including after a partially successful start. Constructors also run during inspection. Keep them free of network and filesystem side effects.

## Check the order of injected services

**Published version 1.0.1.** If the constructor expects a clock followed by a directory, swapping two valid services can pass type checking and startup. The first call to a missing method can return 500. Exercise the action with [an in-memory test](../testing/).

**1.1.0 candidate.** Run `tsc --noEmit` in strict mode. With concrete classes and `as const`, route registration checks the controller and its declared dependencies, including nested services and route-level guards, middleware and validators. Missing required entries, extra tuple entries and incompatible types fail compilation. For multiple dependencies preserve the tuple with `as const`.

To check a declaration even outside a route, import `type Inject` from `stele-core` and write `static readonly inject = [Clock, Directory] as const satisfies Inject<typeof Accounts>;` in the `Accounts` class. This form requires the candidate. Keep the arguments in constructor order.

Bun erases parameter types at runtime. TypeScript also treats structurally identical services as interchangeable. Give each a distinct private field if they must remain separate. Avoid `any` and premature widening to `Component<T>`. Startup still checks service classes, missing slots and dependency cycles.

## Replace a dependency in tests

Extend the original service, override the method and pass `new ServiceOverride(Users, FakeUsers)` in `overrides`. Both classes resolve to the replacement. Only one override per target is allowed. See [testing](../testing/) for a complete example.

## Startup pitfalls

Omitting `Users` from the controller above leaves a required constructor parameter unresolved. Starting the registered application then fails with `UserController: declare constructor dependencies in static inject`. A successful startup alone cannot prove that the correct service was supplied. Exercise a request that uses it. Store user-specific values in `ctx.state`, since concurrent requests share the same controller.
