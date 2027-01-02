# Migrating to Stele 1.x

The [English migration guide](../apps/website/src/content/docs/migration.md) and [French translation](../apps/website/src/content/docs/fr/migration.md) cover each starting version. Preserve your previous source, lockfile, configuration and deployable artifact before changing dependencies.

## Experimental transport adapters

Existing HTTP, unary and session applications need no changes. Streaming requires matching local builds of Core and the private transport packages. An adapter that declares a stream must check for `host.dispatchStream` at opening and reject startup if the method is absent. Continue using `host.dispatch` for unary bindings. For a stream, register a `StreamHandler`, declare both opening and message policies or explicit public access, and await each write. Request-scoped services live until the whole stream and its cleanup finish.

## Replace legacy extensions

| Earlier API | Stele 1.x |
| --- | --- |
| YAML routes and standalone handler functions | Extend `RouteGroup`. Pass a path, controller class and method name to the router. |
| Public container lookups | Inject services in the constructor and declare `static readonly inject` in the same order. |
| Arrow fields or getters as extension points | Define prototype methods, including `acceptsTraffic()`. Acquire resources in `start()`. |
| Private subpath imports | Import from `stele-core`. Exercise routes through `app.fetch()` or a listening application. |

For a 0.1 application, consult the [historical class migration](migration-0.2.0.md) first.

## Upgrade a 0.2 application

- Use Bun 1.4.2 or newer. The default listener now binds to `127.0.0.1`. Set `HOST` explicitly when exposing a container.
- Limit routes to 128 segments. Use unique parameter names starting with an ASCII letter or underscore followed by letters, digits, hyphens or underscores. Remove navigation segments and fragments.
- Give each validator at least one Standard Schema V1 input or remove the route option. Declare `bodyRequired` for required JSON bodies.
- Remove paths from CORS origins, check security headers and inject `ConfigService` for application settings. Move per-request state off shared instances.
- Check readiness, timeouts, abort handling and stream producer tracking against the [deployment guide](../apps/website/src/content/docs/deployment.md).
- Compare a fresh module template against the project. Copy the optional `inspect.ts`, `routes` and `openapi` scripts if needed. Review the exported API contract before rolling out.

## Upgrade a local 1.0.0 installation

Replace the scoped or file dependency with `stele-core` and update imports, re-exports and test aliases. Install the published version with `bun add --exact stele-core@1.2.0`. Commit the updated lockfile. The CLI has its own version and leaves existing projects intact.

## Upgrade to Core 1.2.0

Follow the [migration guide](https://progchris2.github.io/stele/migration/) for provider names, request size limits and the bundled `stele` command. Keep the checks below when upgrading from a release before 1.1.0.

Preserve injection tuples with `as const`, check the [injection rules](../apps/website/src/content/docs/services.md) and test each action that consumes a dependency. Compare client latency separately from the internal timings for serialized responses. The [migration guide](../apps/website/src/content/docs/migration.md) covers existing API and web projects.

## Verify and roll back

Run `bun install --frozen-lockfile`, `bun run typecheck` and `bun test`. Verify one business request, both health checks, generated routes, OpenAPI and graceful shutdown. On failure, withdraw the new instance, restore the previous source, lockfile, configuration and artifact together, then repeat the checks. Handle data migrations separately.
