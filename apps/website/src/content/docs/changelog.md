---
title: "Release notes"
description: "Releases of Stele Core, View, Database, ORM, MongoDB and create-stele."
---

## December 27, 2026 · create-stele 1.3.0

[create-stele 1.3.0](https://www.npmjs.com/package/create-stele/v/1.3.0) adds the [hexagonal template](../cli/#hexagonal-api). Create and look up users with an in-memory, SQL, ORM or MongoDB repository. Every new project includes `stele.config.ts` and excludes local scheduler state and private cleanup recovery files from Git. Existing projects are unchanged.

## December 27, 2026 · Stele Core 1.2.0

[stele-core 1.2.0](https://www.npmjs.com/package/stele-core/v/1.2.0) is available on npm. Follow the [migration guide](../migration/) to upgrade an existing project. Download the archive and checksums from [core-v1.2.0](https://github.com/progchris2/stele/releases/tag/core-v1.2.0).

- **HTTP** — Set [request size limits](../configuration/) per route and read bounded streams with `ctx.streamBody()`. Large JSON requests need fewer in-memory copies. Strict UTF-8 validation and size checks still apply.
- **Injection** — Supply classes and values using [`Token`, `bind`, `factory` and `value`](../services/). Share an instance at startup or create one per request or injection.
- **HTTP contracts** — Document response schemas and security schemes in [OpenAPI](../openapi/). Configure CORS and customize the error format.
- **Tools** — Core includes the [`stele` command](../cli/) to generate components and resources, simulate migrations and schedule cleanup. It installs [@progchris/stele-cli 0.1.0](https://www.npmjs.com/package/@progchris/stele-cli/v/0.1.0), which uses [stele-migrations 0.1.0](https://www.npmjs.com/package/stele-migrations/v/0.1.0) and [stele-scheduler 0.1.0](https://www.npmjs.com/package/stele-scheduler/v/0.1.0).

## December 19, 2026 · Persistence

[create-stele 1.2.0](https://www.npmjs.com/package/create-stele/v/1.2.0) adds an optional package prompt and `--with`. Choose from [stele-database 0.1.0](https://www.npmjs.com/package/stele-database/v/0.1.0), [stele-orm 0.1.0](https://www.npmjs.com/package/stele-orm/v/0.1.0) and [stele-mongodb 0.1.0](https://www.npmjs.com/package/stele-mongodb/v/0.1.0). The [persistence guide](../persistence/) shows how to combine SQL and MongoDB. View is now optional on API templates.

## December 18, 2026 · Publishing fixes

[stele-core 1.1.1](https://www.npmjs.com/package/stele-core/v/1.1.1), [stele-view 1.0.1](https://www.npmjs.com/package/stele-view/v/1.0.1) and [create-stele 1.1.1](https://www.npmjs.com/package/create-stele/v/1.1.1) are available on npm. GitHub Actions submits each package via OIDC. A maintainer approves each version on npm with two-factor authentication. The APIs, templates and dependency ranges are unchanged from the previous releases.

## Stele Core 1.1.0

The [injection checks](../services/) reject incompatible dependency tuples when registering a route. The new `Inject` type also checks declarations independently. Add `as const` to multi-service lists before upgrading. See [migration steps](../migration/).

The [HTTP comparison](../benchmarks/) compares the pipeline before and after optimization. [Atlas](../examples/#atlas) demonstrates how to keep two hotels’ JSON reports separate and when to paginate a list. See [versions and limits](../limits/) for the compatibility policy.

## Stele View 1.0.0 and create-stele 1.1.0

The [web templates](../view/) add a Twig notebook and Inertia agendas for Vue, React and Svelte. They use the optional `stele-view` package.

## 1.0.1 · Public npm packages

- [stele-core 1.0.1](https://github.com/progchris2/stele/releases/tag/core-v1.0.1) uses the unscoped npm name. Update the dependency and imports. The class API stays the same.
- [create-stele 1.0.1](https://github.com/progchris2/stele/releases/tag/create-stele-v1.0.1) generates both templates with `stele-core@^1.0.1`. Projects already generated retain their existing files.

## 1.0.0 · First stable API

Introduced route inspection, OpenAPI 3.1.1 export, explicit required bodies, cooperative draining and injectable configuration. Loopback became the default listening address. The original CLI pointed to the earlier scoped dependency.

## 0.2.0 · Class-based components

Introduced constructor injection, controller actions, route groups, middleware, guards, validators and in-memory testing. Removed public YAML, function-based and container entry points.

[Full repository history](https://github.com/progchris2/stele/blob/develop/CHANGELOG.md)
