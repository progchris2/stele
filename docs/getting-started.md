# Build your first Stele application

Install [Bun](https://bun.sh/) 1.4.2 or newer. Run these commands where `demo` does not exist. The module template includes a working route, and the flags skip all prompts.

```bash
bunx create-stele@1.3.0 demo --template module --package-manager bun --install
cd demo
bun run dev
```

The server listens on `127.0.0.1:4444` by default. In a second terminal, run

```bash
curl http://127.0.0.1:4444/hello/Stele
```

Expect `{"message":"Hello, Stele!"}`. Stop the server with Ctrl+C. If the port is busy, use `PORT=4500 bun run dev` and change the URL accordingly.

These examples use [create-stele 1.3.0](https://www.npmjs.com/package/create-stele/v/1.3.0) and [stele-core 1.2.0](https://www.npmjs.com/package/stele-core/v/1.2.0) from npm. The four web templates also use [stele-view 1.0.1](https://www.npmjs.com/package/stele-view/v/1.0.1). The hexagonal template requires `stele-core@^1.2.0` with or without persistence. Other templates use `stele-core@^1.0.1` by default, `stele-core@^1.1.1` with persistence and `stele-view@^1.0.0` with View. Commit `bun.lock` to keep the resolved versions.

To include SQL, the ORM, MongoDB and View, add `--with orm,mongodb,view` to the creation command. The [persistence guide](https://progchris2.github.io/stele/persistence/) also covers existing applications.

Run `bun run typecheck` and `bun test` inside `demo`. Check `/health/live` and `/health/ready` on the same origin.

## Follow one request

1. `src/Application.ts` registers `HelloModule`. Its group in `src/modules/hello/hello.routes.ts` binds `GET /hello/:name?` to `HelloController.greet`.
2. `hello.controller.ts` declares `static readonly inject = [HelloService] as const`. Stele supplies the instance to the constructor. The action reads the optional name from `HttpContext<"/:name?">` and returns a JSON object.
3. Edit `hello.service.ts` to change the greeting. Restart with `bun run dev` to watch for changes. Verify both `/hello` and `/hello/Stele`.

## Public API

Use `import type { Inject } from "stele-core"` and `satisfies Inject<typeof HelloController>` after the `as const` tuple to check the declaration itself. See [constructor injection](../apps/website/src/content/docs/services.md).

| Classes | Purpose |
|---|---|
| `Application`, `Module`, `RouteGroup`, `Router` | Compose a graph of classes. Inside `register`, pass the route path, controller class and method name to the router |
| `Controller`, `HttpContext`, `HttpException` | Handle Web requests and return text, JSON, a Response or a promise. Throw a typed HTTP error for a public problem response |
| `Service`, `ConfigService`, `ServiceOverride` | Inject services by constructor. Acquire resources in `start`, release in `stop`, replace a service with a subclass for tests |
| `Middleware`, `Next`, `Guard`, `Validator` | Wrap the request with `handle(ctx, next)`, await `next.run()` at most once, authorize via `allows`, then validate inputs before the action |
| `Probe`, `QuotaStore` | Supply dependency checks and optionally a shared rate limit backend |
| `InMemoryLoggerAdapter`, `PinoLoggerAdapter` | Select test capture or structured logging |

Application, module, group and route middleware execute in that order. Guards use the same ordering. Built-in health endpoints run independently of business guards. Keep per-request state in `ctx.state` because components are shared within a run.

Use `await app.start()` followed by `app.fetch(new Request(...))` for in-memory tests. Use `await app.listen(0)` and `app.port` for transport behavior. Always await `app.stop()` in a `finally` block.

Use `await app.inspect()` for a route inventory without starting services. The catalogue can generate OpenAPI 3.1.1 using input converters from the registered schemas. It does not infer authorization, response shapes or constraints hidden inside a custom validator.

Read the [core guide](../packages/core/README.md), [changes](../CHANGELOG.md) and [contribution guide](../CONTRIBUTING.md).
