# Stele changelog

## Unreleased · create-stele 1.4.0

- create-stele 1.4.0 generates a single configuration file for ORM projects and selects stele-core ^1.3.0 and stele-orm ^0.2.0. Other templates keep their existing dependency ranges.
- The hexagonal starter runs only the initial ORM migration on first startup. Apply later migrations explicitly with `bun run stele migration:up --persistence orm`.

## Unreleased · optional packages

- The private [stele-cqrs 0.1.0](packages/stele-cqrs/README.md) package adds an injectable local bus for typed commands and queries. Use the matching stele-core 1.3.0 archive from the same checkout. HTTP applications need no new dependency. Repeated commands can perform the same write twice.
- Core adds `streamOperation` and optional `TransportHost.dispatchStream`. One injection scope covers the whole stream, including cleanup. The private `stele-transport/testing` entry point adds `streamHarness`. Existing unary adapters need no changes.
- The private `stele-grpc` 0.1.0 package supports all four native gRPC call types. The generated Inventory client can reserve stock, watch changes, count a stream of lines and exchange queries and replies concurrently. Closing the send side leaves replies readable. Cancellation stops both directions. Install matching local Core and transport archives. Existing HTTP applications need no migration or RPC dependency.
- The private `stele-udp` 0.1.0 experiment adds a bounded loopback listener and a typed, one-way Bun client for independent measurements. Existing applications need no migration or TCP dependency.
- The private `stele-tcp` 0.1.0 experiment adds framed calls and a typed Bun client. Core exposes optional transport admission and network session metrics. Existing adapters need no migration. Use matching local archives from the same checkout.
- stele-auth 0.1.0 checks Bearer tokens against rotating JWKS and requires expiration. Configure the issuer and audience for your API.
- stele-upload 0.1.0 handles bounded multipart uploads and removes temporary files after request failures. stele-redis 0.1.0 shares fixed-window quotas.

## January 1, 2027 · Unified ORM configuration

- stele-core 1.3.0 exposes the typed `orm` block in `stele.config.ts` through `stele-core/cli`.
- stele-migrations 0.2.0 and @progchris/stele-cli 0.2.0 use that block for registration, generation, review and execution. Existing projects can keep `stele-orm.config.ts`.
- stele-orm 0.2.0 reads inline settings by default and still accepts a standalone configuration or an explicit `--config` path.
- stele-orm 0.2.0 reserves stele_cleanup_schedule for new mappings. Historical snapshots remain readable. Review any existing table of that name and rename it before enabling distributed scheduling.

## December 27, 2026 · [create-stele 1.3.0](https://github.com/progchris2/stele/releases/tag/create-stele-v1.3.0)

