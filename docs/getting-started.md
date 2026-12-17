# Build your first Stele application

Use Bun 1.4.2 or newer. These steps start from the repository root and use local packages. They work before public registry publication.

```sh
bun install --frozen-lockfile
bun run packages/create-stele/bin/create-stele.ts demo --template module --package-manager bun --no-install
cd demo
bun pm pkg set "dependencies.@stele/core=file:../packages/core"
bun install
bun run typecheck
bun test
bun run routes
bun run openapi > openapi.json
HOST=127.0.0.1 bun run main.ts
```

Open another terminal and run `curl http://127.0.0.1:4444/hello/Stele`. Expect `{"message":"Hello, Stele!"}`. Check `/health/live` and `/health/ready` on the same origin. Press Ctrl+C to drain the application.

## Follow one request

1. `src/Application.ts` registers `HelloModule`. Its group in `src/modules/hello/hello.routes.ts` binds `GET /hello/:name?` to `HelloController.greet`.
2. `hello.controller.ts` declares `static readonly inject = [HelloService] as const`. Stele supplies the instance to the constructor. The action reads the optional name from `HttpContext<"/:name?">` and returns a JSON object.
3. Edit `hello.service.ts` to change the greeting. Restart with `bun run dev` to watch for changes. Verify both `/hello` and `/hello/Stele`.

## Public API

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

Read the [full API guide in French](../packages/core/README.md), [changes](../CHANGELOG.md) and [contribution guide](../CONTRIBUTING.md).
