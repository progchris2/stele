---
title: "Migrating Stele applications"
description: "Upgrade to Stele Core 1.1.1 and Stele View 1.0.1 and check constructor injection."
---

Add [persistence](../persistence/) to a new project with `--with`. For an existing application, install only the packages you need. The generator leaves existing files untouched.

## Local 1.2.0 candidate

Use the local archives on a copy of your project and keep the 1.1.1 lockfile for rollback. The hexagonal template in create-stele 1.3.0 and the new Auth, Upload and Redis extensions require Core 1.2.0. Core still supplies the `stele` binary. The standalone package is planned as `@progchris/stele-cli`.

For streaming, disable `transport.bufferRequestBody`, configure the server ceiling and set `maxBodyBytes` on the intended route. The default is 16 KiB or the server ceiling if lower. Match `securitySchemes` to guard class names. If one guard is mapped, map every guard on that route. All are required.

Before enabling distributed scheduling, back up and rename any application table named `stele_cleanup_schedule`. Review the proposed migration. Rolling back application code does not restore data.

## Application providers in the next Core release

Existing `Service` classes, `static inject` and `ServiceOverride` continue to work. If your application already uses a custom field called `providers`, rename it before upgrading. To move one use case at a time, declare its dependencies in [Application.providers](../services/) and inject the plain class into your controller. Run your type checks and call `app.inspect()` to verify the wiring. Core 1.1.1 does not include these helpers.

Singletons remain the default. Injecting `HttpContext` or a request-scoped dependency moves consumers into the request automatically. Use `ctx.track` for asynchronous stream producers.

### Generate components in an existing project

The next Core release includes [the stele command](../cli/). Run `bun run stele co Book --dry-run` from the project root. Without `stele.config.ts`, the CLI looks for `src/Application.ts`, then detects a hexagonal project from `src/bootstrap/providers.ts` or a modular one from `src/modules`. Otherwise it uses the base layout. Set persistence explicitly to generate a repository beyond in-memory storage. For `--register`, install TypeScript in the project and preview the changes before writing.

For [resource generation](../cli/), set `drivers` to the explicitly selected backends in `stele.config.ts`, for example `["orm", "database", "mongodb"]`. Older projects may have only the ORM's implicit SQL dependency. Add `database` explicitly to request both adapters. The protected `Application.providerConfig` getter exposes the supplied configuration to generated provider lists. Rename a custom member with that name before upgrading.

## Upgrade from Core 1.0.1 or 1.1.0 to 1.1.1

Commit `package.json` and `bun.lock`, then run `bun add --exact stele-core@1.1.1`. If the project already uses View, also run `bun add --exact stele-view@1.0.1`. Use `bunx create-stele@1.2.0` for new projects.

Core 1.1.0 introduced stricter injection checks. When upgrading from 1.0.1, follow these steps.

1. Preserve every multi-service list as a tuple, for example `static readonly inject = [Clock, Directory] as const;`.
2. Run `bun run typecheck`. If a route fails, compare each constructor parameter with the service at the same position, including nested dependencies. Use [Inject](../services/) to check declarations outside the route.
3. Exercise the routes with `bun test` for an API or `bun run test` for a web template. Verify scoped guards, service replacements and classes with identical shapes. Keep the previous manifest and lockfile for rollback.

Compare client latency separately from internal metrics. Private JSON and empty results finish their internal timing when Stele hands them to Bun. Stream producers still need explicit tracking.

## From 1.0.0

Commit your working lockfile first. Replace the old scoped or file dependency in `package.json` with `"stele-core": "1.1.1"`. Change imports, re-exports, test aliases and mocks to `stele-core`. All public classes are imported from this root. Update the CLI separately for future projects.

```bash
bun install
bun run typecheck
bun test
bun install --frozen-lockfile
```

Review the dependency and lockfile diff. Verify a business request and both health endpoints. If the upgrade fails, restore the previous manifest, source and lockfile together, then reinstall with the frozen lockfile.

## From 0.2

- Set `HOST` explicitly for services reached outside loopback. Review the [deployment guide](../deployment/).
- Move arrow properties on components to prototype methods. Remove resource acquisition from constructors.
- Check route names, repeated parameters, navigation segments and the 128-segment limit.
- Each validator needs at least one Standard Schema. Remove a redundant validator or declare its schema and decide whether the body is required.
- Add `inspect.ts` and its scripts from a fresh CLI project if you want [OpenAPI](../openapi/) support. Compare the exported paths before rolling out.

## From 0.1

First replace YAML declarations and free handlers with `Application`, `Module`, `RouteGroup` and `Controller` classes. Replace direct container lookups with constructor injection. Migrate private subpath imports and use `app.fetch` in tests. Follow [Your first API](../first-api/) for a small working target.
