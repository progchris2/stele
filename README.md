# Stele

Stele is a class-based TypeScript HTTP framework for Bun. Route requests to typed controller methods, inject services through constructors and validate inputs with classes. No decorators required.

[English guide](https://progchris2.github.io/stele/) · [Documentation française](https://progchris2.github.io/stele/fr/) · [Changes](CHANGELOG.md)

## Stele Core 1.2.0

[Core 1.2.0](https://github.com/progchris2/stele/releases/tag/core-v1.2.0) adds typed providers, request scopes, per-route body limits and explicit OpenAPI response and security declarations. It includes the `stele` command for component generation, migrations and scheduling. See the [release notes](https://progchris2.github.io/stele/changelog/) and [migration guide](https://progchris2.github.io/stele/migration/).

## Start an API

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

Generate a [hexagonal API](packages/create-stele/README.md#hexagonal-api) with `bunx create-stele@1.3.0 people --template hexagonal --package-manager bun --install`. The starter includes user creation and lookup, ports, adapters and request-scoped providers.

## Follow a request

Open `src/modules/hello/hello.controller.ts` in the generated project. The route group passes the optional path parameter to the controller. The controller delegates to a service. Try editing the greeting in `hello.service.ts` while the server is running.

For a minimal application in a single file, save this as `example.ts` inside the project. Run `bun example.ts` after stopping the other server. A request to `GET /users/42` returns `{"id":"42"}`.

```ts
import { Application, Controller, type HttpContext, RouteGroup, type Router } from "stele-core";

class Users extends Controller {
  show(ctx: HttpContext<"/users/:id">) {
    return { id: ctx.params.id };
  }
}

class Routes extends RouteGroup {
  register(router: Router) {
    router.get("/users/:id", Users, "show");
  }
}

class Api extends Application {
  override readonly groups = [Routes];
}

const app = new Api();
await app.listen();
```

## Learn by running code

[Copyable examples](https://progchris2.github.io/stele/examples/) run in CI against the published core. CI compiles the examples and compares responses with the outputs displayed in both languages.

- [Getting started](docs/getting-started.md) and [CLI options](packages/create-stele/README.md). Add SQL, ORM, MongoDB and View together with `--with orm,mongodb,view`. See the [persistence guide](https://progchris2.github.io/stele/persistence/).
- [Core guide](packages/core/README.md), [API reference](https://progchris2.github.io/stele/api/) and [migration](docs/migration-1.0.md)
- [Stele Database](packages/stele-database/README.md) ([0.1.0 on npm](https://www.npmjs.com/package/stele-database/v/0.1.0)) adds injectable repositories, a typed query builder, SQL transactions and readiness checks.
- [Stele MongoDB](packages/stele-mongodb/README.md) ([0.1.0 on npm](https://www.npmjs.com/package/stele-mongodb/v/0.1.0)) provides typed collections, repositories, transactions and readiness alongside SQL or on its own.
- [Stele ORM](packages/stele-orm/README.md) ([0.1.0 on npm](https://www.npmjs.com/package/stele-orm/v/0.1.0)) provides typed entities, injectable repositories, [batched relation loading](packages/stele-orm/README.md#load-relations), [lifecycle hooks](packages/stele-orm/README.md#entity-lifecycle-hooks) and a [migration CLI](packages/stele-orm/README.md#migration-cli) with database history.
- [Version policy and limits](apps/website/src/content/docs/limits.md) and [security reporting](SECURITY.md)

## Three complete applications

- [Atelier](pilots/atelier/README.md) handles room bookings, conflicts and cancellations with SQLite.
- [Vigie](pilots/vigie/README.md) stores sensor readings in Redis and streams updates to subscribers.
- [Atlas](pilots/atlas/README.md) separates two hotels’ report archives, checks file integrity and serves paginated results or full exports. The [local measurements](docs/atlas-1.1.0.md) cover 10,000 synthetic reports on Core 1.1.0.

Each pilot has its own manifest, lockfile and HTTP tests. Follow the [pilot guide](pilots/README.md) to run them against a local build.

## Check your injection declarations

Core 1.2.0 checks concrete `inject` tuples when TypeScript checks your route registrations. Run `bun run typecheck` to catch incompatible constructor arguments and `bun test` to verify the response. See [injection checks](apps/website/src/content/docs/services.md), [upgrade steps](apps/website/src/content/docs/migration.md) and the [comparison with NestJS and Hono](apps/website/src/content/docs/why-stele.md).

## Build a web application

[Stele View](packages/stele-view/README.md) adds server-rendered Twig pages, Inertia and Web Components. Stop the API on port 4444 before running the notebook example.

```sh
bunx create-stele@1.3.0 notes --template twig --package-manager bun --install
cd notes
bun run dev
```

Open [the notebook](http://127.0.0.1:4444/). For an Inertia app, choose `inertia-vue`, `inertia-react` or `inertia-svelte` in place of `twig`. See the [CLI guide](packages/create-stele/README.md) for all available templates.

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md) to use a local checkout, run the playground, verify archives or propose a change. The [release workflow](docs/publication.md) requires separate npm approval for each package.

MIT · [Core license](packages/core/LICENSE) · [CLI license](packages/create-stele/LICENSE) · [View license](packages/stele-view/LICENSE)
