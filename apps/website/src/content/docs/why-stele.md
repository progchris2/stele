---
title: Why Stele?
description: Choose a framework for a Bun API and map familiar NestJS and Hono patterns to Stele controllers, guards, middleware and tests.
---

Choose Stele if your team wants one way to organize a Bun API. A route names a controller method, the constructor lists its services, and the request context carries validated data. You can trace the flow from a route to a test without interpreting decorators.

If you need to run the same application on an edge runtime, prefer a Web Standards framework such as [Hono](https://hono.dev/docs/). If you already rely on NestJS modules, decorators or RxJS interceptors, weigh the cost of rewriting them. Stele targets Bun and requires class-based components.

## Follow one request

For [POST /users](../examples/#registration), the route declares its guard and validator together. A middleware wraps the request. The guard checks whether signups are open before validation. Only a valid address reaches the controller. A service checks for duplicates and the controller returns 201. Two in-memory tests exercise the success path and three refusals.

## Coming from NestJS

| Task | NestJS | Stele |
| --- | --- | --- |
| Map an endpoint | [Controller decorators](https://docs.nestjs.com/controllers) | A [RouteGroup](../routing/) binds a path to a controller class and method name. |
| Supply services | [Providers](https://docs.nestjs.com/providers) | A [Service](../services/) is resolved through the static `inject` list and reused during the application run. |
| Group features | [Modules](https://docs.nestjs.com/modules) | A [Module](../architecture/) declares groups and services. |
| Authorize access | [Guards](https://docs.nestjs.com/guards) | A [Guard](../middleware/) implements `allows`. A refusal returns 403. |
| Validate or transform input | [Pipes](https://docs.nestjs.com/pipes) | A [Validator](../validation/) declares Standard Schema inputs. Read the result from `ctx.validated`. |
| Run code around an action | [Interceptors](https://docs.nestjs.com/interceptors) | A [Middleware](../middleware/) awaits `next.run()` once and returns a Response. |
| Substitute a service | [Testing utilities](https://docs.nestjs.com/fundamentals/testing) | Use [ServiceOverride](../testing/) with a subclass. |

These mappings describe responsibilities. Stele middleware handles an HTTP response and has no RxJS stream interface. A guard runs before the validator, so it cannot use the validated request body.

## Coming from Hono

With [Hono on Bun](https://hono.dev/docs/getting-started/bun), a route can take a handler directly. Hono also provides [middleware](https://hono.dev/docs/concepts/middleware) and [validation](https://hono.dev/docs/guides/validation). Stele requires named methods on classes. The extra declarations make dependencies and responsibilities visible in a consistent place. For a small endpoint where inline handlers are a priority, Hono is simpler.

## What does TypeScript catch?

A typed path constrains the parameter names available on the context. In 1.0.1, test the order of the injected services yourself. The [1.1.0 candidate](../services/) checks concrete injection tuples when you type-check the project. Run the tests as well, especially for services with the same shape.

See the [local comparison and its limits](../benchmarks/) before choosing on throughput alone.
