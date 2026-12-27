---
title: "Services and injection"
description: "Share a service across components and close its resources safely."
---

A service is a class extending `Service`. To inject it, list its constructor in `static readonly inject` on the receiving class. Match that list to the constructor parameters in the same order. See the [complete user lookup](../examples/).

```ts
import { Controller, type HttpContext, HttpException, type Inject, RouteGroup, type Router, Service } from "stele-core";

export class Users extends Service {
  find(id: string) {
    if (id === "1") return { id: 1, name: "Ada Lovelace" };
    if (id === "2") return { id: 2, name: "Grace Hopper" };
    throw HttpException.notFound({ code: "USER_NOT_FOUND" });
  }
}

export class UserController extends Controller {
  static readonly inject = [Users] as const satisfies Inject<typeof UserController>;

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

## Ports and adapters

Define the port and use case in plain TypeScript. A unit test can supply the adapter directly.

```ts
interface Directory {
  name(id: string): string;
}

class Greet {
  constructor(private readonly users: Directory, private readonly greeting: string) {}
  run(id: string) {
    return this.greeting + ", " + this.users.name(id);
  }
}

const greet = new Greet({ name: () => "Ada" }, "Bonjour");
if (greet.run("1") !== "Bonjour, Ada") throw new Error("Unexpected greeting");
```

**Core 1.2.0 preview.** The example above can run with the published 1.1.1. In the candidate, use the same `Token<Directory>` and `Token<string>` instances at registration and injection. With tokens named `directory` and `greeting`, add `bind(directory, MemoryDirectory)`, `value(greeting, "Bonjour")` and `bind(Greet, Greet, [directory, greeting])` to `Application.providers`. The controller declares `static readonly inject = [Greet] as const`.

Bindings are shared at startup by default. Use `.transient()` for one instance per injection or `.request()` to share an instance inside one request. For example, a greeting factory can read the Accept-Language header from an injected HttpContext. A request dependency makes its consumers request-scoped too. Components used during startup must be independent of the current request.

Keep mutable state local to the request. Pass streaming work to `ctx.track(response, producer)` so that cleanup waits for the producer. See the [complete task example](../patterns/) for a stateless presenter.

## Resource ownership

Open sockets and pools in `override async start()`. Release them in `override async stop()`, including after a partially successful start. Constructors also run during inspection. Keep them free of network and filesystem side effects.

## Check the order of injected services

In Core 1.1.1, `bun run typecheck` checks dependencies at route registration. Strict TypeScript checks the controller, nested services, guards, middleware and validators on that route. Missing required arguments, extra entries or incompatible types fail compilation.

In `UserController` above, `satisfies Inject<typeof UserController>` also checks the declaration itself. This works even for a class used outside routes. Keep `as const` to preserve the type of each position and list services in constructor order.

Bun erases parameter types at runtime. TypeScript also treats structurally identical services as interchangeable. Give each a distinct private field if they must remain separate. Avoid `any` and premature widening to `Component<T>`. Startup still checks service classes, missing slots and dependency cycles.

## Replace a dependency in tests

Extend the original service, override the method and pass `new ServiceOverride(Users, FakeUsers)` in `overrides`. Both classes resolve to the replacement. Only one override per target is allowed. See [testing](../testing/) for a complete example.

## Startup pitfalls

Omitting `Users` from the controller above leaves a required constructor parameter unresolved. TypeScript flags this error. If you run Bun without checking types, startup fails with `UserController: declare constructor dependencies in static inject`. A successful startup alone cannot prove that the correct service was supplied. Exercise a request that uses it. Store user-specific values in `ctx.state`, since concurrent requests share the same controller.
