# Stele changelog

## 2026-12-19 · create-stele 1.2.0

- [Published on npm](https://www.npmjs.com/package/create-stele/v/1.2.0) from the [CLI release](https://github.com/progchris2/stele/releases/tag/create-stele-v1.2.0).

- Choose [optional packages](packages/create-stele/README.md#optional-packages-in-120) interactively or with `--with orm,mongodb,view`. SQL and MongoDB can coexist. ORM includes Database. The API templates can use View without adding frontend tooling.
- Generate connection examples and setup instructions only for selected packages. Existing complete commands stay non-interactive. Before tagging the CLI, the release workflow tests separate SQL, ORM and MongoDB projects and a combined project with View against the public npm registry.

## 2026-12-19 · stele-mongodb 0.1.0

- [Published on npm](https://www.npmjs.com/package/stele-mongodb/v/0.1.0) from the [first MongoDB release](https://github.com/progchris2/stele/releases/tag/stele-mongodb-v0.1.0). Install with `bun add stele-core@^1.1.1 stele-mongodb@0.1.0`.

- Add an optional [MongoDB package](packages/stele-mongodb/README.md) with its own driver, injectable service, readiness probe, typed collections and CRUD repositories. Transactions propagate across repositories using the same service.

## 2026-12-19 · stele-orm 0.1.0

- [Published on npm](https://www.npmjs.com/package/stele-orm/v/0.1.0) from the [first ORM release](https://github.com/progchris2/stele/releases/tag/stele-orm-v0.1.0).

- Install the [ORM and migration CLI](packages/stele-orm/README.md#installation) with `stele-core@^1.1.1` and `stele-database@^0.1.0` from npm. The release check runs the installed ORM against both peers using SQLite.
- Match batched MySQL text relations with the target column's collation. Equivalent keys share hydrated instances across batches. Multi-key text lookups use MySQL 8.0.19+.
- [Index foreign keys and individual columns](packages/stele-orm/README.md#relation-indexes) with `.references()` and `.index()`. Review index changes on existing tables before applying the generated up and down SQL.

- Generate canonical UTC timestamps on SQLite and [flag older defaults for review](packages/stele-orm/README.md#upgrade-an-earlier-sqlite-candidate). Execute complete SQLite migration scripts atomically and report historical foreign key violations during status checks.
- Reject defaults and mapped writes outside the signed `INTEGER` range on PostgreSQL and MySQL.

- Use the [`stele-orm` CLI](packages/stele-orm/README.md#migration-cli) to generate, inspect, apply and revert migrations. The reserved `stele_migrations` table tracks versions and file checksums. Rollbacks require `--yes`.

- [Generate SQL migrations offline](packages/stele-orm/README.md#generate-sql-migrations) for SQLite, PostgreSQL and MySQL. Compare against a versioned JSON snapshot, review both SQL directions and complete risky changes by hand. Only explicit `.references()` declarations create foreign keys.

- Declare typed [entity lifecycle hooks](packages/stele-orm/README.md#entity-lifecycle-hooks) with `static readonly hooks`. Write hooks share the active transaction. Read hooks run after requested relations load, children first.

- [Load relations](packages/stele-orm/README.md#load-relations) with `hasMany`, `hasOne` and `belongsTo`. Pass nested paths to repository reads or call `load` on existing entities. Shared paths and grouped key lookups avoid a query per parent.

- Read, paginate and persist entities through [`EntityRepository`](packages/stele-orm/README.md#entity-repositories). Writes return hydrated instances with database defaults. Saving a tracked instance updates only changed columns.

- [Map SQL rows to entity instances](packages/stele-orm/README.md#map-rows-and-entities) and convert typed fields back to database values with `EntityMapper`. Handle renamed columns, nullable fields, numeric and boolean encodings and UTC timestamps on SQLite, PostgreSQL and MySQL.

- Add [static entity definitions](packages/stele-orm/README.md) with typed columns, lazy `hasMany` declarations and immutable metadata. Inspection requires no database connection and leaves existing schemas unchanged.

## 2026-12-19 · stele-database 0.1.0

- [Published on npm](https://www.npmjs.com/package/stele-database/v/0.1.0) from the [first SQL release](https://github.com/progchris2/stele/releases/tag/stele-database-v0.1.0). Install with `bun add stele-core@^1.1.1 stele-database@0.1.0`.

- Enable and verify SQLite foreign keys before the first statement or transaction on each connection. [Review existing data](packages/stele-database/README.md#migration-and-tests) before upgrading.

- Retrieve a single inserted row with `insertReturning` or `createReturning`. Use `withTransaction` to join a caller's transaction or start one.

- Inject a [generic repository](packages/stele-database/README.md#repositories) for typed reads and writes, pagination and custom queries. Repositories share the current transaction and support a single configurable primary key.
- Build typed queries on the service or transaction with `table<Row>()`. Reuse filters, join tables, paginate and aggregate results, and run parameterized writes. Updates and deletes require a filter.
- Add an optional workspace package for SQLite, PostgreSQL and MySQL. [Stele Database](packages/stele-database/README.md) provides a replaceable adapter, parameterized queries, transactions shared across injected services and a readiness probe. Existing applications require no migration.

## 2026-12-18 · stele-core 1.1.1, stele-view 1.0.1 and create-stele 1.1.1

- Automate the npm review request for each selected GitHub release. GitHub Actions verifies the archive and submits it using a separate OIDC trusted publisher for each package. Maintainers still approve each version on npm with 2FA.
- These patch releases change the delivery process only. Application APIs, templates and dependency ranges remain unchanged.

## stele-core 1.1.0

- Strict TypeScript checks concrete injection tuples when binding routes, including nested services and route-level middleware, guards and validators. Use `as const` for multiple dependencies. Use `satisfies Inject<typeof MyClass>` at the declaration to check classes outside a route. See [migration notes](apps/website/src/content/docs/migration.md).
- Reject sparse injection arrays at startup. Runtime checks cannot recover erased types or distinguish structurally identical services.
- Hand private JSON and empty controller results directly to Bun. Their request metrics end at handoff. Native responses, middleware results and streams retain the existing producer and shutdown tracking. Reduce per-request work in routing, body admission and metrics.
- Align the npm quickstart and the three READMEs. The bilingual guides include tested authorization, validation and OpenAPI examples, a shared Redis quota, lifecycle steps and a [version and limits guide](apps/website/src/content/docs/limits.md).
- The [bilingual documentation](apps/README.md) includes a tested registration flow, a framework comparison and [local HTTP measurements](benchmarks/http/README.md).
- Add [Atlas](pilots/atlas/README.md), a standalone pilot for tenant isolation, JSON file integrity and pagination. The [local benchmark](docs/atlas-1.1.0.md) compares full exports with pages of 25, 50 and 100 summaries. Normalize staged file timestamps for repeatable pilot archives.

## stele-view 1.0.0 and create-stele 1.1.0

- Install a single optional `stele-view` package for Twig, Inertia 3, Vite assets, session-backed forms and browser Web Components. The peer dependency stays at `stele-core@^1.0.1`.
- Generate a Twig notebook or an Inertia agenda for Vue, React or Svelte. Existing `base` and `module` applications keep their original dependencies. No migration is required.
- The [view guide](packages/stele-view/README.md) covers supported features, client boundaries and migration from an API-only project.
- Release Stele View before the CLI. Each package retains independent tags, checksums and manual npm approval.

## 1.0.1

| Package | Git tag | Release archive |
| --- | --- | --- |
| `stele-core` | `core-v1.0.1` | `stele-core-1.0.1.tgz` |
| `create-stele` | `create-stele-v1.0.1` | `create-stele-1.0.1.tgz` |

- The framework now uses the unscoped npm name `stele-core`. Update dependencies and imports using the [migration guide](docs/migration-1.0.md). The class-based API is unchanged.
- Both CLI templates generate projects that depend on `stele-core` at `^1.0.1`. Both pilots install the new package from a verified archive.
- Each GitHub release retains its own tag and npm approval. Approve the framework first and verify it is installable before approving the CLI. The staging workflow rejects both pre-migration archives.

## 1.0.0

Stele 1.0.0 pairs a class-based HTTP framework for Bun with a CLI that generates strict TypeScript applications. The local candidate was qualified on 17 December 2026.

| Package | Git tag | Release archive |
| --- | --- | --- |
| Original scoped framework | `core-v1.0.0` | `stele-core-1.0.0.tgz` |
| `create-stele` | `create-stele-v1.0.0` | `create-stele-1.0.0.tgz` |

These GitHub releases are retained for historical reference. The original CLI targets the old scoped package. Do not approve it on npm.

### Framework

- Added cooperative shutdown via `HttpContext.draining`, opt-in `rateLimit.excludeHealth`, explicit `Validator.bodyRequired` in HTTP and OpenAPI, and assignable contexts for partial input schemas.
- Added `Application.inspect()` and OpenAPI 3.1.1 export from registered controller actions. Added support for input conversion through Standard JSON Schema.
- Added constructor injection for `ConfigService` and class-based `ServiceOverride` for isolated tests.
- Added a startup deadline and bounded waits for pending in-memory work and probes. A service stays alive until pending work settles and cleanup can complete.
- Reduced repeated work in optional route matching. Invalid validators and malformed security header configuration now fail during startup.
- Restricted the distribution to application runtime files. The YAML loader and legacy kernel remain in the repository for regression testing.

**Migration required.** The default listener now binds to loopback. Paths and method declarations undergo stricter validation. Consult the [migration guide](docs/migration-1.0.md) before upgrading.

### create-stele

- Generated applications use the original scoped framework at `^1.0.0`, strict TypeScript and loopback by default.
- Added `--help`, `--version`, `bun run routes` and `bun run openapi`.
- Verified scaffolds by installing the actual CLI and core archives in temporary external projects.

### Pilots and qualification

- Group concurrent Atelier reservations in bounded SQLite transactions. Preserve durability, idempotency and individual conflict responses.
- Keep the 400 requests/s per pilot check on release pull requests. Add local Docker stress, endurance and comparison commands for OrbStack.

### Release process

- Require pull requests into `develop` and owner-only promotions from `develop` to `main`. Release only the selected packages after qualification.
- Split CI, performance, GitHub releases and manual npm staging into separate [workflows](docs/publication.md).
- Read package versions from their manifests and identify each pilot’s local core archive by its SHA-256 to prevent stale installs.

## 0.2.0

Introduced the class-based application API, constructor injection, controller actions, typed route groups, middleware, guards, validators and in-memory testing. Removed the public YAML, function-based and container entry points. See the [0.1 migration guide](docs/migration-0.2.0.md).