- Exclude local scheduler state in `.stele/scheduler/` and private cleanup recovery files in `.stele/baselines/migrations/.cleanup/` from Git in generated projects.
- Generate `stele.config.ts` with the project architecture, default driver, explicit persistence selections and local template directory.
- Generate a [hexagonal API](packages/create-stele/README.md#hexagonal-api) from the template menu or with `--template hexagonal`. The project includes user creation and lookup, validation, an in-memory adapter, typed providers, three scopes and tests. It targets `stele-core@^1.2.0` with or without optional packages.
- Select SQL, ORM and MongoDB adapters for the hexagonal template with `--with`. SQL starts on SQLite with an initial migration. Mixed projects use `PERSISTENCE_DRIVER` to choose an adapter. MongoDB requires a connection URL.

## December 27, 2026 · [stele-core 1.2.0](https://github.com/progchris2/stele/releases/tag/core-v1.2.0)

- Run `bun run stele` from a Core project or install [@progchris/stele-cli 0.1.0](https://www.npmjs.com/package/@progchris/stele-cli/v/0.1.0) separately. The CLI uses [stele-migrations 0.1.0](https://www.npmjs.com/package/stele-migrations/v/0.1.0) and [stele-scheduler 0.1.0](https://www.npmjs.com/package/stele-scheduler/v/0.1.0). See the [upgrade guide](https://progchris2.github.io/stele/migration/).
- Avoid redundant request logging work and literal route parsing. Reuse static security headers for private JSON responses and preserve final policy enforcement after middleware.
- Reduce peak memory when validating large buffered JSON bodies while retaining strict UTF-8 checks and request size limits.
- Reuse measured request bodies during strict JSON validation. Load Pino only when selected and its readable formatter only for pretty output.
- Read bounded, fixed-length HTTP bodies with Bun’s native reader. Enforce route limits on the actual buffered bytes even when a handler ignores a chunked body.
- Configure route limits and read bounded streams. Add optional transport, CORS and error hooks. Document response schemas and security schemes in OpenAPI.
- Check external extensions against the installed Core. Inject Logger and Metrics, with value providers or service overrides in tests.
- [Retry a cleanup safely](packages/core/README.md#retry-a-cleanup-safely) with a saved plan for manual, post-report and scheduled runs. Use `--idempotency-key` to retrieve a completed result after a lost response. Scheduled runs receive an automatic key per due time.
- [Coordinate cleanup across servers](packages/core/README.md#coordinate-cleanup-across-servers) with an optional PostgreSQL, MySQL or MongoDB lock. Scheduled cleanup and manual maintenance share the lock. Track completion once for shared files or separately for each server.
- [Schedule cleanup with Stele](packages/core/README.md#schedule-cleanup-with-stele) using `migration:schedule` or the opt-in `CleanupScheduler` application service. Run daily in UTC or at a fixed interval, preview the next cleanup and coordinate instances through local SQLite state.
- [Automate migration cleanup](packages/core/README.md#automate-migration-cleanup) with `migration:cleanup` or `migration:review --cleanup`. Apply independent retention rules to baseline archives, restoration journals and audit records with one confirmation and a combined report. Optionally run after successful simulation reports. Permanent deletion of eligible expired trash requires a separate opt-in.
- [Manage audit records](packages/core/README.md#manage-audit-records) with `migration:review --list-audits`, `--prune-audits`, `--restore-audits` and `--empty-audits-trash`. Filter by operation and persistence, configure independent retention, inspect `--trash` and include the results in HTML and JSON reports.
- [Empty restoration journal trash](packages/core/README.md#empty-restoration-journal-trash) with `migration:review --empty-restorations-trash`. Preview eligible deletions by persistence and time in trash. Each confirmed purge verifies receipts and records the result without moving live journals or changing baselines.
- [Recover restoration journals](packages/core/README.md#recover-restoration-journals) from trash with `migration:review --restore-restorations`. Recover verified journals individually or in batches by persistence, version, date and archive ID. Each completed recovery has its own audit record and leaves baselines and restored archives untouched.
- [Inspect trashed restoration journals](packages/core/README.md#inspect-trashed-restoration-journals) with `migration:review --list-restorations --trash`. Filter by restoration or removal date, verify receipts, inspect purge eligibility across engines and include the results in HTML and JSON reports.
- [Prune restoration journals](packages/core/README.md#prune-restoration-journals) with `migration:review --prune-restorations`. Preview per-engine retention, move eligible journals to separate trash and audit confirmed removals. A later cleanup verifies receipts before permanent deletion.
- [List trash restorations](packages/core/README.md#list-trash-restorations) offline with `migration:review --list-restorations`. Filter by persistence, migration version, age or archive ID. Include activations from trash, verify current archive states and export the selected page in JSON and HTML.
- [Restore trash to history](packages/core/README.md#restore-trash-to-history) with `migration:review --restore-trash` while keeping the active baseline unchanged. Recover verified archives by ID, interactive selection or scoped batch, with conflict checks and an audit journal.
- [Empty baseline trash](packages/core/README.md#empty-baseline-trash) with `migration:review --empty-trash`. Preview eligible deletions, filter by time in trash and audit confirmed purges. Use `--force --reason` to skip only the grace period.
- [Inspect baseline trash](packages/core/README.md#inspect-baseline-trash) with `migration:review --list-baselines --trash`. Verify archive receipts, sort by removal or expiration, check purge eligibility and copy scoped restore commands from verbose output or simulation reports.
- [Prune simulation baselines](packages/core/README.md#prune-simulation-baselines) with `migration:review --prune-baselines`. Preview per-engine retention, move eligible archives to recoverable trash and record each confirmed cleanup. Combine with `--simulate --report` to require successful checks and include the result in both reports.
- [List simulation baselines](packages/core/README.md#list-simulation-baselines) offline with `migration:review --list-baselines`. Filter by driver, dialect and version, check coverage, inspect past decisions or export a page as JSON. Add `--simulate --report` to include the history in both reports.
- [Restore a simulation baseline](packages/core/README.md#restore-a-simulation-baseline) with `migration:review --simulate --report --restore-baseline [id]`. Select a snapshot interactively or by ID. Compare against both references, restore only the simulated targets and record a new dated snapshot.
- [Save a simulation baseline](packages/core/README.md#update-the-simulation-baseline) with `migration:review --simulate --report --update-baseline`. Keep dated snapshots and update only the selected drivers, engines and migrations. Use `--yes` for automation and `--force --reason` to document an intentional comparison override. Failed simulations always block updates.
- [Compare migration simulations](packages/core/README.md#compare-simulation-reports) with `--simulate --report --compare [baseline.json]`. Configure thresholds and severity per engine. Use `--strict` to block approvals on warnings.
- Generate [HTML and JSON reports](packages/core/README.md#generate-a-simulation-report) with `stele migration:review --simulate --report`. Review changes, timings, cleanup and per-field masking counts across engines. Any failed simulation blocks the whole approval.
- Use [masked samples](packages/core/README.md#sample-existing-data) with `stele migration:review --simulate --sample N`. Choose a dedicated source or explicitly read the application database with `--sample-from-app`. Customize field rules and MongoDB references in `stele.config.ts`.
- Test [migrations on temporary databases](packages/core/README.md#simulate-a-migration) with `stele migration:review --simulate`. Exercise both directions with synthetic data or project fixtures. Optionally require simulation before approval.
- Review pending [migration changes](packages/core/README.md#review-a-pending-migration) with `stele migration:review`. Inspect the SQL or validators, approve individual items interactively or by number, and promote the reviewed version without applying it.
- Generate [migrations from entity changes](packages/core/README.md#generate-migrations-from-entity-changes) offline with `stele migration:generate [name]`. Compare ORM entities, registered resources and explicit mappings with the last version. Preview reversible changes and review potentially destructive ones before applying them.
- Use `stele migration:status`, `migration:up` and `migration:down` for ORM, direct SQL and MongoDB. Inspect versioned histories, preview batches, select a driver or check all targets. Rollbacks require explicit confirmation and protect nonempty objects.
- Generate offline migrations with `stele res Product --register`. Use the project's ORM history, standalone dialect-specific SQL or a MongoDB collection validator. Preview with `--dry-run`, select all SQL dialects with `--all-dialects` or skip generation with `--no-migration`. Apply migrations separately.
- Generate [CRUD resources](packages/core/README.md#generate-a-crud-resource) with `stele res` or `stele generate resource`. Support typed fields, JSON definitions, pagination, OpenAPI, local templates and explicit registration for base, modular and hexagonal projects.
- Use the [stele CLI](packages/core/README.md#component-generator) for ten component generators, project templates and optional registration. Preview changes with `--dry-run` and configure the CLI through `stele-core/cli`.
- Compose plain classes and typed ports in [Application.providers](packages/core/README.md#application-providers) with `Token<T>`, `bind`, `value` and synchronous `factory`. Inject them alongside existing services. Each application run has its own cache and checks missing and duplicate keys and dependency cycles.
- Choose [request or transient scope](packages/core/README.md#request-and-transient-scopes) on `bind` and `factory`. Injecting `HttpContext` automatically scopes consumers to the request. Tracked response work delays request cleanup.

## 2026-12-19 · create-stele 1.2.0

- [Published on npm](https://www.npmjs.com/package/create-stele/v/1.2.0) from the [CLI release](https://github.com/progchris2/stele/releases/tag/create-stele-v1.2.0).

- Choose [optional packages](packages/create-stele/README.md#optional-packages) interactively or with `--with orm,mongodb,view`. SQL and MongoDB can coexist. ORM includes Database. The API templates can use View without adding frontend tooling.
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
