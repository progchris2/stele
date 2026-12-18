# Stele

Stele is a class-based TypeScript HTTP framework for Bun. Route requests to typed controller methods, inject services through constructors and validate inputs with classes. No decorators required.

[English guide](https://progchris2.github.io/stele/) · [Documentation française](https://progchris2.github.io/stele/fr/) · [Changes](CHANGELOG.md)

## Start an API

Install [Bun](https://bun.sh/) 1.4.2 or newer. Run these commands where `demo` does not exist. The module template includes a working route, and the flags skip all prompts.

```bash
bunx create-stele@1.0.1 demo --template module --package-manager bun --install
cd demo
bun run dev
```

The server listens on `127.0.0.1:4444` by default. In a second terminal, run

```bash
curl http://127.0.0.1:4444/hello/Stele
```

Expect `{"message":"Hello, Stele!"}`. Stop the server with Ctrl+C. If the port is busy, use `PORT=4500 bun run dev` and change the URL accordingly.

The published packages are [create-stele 1.0.1](https://www.npmjs.com/package/create-stele/v/1.0.1) and [stele-core 1.0.1](https://www.npmjs.com/package/stele-core/v/1.0.1). The generator uses `^1.0.1` for the core. To reproduce this edition exactly, run `bun add --exact stele-core@1.0.1` in the generated project and commit `bun.lock`.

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

- [Getting started](docs/getting-started.md) and [CLI options](packages/create-stele/README.md)
- [Core guide](packages/core/README.md), [API reference](https://progchris2.github.io/stele/api/) and [migration](docs/migration-1.0.md)
- [Version policy and limits](apps/website/src/content/docs/limits.md) and [security reporting](SECURITY.md)

## Three complete applications

- [Atelier](pilots/atelier/README.md) handles room bookings, conflicts and cancellations with SQLite.
- [Vigie](pilots/vigie/README.md) stores sensor readings in Redis and streams updates to subscribers.
- [Atlas](pilots/atlas/README.md) separates two hotels’ report archives, checks file integrity and serves paginated results or full exports. The [local measurements](docs/atlas-1.1.0.md) cover 10,000 synthetic reports with the Core 1.1.0 candidate.

Each pilot has its own manifest, lockfile and HTTP tests. Follow the [pilot guide](pilots/README.md) to run them against a local build.

## Core 1.1.0 candidate

The candidate adds [TypeScript injection checks](apps/website/src/content/docs/services.md) and [HTTP optimizations](benchmarks/http/pipeline-1.1.0.md). See the [comparison with NestJS and Hono](apps/website/src/content/docs/why-stele.md) and [upgrade steps](apps/website/src/content/docs/migration.md). The CLI and core have separate releases.

## Stele View 1.0.0 and create-stele 1.1.0 candidates

[Stele View](packages/stele-view/README.md) adds Twig, Inertia and Web Components through one optional package. To try the four new generator templates before npm publication, run `bun install --frozen-lockfile` and `bun run view:verify --keep` from the repository root. Open the directory printed after `Generated projects`. In `demo-twig` or `demo-inertia-vue`, run `bun start` and visit [the local app](http://127.0.0.1:4444/). Stop it before trying another template on the same port.

## Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md) to use a local checkout, run the playground, verify archives or propose a change. The [release workflow](docs/publication.md) requires separate npm approval for each package.

MIT · [Core license](packages/core/LICENSE) · [CLI license](packages/create-stele/LICENSE) · [View license](packages/stele-view/LICENSE)
