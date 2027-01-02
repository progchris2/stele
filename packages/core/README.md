# stele-core 1.3.0

A class-based TypeScript HTTP framework for Bun. Routes select controller methods. Services use explicit constructor injection without decorators.

[Quickstart](#quickstart) · [Injection](#injection) · [HTTP](#http) · [Testing](#in-memory-tests) · [OpenAPI](#openapi) · [Operations](#operations) · [Lifecycle](#lifecycle)

## Quickstart

Install [Bun](https://bun.sh/) 1.4.2 or newer. Run these commands where `demo` does not exist. The module template includes a working route, and the flags skip all prompts.

```bash
bunx create-stele@1.4.0 demo --template module --package-manager bun --install
cd demo
bun run dev
```

The server listens on `127.0.0.1:4444` by default. In a second terminal, run

```bash
curl http://127.0.0.1:4444/hello/Stele
```

Expect `{"message":"Hello, Stele!"}`. Stop the server with Ctrl+C. If the port is busy, use `PORT=4500 bun run dev` and change the URL accordingly.

These examples target [create-stele 1.4.0](https://www.npmjs.com/package/create-stele/v/1.4.0) and [stele-core 1.3.0](https://www.npmjs.com/package/stele-core/v/1.3.0). The four web templates also use [stele-view 1.0.1](https://www.npmjs.com/package/stele-view/v/1.0.1). ORM projects require `stele-core@^1.3.0` and `stele-orm@^0.2.0`. Without ORM, the hexagonal template uses `stele-core@^1.2.0`. Other non-ORM templates use `stele-core@^1.0.1` by default, `stele-core@^1.1.1` with persistence and `stele-view@^1.0.0` with View. Commit `bun.lock` to keep the resolved versions.

Read the [English](https://progchris2.github.io/stele/migration/) or [French](https://progchris2.github.io/stele/fr/migration/) migration guide before upgrading an existing API.

### First application

Save as `users.ts` in the generated project. Run `bun users.ts` with the previous server stopped. A request to `GET /users/42` returns `{"id":"42"}`.

```ts
import {
  Application, Controller, type HttpContext, Module, RouteGroup, type Router, Service,
} from "stele-core";

class UserService extends Service {
  find(id: string) {
    return { id };
  }
}

class UserController extends Controller {
  static readonly inject = [UserService] as const;

  constructor(private readonly users: UserService) {
    super();
  }

  findById(context: HttpContext<"/:id">) {
    return this.users.find(context.params.id);
  }
}

class UserRoutes extends RouteGroup {
  override readonly prefix = "/users";

  register(router: Router) {
    router.get("/:id", UserController, "findById");
  }
}

class UserModule extends Module {
  override readonly groups = [UserRoutes];
}

class App extends Application {
  override readonly modules = [UserModule];
}

const app = new App();
await app.listen();
```

For a small API, put `override readonly groups = [UserRoutes]` on the application directly.

## Component generator

Core 1.3.0 includes the `stele` executable. Run these commands from the application root. Bun resolves the local binary without a global installation. For a separate tooling workspace, see [@progchris/stele-cli 0.2.0](https://www.npmjs.com/package/@progchris/stele-cli).

```sh
bun run stele co Book --register --dry-run
bun run stele generate controller Book --register
bun run routes
bun run typecheck
```

The first command previews the changes. The second creates a controller, a route group for `GET /book` and the imports and registrations. For files alone use `bun run stele co Book`. You can register the same unchanged output later. A different file at that path stops the operation.

### Components

Use `stele generate <template> <Name>` or the two-letter alias followed by the name. `OrderItem` and `order-item` produce the same component.

| Alias | Template |
| --- | --- |
| `co` | `controller` |
| `se` | `service` |
| `mo` | `module` |
| `en` | `entity` |
| `re` | `repository` |
| `uc` | `use-case` |
| `po` | `port` |
| `ad` | `adapter` |
| `mi` | `middleware` |
| `gu` | `guard` |

- `--register` uses the project's TypeScript installation to edit literal lists. In a modular project it creates or reuses the same-name module. In base and hexagonal projects, controllers, services, middleware and guards register on the application. The default guard denies requests until you implement `allows()`. Review its scope before registering it.
- Use cases become request-scoped providers. Generate `po Clock` followed by `ad Clock --register` to connect a singleton adapter to a typed port. A standalone adapter binds to its class. Wire edited ports manually. Domain entities and new custom template kinds have no automatic registration.
- `re Book` follows the configured persistence driver. Memory is the default. SQL, ORM and MongoDB require the matching packages and connection settings. For ORM, registration adds the persistence entity to `orm.entities` in `stele.config.ts` or the legacy `stele-orm.config.ts` list. Review the model and create the migration before using the repository. Generation never modifies a database.
- Inspect the preview and run your tests. Registration supports the conventional scaffold files and refuses computed lists. It cannot verify the behavior of custom implementations.

### Generate a CRUD resource

Run these commands from the application root with Core 1.3.0. `res` is the short form of `generate resource`. The hexagonal starter already has a `User` example. Generating another `User` there stops before writing any files. Try `Product` instead.

```sh
bun run stele generate resource Product --fields "name:string,price:number,active:boolean" --register --dry-run
bun run stele res Product --fields "name:string,price:number,active:boolean" --register
bun run typecheck
bun test tests/product.test.ts
bun run routes
```

Without `--register`, the generator writes the resource and its isolated tests. Add the flag to connect the routes and providers. The base layout uses a service, the modular layout groups the files under `src/modules/product`, and the hexagonal layout generates a domain entity, a repository port, five use cases and separate adapters. Generated routes have no resource-specific access rules. Review access before exposing them.

| Request | Successful result |
| --- | --- |
| `POST /products` | 201, the new record and a `Location` header |
| `GET /products?page=1&perPage=20` | 200, with `data`, `total`, `page`, `perPage` and `lastPage` |
| `GET /products/{id}` | 200, the record |
| `PUT /products/{id}` | 200, all fields replaced |
| `DELETE /products/{id}` | 204, no body |

The server generates a UUID. The default field is `name:string`. Each declared field is required and additional keys are rejected. Strings accept up to 255 characters, numbers must be finite and booleans are JSON booleans. Invalid input returns 400. Missing records return 404. Pages start at 1 with up to 100 records per page. Inspect the input schemas with `bun run openapi`.

For the same model from a reusable file, save this JSON in `schemas/product.json` and replace `--fields "…"` with `--schema ./schemas/product.json`. Choose one input per command.

```json
{
  "fields": {
    "name": "string",
    "price": "number",
    "active": "boolean"
  }
}
```

`drivers` in `stele.config.ts` records the explicit `--with` selections. `persistence` is the default. By default, the resource follows `PERSISTENCE_DRIVER` at startup. Use `--persistence orm` to generate only the ORM adapter and pin this resource to it. The in-memory adapter remains available for tests. The ORM's implicit Database dependency alone does not generate a second SQL adapter.

#### Generate migrations with a resource

`--register` generates migrations offline for the selected adapters. Review them before applying them to a dedicated database. `--dry-run` previews the files without changing the project. Omit `--register` to generate just the resource and its tests.

- Use `--register --no-migration` to register the resource and its ORM entity without generating migrations. A later ORM migration will include any outstanding entity changes.
- By default, SQL targets the configured dialect. The starter uses `DATABASE_URL` and defaults to SQLite. Use `--register --all-dialects` to generate SQLite, PostgreSQL and MySQL migrations together. Choose this option when you develop on SQLite and deploy to a different engine.
- With both SQL and ORM, the two adapters share one ORM migration per dialect. MongoDB gets its own script when selected. The memory adapter needs no migration.

| Adapter | Files generated for Product | Apply after review |
| --- | --- | --- |
| ORM | A numbered directory with `up.sql`, `down.sql` and `schema.json`, for example `migrations/postgres/000002_create_products/` | `bun run stele migration:up --persistence orm` |
| Database without ORM | `migrations/<dialect>/create_products.sql`, a numbered JSON plan under `versions/` and the standalone runner | `bun run stele migration:up --persistence database` |
| MongoDB | A numbered JSON plan under `migrations/mongodb/versions/` with the collection name, strict `$jsonSchema` validator and inverse operation | `bun run stele migration:up --persistence mongodb` before the first insert |

The CLI loads the project's installed `stele-orm`, configuration and entity modules, including during preview. Keep these modules free of side effects. The ORM compares **all registered entities** with the last snapshot for each dialect. Check the entire diff. Resolve any `schema.pending.json` before generating the next migration.

#### Generate migrations from entity changes

After editing a persistent field, preview the diff from the project root. Generation compares the code with the last version on disk, without connecting to a database. It leaves existing versions untouched and writes nothing when the schema is unchanged.

```sh
bun run stele migration:generate --dry-run
bun run stele migration:generate add_stock
```

Omit the name to infer one such as `update_products`. Use `--persistence mongodb` to select one driver or `--all` for all configured drivers. Add `--all-dialects` when targeting SQL to prepare SQLite, PostgreSQL and MySQL together.

- **ORM** reads `orm.entities` from `stele.config.ts` or falls back to `stele-orm.config.ts`. For example, add `stock: Column.integer().nullable()` to `ProductEntity.columns`. A resource shared by ORM and Database uses this definition for SQL.
- **Direct SQL and MongoDB** read the exported `ProductFields` type of a registered resource. For example, add `stock?: number`. SQL adds a nullable column. MongoDB updates the collection validator and retains the prior validator for rollback. A missing field (`?`) and a nullable field (`| null`) are distinct in MongoDB.
- **Handwritten types** can be mapped explicitly in `stele.config.ts`. Add this option to your existing configuration for the selected drivers.

```ts
mappings: [{
  source: "src/Inventory.ts",
  entity: "Stock",
  table: "stocks",
  drivers: ["database", "mongodb"],
  columns: { quantity: "stock_count" },
}]
```

Explicit mappings override discovery for that driver and table. Use a flat exported class, interface or object type with public `string`, `number` or `boolean` properties. The identifier is a string (`id` in SQL, `_id` in MongoDB). The CLI parses these files without importing them. Update your application code and data separately. Removing a mapping never drops a table or collection.

Review every version before applying it. A rename, removal, type change or required field without a safe default can block the next generation and `migration:up`.

#### Review a pending migration

`migration:review` lists the pending files and numbers each decision. Inspect the files and complete **both directions** before the first approval. To walk through the list in a terminal, run `bun run stele migration:review --interactive`. Enter one or more numbers separated by commas, type `all` for the displayed version or press Enter to skip it.

```sh
bun run stele migration:review --all
bun run stele migration:review 000003_update_products --approve --dry-run
bun run stele migration:review 000003_update_products --approve --item 1
bun run stele migration:review 000003_update_products --approve
```

Replace the example label with the full version shown for your driver. Use `--persistence` to select a driver. With `--all` or `--all-dialects`, explicit approval covers every pending version with **that exact label** in the selected histories. All selected checks must pass before any file is written. An individual `--item` must resolve to one target.

- **Direct SQL** uses the numbered JSON plan under `migrations/<dialect>/versions/`. Replace the placeholders in `up.sql` and `down.sql` with individual `ALTER TABLE` column operations. For example, pair `RENAME COLUMN "name" TO "title"` with `RENAME COLUMN "title" TO "name"` on the same table.
- **MongoDB** compares the new validator with the proposed schema and the inverse with the previous validator. Check data conversions separately. The runner checks existing documents when you apply or revert the change.
- **ORM** compares `schema.pending.json` with the registered entities. Complete `up.sql` and `down.sql`. Final approval removes the generated review comments and promotes the snapshot to `schema.json`. Leave the pending file in place until then.

The offline check follows supported table, column and index operations in both directions. It cannot prove data preservation or dialect compatibility for custom scripts. Review unsupported SQL with the native ORM tooling. Review runs offline by default. Check the target with `migration:status` before applying.

Item numbers remain stable. Partial decisions live in the resource plan or the ORM directory's `review.pending.json`. Editing the reviewed content invalidates earlier decisions. Remaining items block the next generation and application of that version. Final approval clears the review state.

#### Simulate a migration

Test the pending reviews on temporary databases. Complete both SQL directions first. Supply a full version to test one change, including an already approved version. If there are no pending reviews, the CLI tests the latest version in each selected history.

```sh
bun run stele migration:review --simulate
bun run stele migration:review 000003_update_products --simulate --persistence orm
bun run stele migration:review --simulate --all --all-dialects
bun run stele migration:review 000003_update_products --simulate --approve
```

Stele replays the earlier migrations, inserts test records and runs **up → down → up**. It compares the physical columns and indexes or the MongoDB validators with the expected schema, checks that rollback restores the initial schema and compares the two forward results. A failed check blocks approval. Simulation alone leaves all decisions unchanged. `--dry-run` prevents changes to project files while an explicitly requested simulation still runs.

SQLite uses a temporary file. PostgreSQL, MySQL and MongoDB use disposable Docker containers bound to loopback by default. To use dedicated test servers, set `STELE_SIMULATION_POSTGRES_URL`, `STELE_SIMULATION_MYSQL_URL` or `STELE_SIMULATION_MONGODB_URL`. Each connection must allow the CLI to create and drop a new randomly named database. Stele cleans it up on success or failure. Keep credentials outside version control. The application URLs are never used as simulation targets.

Add the following option to `stele.config.ts` to require a successful simulation on each approval, including individual and interactive decisions. Both settings are optional. You can also supply test server URLs under `simulation.servers` with the keys `postgres`, `mysql` and `mongodb`. These take precedence over the corresponding environment variables.

```ts
export default {
  drivers: ["database"],
  simulation: {
    required: true,
    fixtures: "tests/migration-fixtures.json",
  },
} as const;
```

By default Stele creates two synthetic records per existing table or collection. A JSON fixture entry replaces those records. Use the physical column names from the **previous** schema. A driver-specific entry such as `mongodb.products` takes precedence over `products`. An empty array leaves that table empty.

```json
{
  "products": [{ "id": "p1", "name": "Book" }],
  "mongodb.products": [{ "_id": "p1", "name": "Book" }]
}
```

Use representative, non-sensitive test data. These checks cover supported DDL and validators. They cannot establish that every production record will migrate safely.

#### Sample existing data

Add `--sample N` to test a change with up to N rows per affected existing table or collection. Choose an integer from 1 to 10,000. Set a dedicated read-only source matching the **previous** schema. Use `STELE_SAMPLE_SQLITE_URL`, `STELE_SAMPLE_POSTGRES_URL`, `STELE_SAMPLE_MYSQL_URL` or `STELE_SAMPLE_MONGODB_URL` for the selected engine. With `--all-dialects`, configure all three SQL sources.

```sh
STELE_SAMPLE_SQLITE_URL=sqlite://./sample.sqlite bun run stele migration:review --simulate --sample 100
bun run stele migration:review --simulate --sample 50 --persistence orm --sample-from-app
```

Only `--sample-from-app` selects the application's `DATABASE_URL` or `MONGODB_URL` as the source. Keep a separate account with read-only permissions. Stele rejects matching file identities and matching server endpoints, but cannot detect every network alias. The temporary server settings remain separate. A required simulation never enables sampling on its own.

Use physical names in `stele.config.ts`. Entries under `sources` take precedence over the environment. The default `auto` rule generates replacement values. You can override it per field. For MongoDB, declare links to string `_id` fields explicitly.

```ts
export default {
  drivers: ["database", "mongodb"],
  simulation: {
    sampling: {
      sources: { sqlite: "sqlite://./sample.sqlite" },
      rules: {
        users: {
          id: "uuid",
          email: "email",
          username: "username",
          phone: "phone",
          password: "redact",
          birthDate: "shift-date",
        },
      },
      references: { "books.owner": "users._id" },
    },
  },
} as const;
```

Stele projects known fields from the first `min(10000, max(128, 4 × N))` candidates. It prioritizes changed fields, nulls, missing values, length extremes and numeric extremes within that window. It also fetches up to 10,000 related rows by primary key across at most 64 levels, following SQL foreign keys, ORM metadata or MongoDB references. Samples replace fixtures for those objects. Other objects keep their usual fixtures.

Stele replaces values in memory before seeding the temporary database. It preserves nulls, missing fields, ordinary string lengths and repeated keys. The CLI reports counts. Each simulation uses fresh substitutions. Treat the result as pseudonymized data. Relationships, lengths and small value sets can still identify people. An empty source, a creation-only migration, an unsupported value or an unresolved reference blocks the sampled simulation and any associated approval.

#### Generate a simulation report

Use `--report` with `--simulate` to produce a self-contained HTML report and a versioned JSON file. Add `--sample` to include masking statistics. Reporting alone never enables source reads.

```sh
bun run stele migration:review --simulate --report
bun run stele migration:review --simulate --sample 100 --report --persistence orm
bun run stele migration:review --simulate --all --all-dialects --report --report-dir artifacts/migrations
```

Open `.stele/reports/migrations/latest/report.html` or read `latest/report.json` in CI. Each run also gets its own timestamped archive. Use `--report-dir` to change the parent directory within the project. Stele excludes the generated files from Git by default. With `--dry-run`, an explicitly requested report is still written and approval files stay unchanged.

The report groups results by engine. Expand a migration to inspect the timed steps, proposed SQL schema or MongoDB validator changes, verification results and cleanup. Tables show the candidate, sampled, related and inserted row counts. Field details include the masking rules applied, nulls, missing fields and repeated non-null values. Relationships include the number of distinct referenced keys and unresolved keys when checked during sampling.

With reporting enabled, the CLI continues through the selected simulations after a failure. It writes one consolidated report, exits with a nonzero status and saves no approvals if any simulation fails. A report write failure also prevents approval. When there are no simulations to run, Stele leaves `latest` unchanged unless you request a comparison, a listing or a maintenance operation. With `--compare`, missing engines appear in the report. An empty report cannot serve as a baseline.

The JSON format has `schemaVersion: 1`. Check `status`, `summary` and `engines` for the overall result, then inspect `simulations` for the individual histories. Counts add up across simulations, including repeated runs on different engines. Reports contain schema names and aggregate statistics. They omit original and masked values, SQL text, driver error messages and connection details. Restrict access to CI artifacts and set a retention policy for the archives.

#### Compare simulation reports

Run once to create a reference, then compare the same drivers, engines and versions. The last example assumes you have saved a trusted reference in `baseline/report.json`.

```sh
bun run stele migration:review --simulate --report
bun run stele migration:review --simulate --report --compare
bun run stele migration:review --simulate --report --compare ./baseline/report.json --strict
```

Stele checks the explicit `--compare` JSON file first, then `simulation.comparison.baseline`, then `.stele/baselines/migrations/current.json` if present. Otherwise it reads the previous `latest/report.json` in the selected report directory. Only `latest` moves after every report, including blocked runs. Paths are project-relative. A missing or invalid selected reference stops the command before simulation.

```ts
export default {
  drivers: ["orm"],
  simulation: {
    comparison: {
      baseline: "baseline/report.json",
      durationIncreasePercent: 25,
      maskingCoverageDecreasePercent: 5,
      volumeChangePercent: 20,
      maxUnresolvedReferences: 0,
      severity: { schema: "critical" },
      engines: {
        postgres: { durationIncreasePercent: 15 },
      },
    },
  },
} as const;
```

Set thresholds and `severity` globally or under `engines.sqlite`, `engines.postgres`, `engines.mysql` or `engines.mongodb`. Engine settings override individual project settings. The example uses the default thresholds, promotes schema differences to critical and tightens the duration threshold for PostgreSQL.

| Default level | Rules |
| --- | --- |
| `critical` | `failure` for a new failure, `cleanup` for lost or failed cleanup, `references` for an increase above the unresolved key limit, `missingEngine` for a missing driver and engine pair |
| `warning` | `missingMigration`, `schema` (including MongoDB validators), `duration`, `masking`, `volume`, `conditions` |
| `info` | New or recovered simulations |

Stele matches the exact driver, engine and version. A different scope can therefore flag missing simulations. A duration increase above 25% triggers a warning. Stele skips timing comparisons after a failed run, a zero reference duration, a change in sampling settings, fixture sources or container use, or a volume change above 20%. Masking coverage is the percentage of present, non-null sampled and related values that were masked. A drop of more than 5 percentage points or loss of measurable coverage triggers a warning.

The HTML shows each metric side by side. The JSON `comparison` contains the reference ID, counts, entries, findings and `blocked` decision. A critical finding blocks approval and returns a nonzero exit code. With `--strict`, warnings also block approval. A failed simulation always blocks approval regardless of severity. The report is still saved.

#### Update the simulation baseline

Use `--update-baseline` to make the current simulation the reference for future comparisons. Preview the changes, confirm the update, then use `--compare` in CI. The last example updates all SQL dialects in a project using the ORM.

```sh
bun run stele migration:review --simulate --report --update-baseline --dry-run
bun run stele migration:review --simulate --report --update-baseline
bun run stele migration:review --simulate --report --compare --strict
bun run stele migration:review --simulate --report --persistence orm --all-dialects --update-baseline --yes
```

The active file defaults to `.stele/baselines/migrations/current.json`. Set `simulation.comparison.baseline` in `stele.config.ts` to choose another project JSON file for both reading and writing. Each confirmed update creates a dated snapshot in the adjacent `history/` directory. You can commit these files to Git. The decision records the simulation ID, previous ID, targets, differences, confirmation and optional reason. Keep secrets and personal data out of `--reason`.

- Stele replaces only the simulated driver, engine and version combinations. Direct SQL, ORM and MongoDB entries keep their own sampling settings. Targeted comparisons ignore unrelated entries in this consolidated file. Use `--all` to check all drivers and `--all-dialects` to check all SQL dialects.
- Stele checks the active reference before replacing it, even without `--compare`. An explicit `--compare other.json` adds a second check and leaves the destination unchanged. Both checks must pass. Use `--update-baseline` alone to create the first reference.
- A critical finding blocks the update. With `--strict`, warnings also block it. For an intentional change, add `--force --reason "Added two indexes"` to the update. This exception applies only to the baseline. It cannot bypass a migration approval check or a failed simulation.
- `--yes` confirms the update for automation. A refusal cancels the update and any pending approvals in the command. `--dry-run` writes only the simulation reports.

#### List simulation baselines

Use `--list-baselines` to inspect the local `history/` directory next to the active baseline. Stele reads project configuration and migration files without connecting to a database or writing a report. You can copy a full ID from the table into `--restore-baseline`.

```sh
bun run stele migration:review --list-baselines
bun run stele migration:review --list-baselines --all --all-dialects --verbose
bun run stele migration:review --list-baselines --persistence mongodb --json --limit 10 --offset 10
bun run stele migration:review --simulate --report --list-baselines
```

The default scope is the active driver and its current engine. Use `--persistence`, `--all`, `--all-dialects` or a migration version to narrow or expand it. Each row represents a consolidated snapshot containing at least one matching target, including retained targets. Stele filters before pagination, newest first. The default `--limit` is 10 and `--offset` starts at 0.

- **Status** identifies the active snapshot (`active`), earlier snapshots (`available`) and unreadable or malformed archives (`invalid`). Invalid archives appear by ID in every selected scope because their contents cannot be trusted.
- **Compatibility** measures coverage of the driver, engine and version combinations Stele would simulate. A snapshot can cover all (`compatible`), some (`partial`) or none (`incompatible`). `unknown` indicates that the archive or local migration metadata could not be checked. A restore still requires a successful simulation.
- **Details** with `--verbose` include changed and retained targets, source report IDs, the previous and restored IDs, forced decisions, reasons and missing targets. Keep reasons free of sensitive data. They also appear in JSON and HTML.

Use `--json` for one JSON object with `activeId`, `activeStatus`, `total`, `limit`, `offset` and `entries`. Add `--simulate --report` to include the same page in the HTML and in `report.json` under `baselines`, including on simulation failure. Listing cannot be combined with approvals, updates or restores.

#### Restore a simulation baseline

Use `--restore-baseline` to select an earlier snapshot by number or ID, then confirm the proposed changes. Stele lists the archive IDs and their driver, engine and version combinations, newest first. For automation, set `BASELINE_ID` to the archive filename without `.json`. The ID is required with `--yes`.

```sh
bun run stele migration:review --simulate --report --restore-baseline
bun run stele migration:review --simulate --report --restore-baseline "$BASELINE_ID" --dry-run
bun run stele migration:review --simulate --report --restore-baseline "$BASELINE_ID" --persistence orm --all-dialects --yes
```

Stele reads `history/` next to the active file, including when you set `simulation.comparison.baseline`. The simulation runs on temporary databases. Restoration writes the archived measurements, sampling settings and source report IDs for the simulated targets only. Other entries stay unchanged. To restore an older migration, pass its version to `migration:review`. Use `--persistence`, `--all` and `--all-dialects` to select drivers and SQL dialects.

- The HTML and JSON reports compare the simulation with the selected archive (`comparison`) and, when present, the active reference (`baselineComparison`). For a standalone restore, the active comparison is informational. Approval checks still apply when approving migrations. An explicit `--compare other.json` adds a separate check.
- A critical finding against the candidate blocks restoration. With `--strict`, warnings also block it. You can document an intentional exception with `--force --reason "Accepted index overhead"`. A failed simulation or a missing target in the archive prevents the entire restore even with `--force`.
- Stele creates a new dated snapshot with the restored and replaced IDs, affected targets, comparisons and optional reason. Earlier archives remain intact. `--dry-run` writes only simulation reports. Use `--restore-baseline` and `--update-baseline` in separate commands.

#### Prune simulation baselines

Preview the selection before confirming a cleanup. By default Stele keeps the 10 most recent snapshots **per driver, engine and migration version** and every snapshot up to 90 days old. Both limits must be exceeded for every entry in a file before Stele moves it to the trash. Age is measured from the recorded decision time.

```sh
bun run stele migration:review --prune-baselines --dry-run
bun run stele migration:review --prune-baselines --keep 10 --older-than 90d --persistence mongodb
bun run stele migration:review --simulate --report --prune-baselines --all --all-dialects --dry-run
```

The active driver and engine determine the default scope. Select a migration version, `--persistence`, `--all` or `--all-dialects` as needed. A MongoDB cleanup preserves an entire snapshot if it also contains SQL entries. Stele protects the active baseline, its sources, restorations and their source archives, and invalid files. It leaves application databases and migration files unchanged.

Configure retention in `stele.config.ts`. CLI values take precedence over engine settings, then project defaults. Counts and durations must be positive integers. Use the `d` suffix for `--older-than`.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      retention: {
        keep: 10,
        olderThanDays: 90,
        trashRetentionDays: 30,
        engines: {
          postgres: { keep: 20, olderThanDays: 180 },
          mongodb: { keep: 15, olderThanDays: 120 },
        },
      },
    },
  },
} as const;
```

- Standalone cleanup runs offline by default. With `--simulate --report`, Stele requires at least one successful simulation, no failures and a passing comparison if requested. Inspect the HTML or `pruning` in the JSON report for each decision and byte counts. With `--dry-run`, only explicitly requested reports are written.
- Stele asks for confirmation before moving or permanently deleting files. `--yes` confirms **both** actions in automation. Each completed cleanup creates a dated journal in `pruning/` next to `history/`. Moving a file to `trash/` frees no disk space yet.
- A later confirmed cleanup permanently removes eligible trash after 30 days by default. Stele rechecks the scope, retention policy and file checksum. Until removal, run `bun run stele migration:review --simulate --report --restore-baseline "$BASELINE_ID"` with the ID from the journal to recover the archive and restore the selected targets.

#### Inspect baseline trash

Use `--list-baselines --trash` to inspect `trash/` beside the history directory, including when `simulation.comparison.baseline` points to a custom file. The standalone command runs offline and leaves all files untouched.

```sh
bun run stele migration:review --list-baselines --trash
bun run stele migration:review --list-baselines --trash --sort expires-at --verbose
bun run stele migration:review --list-baselines --trash --persistence mongodb --json --limit 5
bun run stele migration:review --list-baselines --trash --all --all-dialects --simulate --report
```

Stele shows the most recently removed archives first (`--sort trashed-at`). Use `--sort expires-at` for the earliest deadlines first. The same driver, dialect and version filters apply as for history. Stele filters and sorts before applying `--offset` and `--limit`.

- **Expiration** uses the removal time in the receipt and the current `simulation.comparison.retention.trashRetentionDays` (30 by default). Zero days left means the grace period has ended. A verified archive remains recoverable until a confirmed cleanup removes it.
- **Purge eligibility** follows the current pruning rules. A mixed archive can appear with only its matching targets, but every target must be in scope and eligible before Stele can purge it. Use `--verbose` to see the protection reason and a restore command when the archive covers the selected simulations. Running that command requires a successful simulation and confirmation.
- **Integrity** checks the archive, its receipt and the SHA-256 digest. Invalid or modified files, missing or orphaned receipts and duplicate IDs appear last, with a diagnostic and no restore command. They appear in every selected scope because their targets cannot be trusted.

With `--json`, `summary` covers the full filtered selection. `recoverable` includes `purgeEligible`, `invalid` counts unverified entries, and `bytes` includes archives and receipts. Add `--simulate --report` to include the same page in HTML and in `report.json` under `baselines`. This never runs a cleanup.

#### Restore trash to history

Use `--restore-trash` to return archives to `history/` **without changing the active baseline**. Stele preserves each file byte for byte, including its original ID, measurements and decision date. It removes the corresponding file and receipt from `trash/` on success. Use `--restore-baseline` separately to activate archived measurements.

```sh
bun run stele migration:review --restore-trash
bun run stele migration:review --restore-trash "$BASELINE_ID" --persistence mongodb
bun run stele migration:review --restore-trash --all-matching --all --all-dialects --dry-run --json
bun run stele migration:review --restore-trash --all-matching --older-than 7d --simulate --report
```

- **Interactive selection** lists eligible archives by removal date, newest first. Enter numbers or IDs separated by commas, then confirm. Press Enter to cancel.
- **Single selection** uses an ID from `--list-baselines --trash`, without a path or extension. If that archive cannot be restored, the command exits with an error.
- **Batch selection** uses `--all-matching` for every eligible archive in scope. Use `--all` to include all configured drivers and `--all-dialects` to include every SQL dialect. For automation, `--yes` requires either an ID or `--all-matching`.

The default scope is the active driver and engine. Every target in an archive must match the selected drivers, engines and optional migration version. `--older-than 7d` selects files moved to trash more than seven days ago. Expired archives remain restorable until purged.

Stele verifies each receipt and SHA-256 digest. It skips malformed files, identical duplicates and conflicting destinations, leaving both copies intact. If a selected archive, its receipt or its destination changes during confirmation, Stele stops the entire batch. Each completed restoration creates a dated journal in `restorations/` beside `history/`.

The standalone command runs offline by default. Preview the selection with `--dry-run` and use `--json` for the detailed result. `summary.bytes` counts selected archive bytes and `summary.restored` counts completed transfers. Add `--simulate --report` for HTML and JSON reports. The result appears under `trashRestore` in `report.json`. A missing or failed simulation or a blocking comparison prevents restoration.

#### List trash restorations

Use `--list-restorations` to read completed `--restore-trash` operations from `restorations/` next to the project's history directory. The standalone command runs offline and leaves project files untouched. Each row represents one operation, newest first. Add `--verbose` for the archive IDs, outcomes and matching targets.

```sh
bun run stele migration:review --list-restorations
bun run stele migration:review --list-restorations --persistence mongodb --since 30d --verbose
bun run stele migration:review --list-restorations --all --all-dialects --verify --json --limit 10 --offset 10
bun run stele migration:review --list-restorations --archive-id "$BASELINE_ID" --include-baseline-restores
bun run stele migration:review --simulate --report --list-restorations --verify
```

- To expand the **sources**, add `--include-baseline-restores` to include archived `--restore-baseline` decisions marked `recoveredFromTrash`. Only the targets activated by that decision are shown. Ordinary activations from history are excluded.
- The default **scope** is the active driver and engine. Choose a migration version, `--persistence`, `--all` or `--all-dialects`. Use `--since 30d` for operations in the last 30 days and `--archive-id` for the original archive ID. Stele counts each restored file once per operation, even when several targets match.
- With `--verify`, **verification** runs against current files and each restored archive has a current status of `available`, `active`, `trashed`, `missing` or `invalid`. These checks leave the recorded outcome intact. New restorations record a SHA-256 digest. For older records without a digest, Stele checks structure, targets and any recorded size, and reports `structural` verification.

The summary covers all matches before pagination (default limit 10, offset 0). It includes operations, restored files, conflicts, duplicates, anomalies and known archive bytes. `unknownBytes` counts archives whose original size was not recorded. Unreadable journals are counted separately in `invalidJournals` because their scope cannot be trusted. Use `--json` for one page or add `--simulate --report` to include the same page in HTML and under `restorations` in `report.json`, including on simulation failure.

#### Prune restoration journals

Use `--prune-restorations` to clean up completed `--restore-trash` journals in `restorations/`. The standalone command runs offline by default. It leaves the active baseline, archived decisions (including `--restore-baseline`) and baseline trash untouched.

```sh
bun run stele migration:review --prune-restorations --dry-run
bun run stele migration:review --prune-restorations --persistence mongodb --keep 20 --older-than 180d --dry-run
bun run stele migration:review --prune-restorations --all --all-dialects --dry-run --json
bun run stele migration:review --simulate --report --prune-restorations --dry-run
```

By default, Stele keeps the latest **10 operations per driver, engine and migration version** and all journals confirmed in the last **90 days**. A batch counts once for each target it restored. The active driver and engine determine the default scope. Select a migration version, `--persistence`, `--all` or `--all-dialects` to change it. Every target recorded in a journal must be in scope and past both retention limits.

Configure `simulation.comparison.restorationRetention` independently of baseline retention in `stele.config.ts`. The options `--keep 20` and `--older-than 180d` override engine settings, which override the project defaults. Together they keep the latest 20 operations per target and all journals confirmed in the last 180 days. Use positive integers and append `d` to the number of days.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      restorationRetention: {
        keep: 10,
        olderThanDays: 90,
        trashRetentionDays: 30,
        engines: {
          postgres: { keep: 20 },
          mongodb: { olderThanDays: 180 },
        },
      },
    },
  },
} as const;
```

- Start with `--dry-run` to see the proposed moves, permanent deletions and protected files. Add `--json` for the decisions and byte counts. With `--simulate --report`, the plan appears in HTML and under `pruning` in `report.json`. An empty or failed simulation or a blocking comparison prevents cleanup. A preview writes only explicitly requested reports.
- On confirmation, Stele moves each eligible journal intact to `restoration-trash/` with a SHA-256 receipt. A **later confirmed cleanup** can permanently delete it after 30 days in trash by default. Stele rechecks the scope, retention and receipt and preserves invalid or conflicting files. **`--yes` confirms both moves and permanent deletions.**
- If a restoration skipped an unreadable archive, Stele keeps the journal and reports `unknown-target` when it cannot verify the full scope.
- Each completed cleanup creates an audit file in `restoration-pruning/` beside `history/`. The directories follow the configured baseline path. Use `--list-restorations` to inspect the remaining journals or `--empty-restorations-trash` to purge the trash without moving more journals into it.

#### Inspect trashed restoration journals

Use `--list-restorations --trash` to read `restoration-trash/` beside the configured history directory. The standalone command runs offline and leaves all files untouched. Even an expired journal stays in place. Use `--list-baselines --trash` for the baseline archives themselves.

```sh
bun run stele migration:review --list-restorations --trash
bun run stele migration:review --list-restorations --trash --sort expires-at --verbose
bun run stele migration:review --list-restorations --trash --persistence mongodb --trashed-since 7d
bun run stele migration:review --list-restorations --trash --since 180d --archive-id "$BASELINE_ID" --verify
bun run stele migration:review --list-restorations --trash --all --all-dialects --json --limit 5 --offset 5
bun run stele migration:review --list-restorations --trash --simulate --report
```

- **Scope.** The active driver and engine apply by default. Choose a migration version, `--persistence`, `--all` or `--all-dialects`. A mixed journal shows only matching targets. Stele checks the whole journal for purge eligibility, just as `--prune-restorations` does. For example, a MongoDB selection protects a journal that also contains SQL targets. When both `database` and `orm` are configured, `--persistence database` includes shared ORM migrations only for dialects without their own direct SQL catalog.
- **Dates.** Combine `--since 180d` for the restoration date and `--trashed-since 7d` for the removal date. The newest removals come first by default (`--sort trashed-at`). Use `--sort expires-at` for the earliest deadlines. Zero days left means the grace period in `simulation.comparison.restorationRetention.trashRetentionDays` has ended. Current retention rules may still protect the journal.
- **Integrity.** Stele always checks each journal and its SHA-256 receipt. Invalid entries, including orphaned receipts and duplicate IDs, appear last with a diagnostic in every selected scope because their dates and targets cannot be trusted. Add `--verify` to check the current state of restored archives and `--verbose` for details. `--archive-id` selects the original archive. `--include-baseline-restores` applies only to live history.

The summary covers all matches before pagination. With `--json`, `summary.bytes` measures the size of journals and receipts in trash, while `summary.archiveBytes` measures the size of the restored archives in the selection. Check `purgeReason` to see why a journal is protected. Add `--simulate --report` to include the same page in HTML and under `restorations` in `report.json`, with `trash` set to `true`, even on simulation failure.

#### Recover restoration journals

Use `--restore-restorations` to return a journal from `restoration-trash/` to `restorations/` beside the configured history directory. Stele preserves its original ID, timestamps and contents. An expired journal can still be recovered until a cleanup removes it. Recovery leaves the active baseline, archived decisions and baseline trash untouched. It never replays the original operation.

```sh
bun run stele migration:review --list-restorations --trash --verbose
bun run stele migration:review --restore-restorations
bun run stele migration:review --restore-restorations "$JOURNAL_ID" --verify
bun run stele migration:review --restore-restorations --all-matching --persistence mongodb --trashed-since 7d --dry-run
bun run stele migration:review --restore-restorations --all-matching --since 180d --archive-id "$BASELINE_ID" --all --all-dialects --dry-run --json
bun run stele migration:review --restore-restorations "$JOURNAL_ID" --simulate --report --dry-run
```

- **Selection.** Copy the journal ID from `--list-restorations --trash`. With no ID, select one or more journal numbers or IDs separated by commas. Press Enter to cancel. Use `--all-matching` for a batch. `--yes` requires a journal ID or `--all-matching`.
- **Filters.** Use `--since` for the original restoration date, `--trashed-since` for the journal’s removal date and `--archive-id` for an archive recorded in the operation. Stele selects whole journals. All recorded targets must match the selected drivers, engines and optional migration version. By default Stele uses the active driver and engine. Use `--persistence`, `--all` and `--all-dialects` as appropriate.
- **Checks.** Stele always checks the journal and its SHA-256 receipt. It skips invalid files, identical copies and conflicting destinations in a batch. An ineligible explicit ID fails. With `--verify`, the current status of each restored archive is informational. A missing or altered archive stays as it is and does not prevent journal recovery.
- **Confirmation.** Preview with `--dry-run` and add `--json` for detailed decisions. Stele rechecks the configuration and all selected files after confirmation. A changed input or new destination blocks the entire selection. The recovered journals, receipt removals and audit record in `restoration-recoveries/` are committed together. The original restoration date still counts for future cleanup.

Standalone recovery runs offline by default. With `--simulate --report`, an empty or failed simulation or a blocking comparison prevents recovery. The result appears in HTML and under `restorationRecovery` in `report.json`. A dry run writes only explicitly requested reports.

#### Empty restoration journal trash

Use `--empty-restorations-trash` to **permanently delete** eligible journals and their receipts from `restoration-trash/`. Stele leaves live journals in `restorations/`, baselines, restored archives and existing audit records untouched. The standalone command runs offline by default.

```sh
bun run stele migration:review --empty-restorations-trash --dry-run
bun run stele migration:review --empty-restorations-trash --persistence mongodb --older-than 60d --dry-run
bun run stele migration:review --empty-restorations-trash --all --all-dialects --dry-run --json
bun run stele migration:review --empty-restorations-trash --simulate --report --dry-run
```

Start with `--dry-run` to inspect the proposed deletions and protection reasons. The active driver and engine apply by default. Choose a migration version, `--persistence`, `--all` or `--all-dialects` to adjust the scope. Every target in a journal must be in scope and satisfy the current `simulation.comparison.restorationRetention` rules.

- `--older-than 60d` requires **more than 60 days in trash**, measured from `movedAt` in the receipt. With `--prune-restorations`, the same flag measures time since the original restoration. The purge uses the configured `keep` minimum. Only pruning accepts `--keep`.
- `--force --reason "Approved storage cleanup"` skips only the grace period (`trashRetentionDays`, 30 days by default). The age filter, retention rules and confirmation still apply. Use a non-sensitive reason. Stele records it in the audit and reports.
- Stele checks each SHA-256 receipt and keeps invalid files, incomplete pairs and journals whose ID already exists in history. Remove `--dry-run` and confirm to proceed. Use `--yes` for unattended confirmation. If the selection, selected files or configuration change during confirmation, Stele blocks the purge.

With `--json`, `summary.purge` counts selected journals and `summary.purgeBytes` includes their receipts. Only `completed` means files were removed. Each completed purge adds an audit record in `restoration-pruning/`.

Add `--simulate --report` for HTML and JSON reports. In `report.json`, `pruning.operation` is `empty-restorations-trash`. A missing or failed simulation or a blocking comparison prevents deletion, even with `--force`. A dry run writes only explicitly requested reports.

#### Empty baseline trash

Use `--empty-trash` to **permanently delete** eligible archives and their receipts from `trash/`. Stele leaves the active baseline and `history/` untouched. Start with `--dry-run` to review the selected IDs, protected entries, integrity checks and bytes that would be removed.

```sh
bun run stele migration:review --empty-trash --dry-run
bun run stele migration:review --empty-trash --persistence mongodb --older-than 60d --dry-run
bun run stele migration:review --empty-trash --all --all-dialects --dry-run --json
bun run stele migration:review --empty-trash --simulate --report --dry-run
```

Stele uses the active driver and engine by default. Choose a migration version, `--persistence`, `--all` or `--all-dialects` as for pruning. Every target in a mixed archive must be in scope and eligible. The standalone command runs offline by default. Stele asks for confirmation before deleting files. Use `--yes` for unattended runs.

- The grace period comes from `simulation.comparison.retention.trashRetentionDays` (30 days by default). Here `--older-than 60d` adds a filter for **time in trash** since the receipt timestamp. It leaves the age and minimum count rules for each engine unchanged.
- For early deletion, add `--force --reason "Approved storage cleanup"`. This only skips the grace period. The age filter, retention rules, confirmation and protections for active, compared and restored references still apply. Use a non-sensitive reason. Stele records it in the audit journal and reports.
- Stele verifies the archive and SHA-256 receipt, keeps invalid entries and reports each issue. If files change during confirmation, Stele blocks the operation. Each completed purge creates a dated journal in `pruning/` beside `trash/`.

Use `--json` for a single result object with `operation` set to `empty-trash`. Check `status` before using `summary.purge` or `summary.purgeBytes`. Only `completed` means files were removed. Add `--simulate --report` for HTML and JSON reports. The same object appears under `pruning` in `report.json`. A missing or failed simulation or a blocking comparison prevents deletion, even with `--force`. With `--dry-run`, only explicitly requested reports are written.

#### Manage audit records

Use `--list-audits` to review past maintenance. Audit commands run offline by default and leave baselines, archives and restoration journals untouched. Each command accepts `--audit-operation` with one operation name from the table.

| Source directory | Values for `--audit-operation` |
| --- | --- |
| `pruning/` | `prune-baselines` (also for records with no operation field), `empty-trash` |
| `restoration-pruning/` | `prune-restorations`, `empty-restorations-trash` |
| `restoration-recoveries/` | `restore-restorations` |
| `audit-maintenance/` | `prune-audits`, `restore-audits`, `empty-audits-trash` |

```sh
bun run stele migration:review --list-audits --audit-operation prune-restorations --since 30d --verbose
bun run stele migration:review --list-audits --all --all-dialects --limit 10 --offset 0 --json
bun run stele migration:review --prune-audits --persistence mongodb --keep 20 --older-than 180d --dry-run
bun run stele migration:review --list-audits --trash --sort expires-at --trashed-since 7d
bun run stele migration:review --restore-audits "$AUDIT_ID" --dry-run
bun run stele migration:review --restore-audits --all-matching --trashed-since 7d --dry-run
bun run stele migration:review --empty-audits-trash --older-than 60d --simulate --report --dry-run
```

All commands use the active driver and engine by default. Choose a migration version, `--persistence`, `--all` or `--all-dialects` to adjust the scope. Listings show matching targets only and apply filters before pagination. They omit free-text reasons and show invalid entries last without details. Stele checks integrity and requires **every target in the record** to be in scope before making changes.

- **Inspect or recover.** When listing or recovering records, use `--since` for the operation date and `--trashed-since` for the removal date in trash. Sort trash by `trashed-at` or `expires-at`. For `--restore-audits`, set `AUDIT_ID` to an ID from `--list-audits --trash`, select records interactively or add `--all-matching`. Recovery returns records to their original directory without replaying the operation.
- **Prune.** Set `simulation.comparison.auditRetention` independently in `stele.config.ts` using the same options as `restorationRetention`. By default Stele keeps the latest 10 records per operation, driver, engine and version, plus all records up to 90 days old. Only records of actual changes count towards each target’s minimum. Skipped targets still protect the whole file. Stele moves eligible records to `audit-trash/` with SHA-256 receipts. A later confirmed cleanup may permanently delete eligible records after 30 days in trash.
- **Purge.** `--empty-audits-trash` permanently removes eligible records and receipts from trash. Here `--older-than` measures time in trash. With `--prune-audits` it measures record age. `--force --reason "Approved storage cleanup"` skips only the grace period. Use a non-sensitive reason.

Preview changes with `--dry-run`, then remove it and confirm. Use `--yes` for automation, including permanent deletion. For recovery, supply an ID or `--all-matching` with `--yes`. Each completed change writes a compact record in `audit-maintenance/`, subject to the same retention rules.

Use `--json` for the result or `--simulate --report` for HTML and the `audits` field in `report.json`. An empty or failed simulation or a blocking comparison prevents changes. A dry run writes only requested reports.

#### Automate migration cleanup

Use `migration:review --cleanup` or its shortcut `migration:cleanup` to clean up baseline archives, restoration journals and audit records in one run. Each keeps its own policy under `simulation.comparison` in `stele.config.ts` (`retention`, `restorationRetention` and `auditRetention`, respectively). Combined cleanup rejects `--keep`, `--older-than` and `--force`.

```sh
bun run stele migration:review --cleanup --dry-run
bun run stele migration:cleanup --persistence mongodb --dry-run --json
bun run stele migration:cleanup --all --all-dialects --purge-expired --dry-run
bun run stele migration:review --cleanup --simulate --report --compare --dry-run
```

The active driver and engine apply by default. Choose a migration version, `--persistence`, `--all` or `--all-dialects` to change the scope. Standalone cleanup runs offline by default. With a [distributed lock](#coordinate-cleanup-across-servers), manual previews and cleanup both use the coordination database clock. Previews only read from this database. In a memory-only project with no targets, Stele rejects explicit cleanup and skips automatic cleanup.

With `--simulate --report`, only driver and engine pairs actually simulated are eligible. Stele protects a whole file if it also contains a target outside those pairs. For mixed files in a project with all three drivers configured, use `--all --all-dialects`.

**Manual and cron runs.** Preview the plan with `--dry-run`. Remove it to confirm once for all three categories, or use `--yes` in CI or cron. By default Stele moves eligible files to their respective trash directories. **Permanent deletion requires `--purge-expired`** and applies only to expired trash that still passes all retention and integrity checks.

Run one job at a time against the same persistent project directory. Keep secrets out of the command. This Linux cron example uses `flock` to prevent overlapping runs at 03:15 daily. Adapt the paths to your installation.

```text
PATH=/usr/local/bin:/usr/bin:/bin
15 3 * * * cd /srv/api && /usr/bin/flock -n . /usr/local/bin/bun run stele migration:cleanup --yes --json
```

**After a successful report.** To opt in, add `autoCleanup` to the existing comparison settings.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      autoCleanup: { afterReport: true, purgeExpired: false },
    },
  },
} as const;
```

With `afterReport: true`, a successful `migration:review --simulate --report` triggers cleanup without prompting. Set `purgeExpired: true` to include permanent deletion of eligible expired trash. These settings apply only to cleanup after a report. Add `--no-cleanup` to skip it once or `--dry-run` to preview it. Listings, explicit maintenance, approvals and baseline updates or restores never trigger an additional cleanup.

**Results.** For explicit cleanup, use `--json` for the combined result. With `--simulate --report`, inspect the HTML report or `cleanup` in `report.json`. Check `status`, `trigger` (`command` or `report`), `summary` and the details under `baselines`, `restorations` and `audits`. The aggregate `summary.purgeBytes` includes receipts. Only `completed` means changes were applied. A failed simulation or blocking comparison prevents cleanup. A dry run writes only requested reports.

#### Retry a cleanup safely

Manual, post-report and scheduled cleanup all save a pending plan before changing history files. Stele checks file integrity and retention rules before completing that plan. After an interruption, repeat the same command with the **same scope and options**, including the original key if supplied. Stele resumes the saved plan. A conflict stops recovery so you can check the original files and settings before retrying.

**Retry after a lost response.** Supply the optional `--idempotency-key <key>` on the first attempt. Preview the changes, then run the second command and confirm. If you lose its response, repeat only the second command.

```sh
bun run stele migration:cleanup --dry-run --json
bun run stele migration:cleanup --idempotency-key api-4821 --json
```

- Use a new key for each intended run, including each new CI job. A key must match `^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$` (1–128 characters). Keep secrets out of it.
- Both `migration:cleanup` and `migration:review --cleanup` accept a key. With `autoCleanup.afterReport: true`, you can also use `migration:review --simulate --report --idempotency-key api-report-4821`. Reusing the key after success returns the saved result without recalculating cleanup, rerunning the simulation or publishing another report. Without a key, a command after success starts a new run.
- The scheduler assigns a key automatically for each due run with SQLite, PostgreSQL, MySQL or MongoDB. Manual cleanup leaves the schedule unchanged.

**Check recovery.** Use `--dry-run` or, for scheduled cleanup, `migration:schedule --status`. Both leave recovery state untouched. A simulation preview can still write explicitly requested reports.

| Recovery | What happened |
| --- | --- |
| `pending` | A saved plan is waiting for the next matching execution. |
| `resumed` | Stele continued the interrupted plan. |
| `replayed` | Stele returned the saved result for the key. |

**After an abrupt stop**, check recovery before relying on an existing report. Stele publishes reports and receipts before removing originals. While the command shows `pending`, the report describes the confirmed batch and some removals may still be outstanding.

**Keep recovery files private.** Preserve `.cleanup/` beside `history/` on persistent storage. Its default path is `.stele/baselines/migrations/.cleanup/`. Exclude it from Git, including when you customize `simulation.comparison.baseline`. Deleting this directory removes the information Stele needs to resume or recognize a completed run. Results saved under explicit keys have no automatic expiration.

#### Schedule cleanup with Stele

The built-in scheduler is **off by default**. Run it from the project root so it finds `stele.config.ts`. Add `cleanupSchedule` to your existing comparison settings. Scheduled cleanup applies the same three retention policies as `migration:cleanup` without a simulation. The default local lock requires no database server.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      cleanupSchedule: {
        dailyAtUtc: "03:15",
        persistence: "all",
        allDialects: true,
        purgeExpired: false,
      },
    },
  },
} as const;
```

- **Timing.** Choose exactly one setting. `dailyAtUtc: "03:15"` runs once a day at 03:15 UTC. On first startup, today’s run is due if that time has passed. With `everyMinutes: 60`, the first run is due immediately and the next is due 60 minutes after completion. Use a whole number from 1 to 525600. After downtime, Stele catches up once.
- **Scope.** By default Stele selects the same driver as `migration:cleanup`. Set `persistence` to `"database"`, `"orm"`, `"mongodb"` or `"all"`. With a SQL driver in scope, use `allDialects: true` to include all SQL dialects. Scheduling stays inactive in memory-only projects.
- **Deletion.** Scheduled runs move eligible files to trash by default. Set `purgeExpired: true` in `cleanupSchedule` to allow permanent deletion of eligible expired trash. This choice is independent of `autoCleanup` and the manual command.

```sh
bun run stele migration:schedule --status --json
bun run stele migration:schedule --dry-run --json
```

Check `due`, `lastRun`, `nextRunAt` and `scope` with `--status`. Use `--dry-run` to preview cleanup without writing files, even before the next run is due. Scheduled cleanup results have `cleanup.trigger` set to `"schedule"`.

**Run from the CLI.** `bun run stele migration:schedule --once --json` performs cleanup only if due, then exits. For a foreground process, run `bun run stele migration:schedule`. Add `--json` for one JSON object per line. The process retries failed runs after one minute. On `SIGINT` or `SIGTERM`, it waits for any running cleanup before exiting.

**Run in the application.** Register `CleanupScheduler` explicitly alongside your existing services. `start()` or `listen()` starts the service and `stop()` shuts it down.

```typescript
import { Application } from "stele-core";
import { CleanupScheduler } from "stele-core/scheduler";

export class Api extends Application {
  override readonly services = [CleanupScheduler];
}
```

**Local locking.** Without `distributedLock`, keep `.stele/scheduler/` on persistent local storage and out of Git. Stele stores schedule state and a lock in `.stele/scheduler/cleanup.sqlite`, separate from application data. Instances sharing the same project and local disk coordinate through this file. Independent hosts need a [distributed lock](#coordinate-cleanup-across-servers) to coordinate. No scheduled cleanup runs while all instances are stopped. Manual cleanup commands leave the schedule unchanged.

Between jobs the scheduler checks the configuration at least once a minute. If another process holds the lock, `--once` returns `busy`. If a crash interrupts a scheduled cleanup, the next attempt [resumes the saved plan](#retry-a-cleanup-safely) for that run.

#### Coordinate cleanup across servers

To run the scheduler on several hosts, add `distributedLock` to `simulation.comparison.cleanupSchedule` in `stele.config.ts`. Choose a namespace unique to this project and environment. Use the same coordination database, namespace, schedule, targets and history paths on all instances. The lock backend is independent of the drivers selected for cleanup.

```ts
export default {
  drivers: ["orm", "mongodb"],
  simulation: {
    comparison: {
      cleanupSchedule: {
        dailyAtUtc: "03:15",
        persistence: "all",
        distributedLock: {
          namespace: "api-prod",
          backend: "postgres",
          scope: "shared",
        },
      },
    },
  },
} as const;
```

**Choose the scope for your files.** In both modes, one lock per namespace allows a single operation at a time. The database server supplies the clock and stores the last completed run. Changing scope starts a new schedule record.

| `scope` | History files | Completed runs |
| --- | --- | --- |
| `"shared"` (default) | All instances share the same persistent histories, reports and `.cleanup/` directory | One record for all instances. A run on one host counts for all. |
| `"per-server"` | Each server keeps its own persistent histories, reports and `.cleanup/` directory | Set `STELE_SCHEDULER_SERVER_ID` (required). Use a distinct, stable ID per file set for a separate record across restarts. |

The namespace and server ID must contain 1–63 characters and match `^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$`.

**Connect the instances.** Set `STELE_SCHEDULER_URL` through your environment to use a dedicated database. It takes precedence over `DATABASE_URL` for `database` or `orm` and `MONGODB_URL` for MongoDB. Keep credentials out of the repository.

Include the database name in the URL. Stele infers the optional `backend` from the URL scheme. Projects combining SQL and MongoDB without a dedicated URL must set `backend` explicitly to select the connection. SQLite projects need a dedicated remote URL for distributed locking.

- `"postgres"` uses a transaction-scoped lock.
- `"mysql"` uses `GET_LOCK`. Point all instances at a single primary.
- `"mongodb"` requires `stele-mongodb` in the project. It uses a renewable 30-second lease with `majority` write concern.

**Verify before starting.** Run `bun run stele migration:schedule --status --json` on each host. Check `coordination.backend`, `coordination.scope` and `coordination.namespace`. Both `--status` and `--dry-run` are read-only even when the `stele_cleanup_schedule` table or collection is absent. Allow the scheduler to create and update it. It leaves application migrations untouched.

**Switching from local scheduling.** Stop local schedulers and finish any pending cleanup or maintenance before switching. Deploy the same settings on all hosts before restarting. Stele leaves SQLite checkpoints on disk and starts a fresh schedule in the remote database. Preview the first run with `migration:schedule --dry-run` and check eligible files before enabling purges.

**Concurrent runs and failures.** If the lock is held, `--once` returns `busy`. A running scheduler waits between one and five seconds before retrying to stagger competing servers. Manual maintenance uses the same lock without advancing the schedule. If the coordination database is unavailable, Stele stops the attempt without falling back to SQLite. File changes are outside the database transaction. Recovery relies on durable files and the coordination service. Stele cannot guarantee exactly-once execution during a network partition or after disk loss.

#### Run and inspect migrations

Run these commands from the project root. Set `DATABASE_URL` for SQL (default `sqlite://./app.sqlite`) and `MONGODB_URL` with an explicit database name for MongoDB. The memory driver has no migrations.

```sh
bun run stele migration:status
bun run stele migration:up --dry-run
bun run stele migration:up --steps 1
bun run stele migration:down --dry-run
```

`--persistence` overrides `PERSISTENCE_DRIVER`, which overrides `persistence` in `stele.config.ts`. Use `migration:status --all` or `migration:up --all` across configured drivers. A shared ORM schema runs once. Standalone SQL resources have a separate history. Stele checks the targets first, then applies each in turn. They do not share a transaction. If a target fails, inspect `migration:status --all` before retrying.

- `status` and `--dry-run` read the database without applying changes. `up` applies all pending versions by default. `--steps N` limits the count per history.
- `bun run stele migration:down --yes` reverts the latest applied migration on one driver. Use `--steps N` for more. Stop concurrent writes and back up your data first. Dropping nonempty objects also requires `--allow-data-loss`. This flag never bypasses history checks. Review custom ORM inverses that Stele cannot verify with the native ORM tool.
- The ORM uses the installed `stele-orm` CLI and its `stele_migrations` history. Direct SQL uses `stele_resource_migrations`. MongoDB uses the `stele_migrations` collection. Keep the version plans and scripts together. Missing or modified applied versions and interrupted changes require reconciliation before continuing.
- Stele recognizes older generated creation scripts. Running the standalone SQL or MongoDB scripts directly bypasses history. A pre-existing table or collection is marked `external` and left untouched. Check its schema or validator manually before use.

The generated tests run in memory by default. To exercise persistent adapters, set `STELE_TEST_DATABASE_URL` or `STELE_TEST_MONGODB_URL` to a disposable database with the schema already applied. The tests insert, update and delete records.

Use `bun run stele template add resource` to copy the CRUD templates into `.stele/templates/resource/`. Edit only the parts you need, such as `controller.ts.tpl`. These templates are separate from single-component templates because the controller must implement five actions.

### Project configuration and templates

`create-stele` 1.4.0 uses `defineConfig` in `stele.config.ts` for ORM projects. Other projects can use the same helper for type checking. The CLI imports this file as trusted project code, including during previews. Without a config it looks for `src/Application.ts`, infers the layout from `src/bootstrap/providers.ts` or `src/modules`, and defaults to memory.

```ts
import { defineConfig } from "stele-core/cli";

export default defineConfig({
  architecture: "hexagonal",
  persistence: "orm",
  drivers: ["orm", "mongodb"],
  templates: "./.stele/templates",
});
```

`architecture` accepts `base`, `module` and `hexagonal`. For example, `co Book` writes `src/controllers/BookController.ts`, `src/modules/book/book.controller.ts` or `src/infrastructure/http/BookController.ts`, respectively. `persistence` accepts `memory`, `database`, `orm` and `mongodb`. It selects the repository to generate. The hexagonal app's `PERSISTENCE_DRIVER` selects the active driver at runtime.

Run `bun run stele template list` to discover generators. Run `bun run stele template add controller` to copy the official template to `.stele/templates/controller/controller.ts.tpl`. Its local contents take precedence for both command forms. A registered controller must keep its named class export and a public `index` method.

To add a generator, create `.stele/templates/event/event.ts.tpl` with this content.

```text
export class {{name}} {
  readonly type = "{{kebab}}";
}
```

Run `bun run stele generate event UserCreated`. Base and hexagonal projects get `src/events/UserCreated.ts`. Modules get `src/modules/user-created/user-created.event.ts`. The renderer substitutes `{{name}}`, `{{className}}`, `{{camel}}`, `{{kebab}}`, `{{table}}`, `{{token}}`, `{{architecture}}` and `{{persistence}}`. Unknown variables abort generation. Template files are plain text and stay inside the project.

## Injection

Declare service classes in constructor order. Import `type Inject` from `stele-core` to check the declaration itself with `static readonly inject = [UserService] as const satisfies Inject<typeof UserController>;`. A service can depend on other services. List a service under `services` to start it even without a consumer. Keep constructors free of network and disk I/O. Inject `ConfigService` for application settings. The caller owns an explicitly supplied configuration instance.

| Check | What it catches |
| --- | --- |
| Strict TypeScript | At route registration, checks concrete tuples for the controller, nested services, route middleware, guards and validators. Missing, excess and incompatible entries fail. Optional parameters and compatible subclasses work. |
| `satisfies Inject<typeof MyClass>` | Checks the declaration, including components registered outside routes. Keep `as const` on multi-service tuples. |
| `app.start()` | Detects cycles, invalid classes and insufficient arguments for the runtime constructor arity. Sparse lists also fail at startup. |
| A request test | Exercises the actual service methods and catches business mistakes that structurally identical types can hide. |

**Common mistakes.** Swapping two services with identical public types can pass compilation and startup. Bun executes TypeScript without checking the tuple. Run `bun run typecheck` and avoid widening a class to `Component<T>` or casting through `any`. A missing required service can produce `UserController: declare constructor dependencies in static inject` at startup.

By default, Stele shares one instance of each resolved component for the lifetime of a run. Put the current user or other request data in `ctx.state`. Storing them on a controller field can mix concurrent requests.

### Application providers

Keep the port (`Directory`) and use case (`Greet`) in a module with no Stele imports. The composition code below connects them to an HTTP controller. With no language header, `GET /` returns `{"message":"Bonjour, Ada"}`.

```ts
// Application
interface Directory {
  name(id: string): string;
}

class Greet {
  constructor(private readonly users: Directory, private readonly greeting: string) {}
  run(id: string) {
    return this.greeting + ", " + this.users.name(id);
  }
}

// Composition
import { Application, Controller, HttpContext, RouteGroup, Token, bind, factory, value, type Router } from "stele-core";

const directory = new Token<Directory>("Directory");
const locale = new Token<string>("locale");
const greeting = new Token<string>("greeting");

class MemoryDirectory implements Directory {
  name(id: string) { return id === "1" ? "Ada" : "Guest"; }
}

class Welcome extends Controller {
  static readonly inject = [Greet] as const;
  constructor(private readonly greet: Greet) { super(); }
  show() { return { message: this.greet.run("1") }; }
}

class Routes extends RouteGroup {
  register(router: Router) { router.get("/", Welcome, "show"); }
}

class App extends Application {
  override readonly groups = [Routes];
  override readonly providers = [
    value(locale, "fr"),
    factory(greeting, (fallback, ctx) => {
      const language = ctx.headers.get("Accept-Language") ?? fallback;
      return language.startsWith("fr") ? "Bonjour" : "Hello";
    }, [locale, HttpContext]).request(),
    bind(directory, MemoryDirectory).transient(),
    bind(Greet, Greet, [directory, greeting]),
  ];
}
```

Use a single `Token<T>` instance per port. Names appear in diagnostics. A plain class such as `Greet` can also be a key. The first argument to `bind` selects the key, the second selects the implementation, and the list supplies its constructor arguments in order. To test the use case alone, call `new Greet({ name: () => "Ada" }, "Hi").run("1")`.

Declare providers on `Application`. Stele checks all dependencies before constructing modules, regardless of declaration order. Duplicate keys, missing providers and cycles fail during compilation. A separate inspection constructs singletons and their dependencies. Keep constructors and synchronous factories free of I/O.

Use `value` for caller-owned data reused across restarts. Stele manages `start` and `stop` for `Service` instances created by `bind` or `factory`. To reuse a service with its existing injection and overrides, pass its class as a dependency, for example `factory(directory, store => store, [DirectoryService])` if `DirectoryService` implements `Directory`.

### Request and transient scopes

Choose a lifetime on `bind` or `factory`. Scope selection returns a new definition.

| Declaration | When Stele creates the result |
| --- | --- |
| `.singleton()` (default) | Once during application compilation, unless a dependency needs the current request |
| `.request()` | On first use, shared within one request |
| `.transient()` | At each injection site, even twice in the same constructor |

Inject `HttpContext` to receive the same object passed to the action. In the example, `greeting` makes `Greet` and `Welcome` request-scoped automatically. This propagates through services, middleware and guards, including through transient dependencies. A transient alone leaves its consumer’s scope unchanged. A singleton therefore keeps the transient it received at startup.

Each stage resolves just before it runs. A controller can read state set by a guard. A rejected request skips the controller entirely. A factory reading `ctx.state` observes it at first resolution, so inject that key only after the state is ready. Modules, route groups, schema validators, readiness probes and quota stores must work at startup without a request.

Stele starts request services in dependency order and stops them in reverse order, including on failure. Transient services follow their consumer’s lifetime. For streaming responses, declare all producer work with `ctx.track(response, producer)` before returning. Cleanup waits for that work, and shutdown waits for cleanup. Without declared work, request resources are released as soon as the handler and middleware finish.

## HTTP

Register `get`, `post`, `put`, `patch`, `delete`, `head` or `options` inside `RouteGroup.register`. Registration closes when the group returns. Use prototype methods. A path has at most 128 segments. Parameter names start with an ASCII letter or underscore, then accept letters, digits, hyphens and underscores.

| Context | Use |
| --- | --- |
| `HttpContext<"/:id/:tab?/*rest">` | Use the group-relative pattern. The tab is optional and the final wildcard captures the suffix. |
| `ctx.params`, `ctx.query`, `ctx.pathname` | `/users/John%20Doe` gives `ctx.params.id === "John%20Doe"`. Decode once, handle malformed escapes and validate. Use `query.getAll()` for repeated keys. |
| `ctx.request`, `ctx.method`, `ctx.headers` | Access the Web request and metadata. |
| `ctx.requestId`, `ctx.state`, `ctx.validated` | Correlate a response, share request-local state and read transformed inputs. |
| `ctx.signal`, `ctx.draining` | Observe cancellation and cooperative shutdown. Use `ctx.track(response, producer)` for every asynchronous stream producer. |

Actions return JSON, text, a Web response or a promise of one. Returning `undefined` sends 204. A GET can serve HEAD without the body.

### Middleware and guards

```ts
import { Guard, type HttpContext, Middleware, type Next } from "stele-core";

class RequireJson extends Guard {
  allows(ctx: HttpContext) {
    return ctx.headers.get("accept") === "application/json";
  }
}

class Correlation extends Middleware {
  async handle(ctx: HttpContext, next: Next) {
    const response = await next.run();
    response.headers.set("x-correlation-id", ctx.requestId);
    return response;
  }
}
```

Pass `{ middleware: [Correlation], guards: [RequireJson] }` as route options. Middleware enters in application, module, group and route order. Guards follow in that order, then validation and the action. Built-in health endpoints bypass these business checks.

Call `next.run()` at most once or return a response immediately. Middleware resumes in reverse order. A repeated call throws. An uncaught ordinary error produces a generic 500. A guard returning `false` gives 403. Throw `HttpException.unauthorized()` for 401 and the default Bearer challenge. See [middleware examples](https://progchris2.github.io/stele/middleware/).

### Validation

Extend `Validator` and provide Standard Schema V1 entries for `body`, `params`, `query` or `headers`. Pass the validator class in the route options. The second type argument in `HttpContext<"/messages", MessageInput>` describes the transformed input. Only a body schema consumes JSON. Read `ctx.validated.body` afterwards.

Set `override readonly bodyRequired = true` to reject a missing body with 400 and publish `requestBody.required`. JSON `null` still goes through the schema. See the [complete Zod example and error response](https://progchris2.github.io/stele/validation/).

### HTTP errors

Throw a public problem from an action. Clients receive `application/problem+json`. Keep sensitive details out of messages.

```ts
import { HttpException } from "stele-core";

throw new HttpException({
  status: 404,
  type: "https://example.com/problems/account-not-found",
  title: "Account not found",
  detail: "No account exists for this identifier.",
  code: "ACCOUNT_NOT_FOUND",
});
```

### In-memory tests

```ts
import { Application, Controller, type HttpContext, RouteGroup, type Router } from "stele-core";

class HelloController extends Controller {
  greet(ctx: HttpContext<"/:name">) {
    return { message: "Hello, " + ctx.params.name + "!" };
  }
}

class HelloRoutes extends RouteGroup {
  override readonly prefix = "/hello";

  register(router: Router): void {
    router.get("/:name", HelloController, "greet");
  }
}

class App extends Application {
  override readonly groups = [HelloRoutes];
}

const app = new App();
await app.start();
try {
  const response = await app.fetch(new Request("http://local/hello/Stele"));
  const body = await response.json() as { message: string };
  if (body.message !== "Hello, Stele!") throw new Error("Unexpected response");
} finally {
  await app.stop();
}
```

Use `new App({ overrides: [new ServiceOverride(UserService, FakeUsers)] })` with a subclass for isolated tests. Both tokens resolve to the same instance within their effective scope. Use one override per service. Use `listen(0)` and `app.port` to exercise transport, quotas and metrics. Stop the application before changing modes.

## OpenAPI

Set `docs.responseSchema` for JSON responses and pass `{ securitySchemes }` as the second argument to `catalog.openApi`. Match scheme names to guard class names. Once one guard on a route has a scheme, all guards on that route need one. An incomplete mapping raises a configuration error. The generated operation requires all schemes together.

Use `const catalog = await app.inspect()` and `catalog.openApi({ title: "Users", version: "1.0.0" })`. Inspection uses the active catalog or constructs and registers components without starting services on a stopped app. List handlers with `catalog.routes`. Add summaries, tags and status descriptions in `docs` on each route.

[OpenAPI 3.1.1 export](https://progchris2.github.io/stele/openapi/) expands optional paths into up to 32 variants. Wildcards produce an empty variant and one with `x-stele-wildcard`. Ambiguous patterns fail. Standard JSON Schema input converters target `draft-2020-12`. Resolve references first. Without a converter, `x-stele-validation` identifies validated inputs. Document auth and response shapes explicitly. The framework never exposes the contract automatically.

## Operations

Routes default to the smaller of 16,384 bytes and the server limit. Configure both `maxBodyBytes` on a route and `transport.maxRequestBodyBytes` on the server for larger requests. Disable `transport.bufferRequestBody` for streaming and read `ctx.streamBody()`. Its optional byte limit can only lower the route ceiling.

| Option | Environment | Default | Values |
| --- | --- | --- | --- |
| `listen(port)` | `PORT` | 4444 | 0–65535, 0 selects a free port |
| — | `HOST` | `127.0.0.1` | Bind address |
| `transport.maxRequestBodyBytes` | `MAX_REQUEST_BODY_BYTES` | 16384 | Positive safe integer bytes on the network |
| `transport.bodyTimeoutMs` | — | 5000 | Positive safe integer ms when buffering request bodies |
| `transport.idleTimeoutSeconds` | — | 10 | 0–255 s for Bun.serve and request sockets |
| `transport.bufferRequestBody` | — | `true` | Boolean; `false` streams bodies directly to handlers |
| `transport.tls` | — | — | TLS options forwarded to `Bun.serve` |
| `formatError` | — | — | `(problem, headers) => Response`; defaults to `application/problem+json` |
| `onError` | — | — | `(error, requestId)` for unexpected errors, excluding `HttpException` |
| — | `METRICS_PORT` | 0 | 0 disables, 1–65535 on loopback |
| `health` | — | `true` | Boolean, enables both health routes |
| `probeBudgetMs` | — | 750 | 1–2147483647 ms per probe |
| `probeCacheMs` | — | 250 | 0–2147483647 ms |
| `startupTimeoutMs` | — | 30000 | 1–2147483647 ms |
| `shutdownTimeoutMs` | — | 10000 | 1–2147483647 ms per phase |
| `rateLimit` | — | — | Off unless `limit` and `windowMs` are positive safe integers |
| `rateLimit.maxClients` | — | 10000 | Positive safe integer, local store only |
| `rateLimit.excludeHealth` | — | `false` | Boolean, built-in GET probes only |
| `rateLimit.trustedProxies` | — | `[]` | Literal IP addresses |
| `security.cors` | — | `true` | Boolean; `false` disables built-in CORS checks, preflight and `Access-Control-*` rewriting |
| `security.rejectDisallowedOrigins` | — | `true` | Boolean; `false` omits `Access-Control-Allow-Origin` instead of returning `403` |
| `security.allowedOrigins` | `CORS_ALLOWED_ORIGINS` | `[]` | Comma-separated HTTP(S) origins or `*` alone |
| `security.credentials` | `CORS_ALLOW_CREDENTIALS` | `false` | Boolean, requires explicit origins for credentialed CORS |
| `security.allowedMethods` | `CORS_ALLOWED_METHODS` | `GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS` | Comma-separated methods |
| `security.allowedHeaders` | `CORS_ALLOWED_HEADERS` | `Content-Type, Authorization, X-Request-ID` | Comma-separated header names |
| `security.contentSecurityPolicy` | `HTTP_CONTENT_SECURITY_POLICY` | `default-src 'none'; frame-ancestors 'none'` | Nonempty printable ASCII |
| `security.permissionsPolicy` | `HTTP_PERMISSIONS_POLICY` | `camera=(), microphone=(), geolocation=()` | Nonempty printable ASCII |
| `security.strictTransportSecurity` | `HTTP_STRICT_TRANSPORT_SECURITY` | `false` | Omit to disable, otherwise supply an HSTS policy |
| — | `NODE_ENV` | `development` | `production` enables filtered structured logs |
| — | `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

Supplying `security` replaces the environment policy. Keep credentials and personal information out of logs. Read `app.metrics` or use the loopback metrics listener. Since 1.1.0, internal timing for private JSON and 204 results ends at handoff to Bun. Use client timings for complete delivery.

By default counters live in one process. A shared `QuotaStore.consume(client, rule)` must atomically return zero or a retry delay in milliseconds. Use only controlled proxy addresses. Exemptions cover only GET on the built-in health paths. Protect those paths at the edge. See [configuration and quotas](https://progchris2.github.io/stele/configuration/).

## Extensions

External `stele-*` packages integrate solely through the public `stele-core` entry point (`Module`, `Service`, `RouteGroup`, `Controller`, `Middleware`, `Guard`, `Probe`, `Validator`, `Token`/`bind`/`factory`/`value`). Declare `stele-core` in `peerDependencies` (for example `"stele-core": "^1.2.0"`) so the host application and extension share a single runtime instance.

Use `STELE_EXTENSION_API_VERSION` (`1`), `isCompatibleCoreVersion(coreVersion, requiredRange)`, and `assertCoreCompatibility(manifest)` to verify the installed host version. Pass a second version argument only for explicit compatibility checks. Breaking changes to the extension contract increment `STELE_EXTENSION_API_VERSION` and the `stele-core` major version.

## Experimental transports

The `transports` array defaults to empty. The singular `transport` option still configures HTTP. Core works on its own. The optional, private `stele-transport` package provides in-memory test clients for unary calls, sessions and streams. Use both local archives together or use the workspace. Compatibility with published Core packages remains unverified.

Existing adapters need no migration. The experimental `TransportHost.accepting?.()` reports whether Core can admit work, and network listeners can use `host.sessionMetrics` for connection and queue counters. The private `stele-tcp` adapter requires admission support. Use matching local archives of Core, `stele-transport` and `stele-tcp` from the same checkout.

| Call | What starts | What you can use |
| --- | --- | --- |
| `inspect()` | Compiles declarations and dependencies without starting services or opening adapters | A `Promise<RouteCatalog>` containing only HTTP routes |
| `start()` with either value of `httpListen` | Services and adapters in memory, no sockets | `fetch()`, `ready()` and local clients. `app.port` is undefined |
| `listen(port?)` with `httpListen: true` (default) | HTTP, configured metrics and any adapters | HTTP alone or alongside adapters. Use `listen(0)` for a free HTTP port and read `app.port` |
| `listen()` with `httpListen: false` | Adapters only, including at least one endpoint of kind `listener` | Adapter traffic, in-memory `fetch()` and `ready()`. No HTTP or metrics socket |

With HTTP disabled, passing a port or listening with only local adapters fails. Use `start()` for local test clients alone. Core rejects conflicting fixed ports before acquisition. An endpoint of kind `http` reserves a path during inspection and needs an upgrade policy and adapter to serve WebSocket traffic. The handshake, HTTP routes and SSE streams share the application port.

Declare an upgrade on a literal absolute path without empty segments or a trailing slash (except for `/`). Inspection rejects paths such as `/ws/` and `/one//two`. A request must match the declared path exactly, even when the HTTP router would consider two paths equivalent.

### Real-time examples

The private `stele-sse` package streams an HTTP response and tracks producer cleanup. Its browser and Bun clients can resume after a snapshot. Authorize every connection, validate the cursor for that stream and request a fresh snapshot with `reset` when continuity is lost. Vigie demonstrates bounded replay with Redis.

The private `stele-websocket` package uses `stele-transport`. Declare the exact origins in both the HTTP security policy and the upgrade policy. An `UpgradeHandshake` returns the authenticated tenant, subject and expiry. Set `transport.maxPayloadLength` (65,536 bytes by default) and `transport.backpressureLimit` (262,144 bytes) for the shared Bun listener. The adapter limits each session's outgoing queue separately. On withdrawal it closes sessions and cancels their operations. Reconnecting clients must authenticate again and check the outcome of unanswered writes.

From a repository checkout with Bun 1.4.2, Node.js and Docker running, run the installed examples with the following commands. The private test packages stay outside the release candidates.

```sh
bun install --frozen-lockfile
(cd packages/stele-websocket && bun run playwright install chromium --only-shell)
docker pull redis@sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99
bun run realtime:browser
bun run realtime:load
```

`realtime:browser` exercises Vigie and the reservation demo in Bun and Chromium. `realtime:load` measures WebSocket calls and shutdown on loopback. Run `bun run benchmark:load --runs=3` separately for HTTP.

### Message operations

Use `operation({ name, parse, handler, access })` from `stele-core`. Share the binding across adapters to enforce the same policy on every call and session message. Set `access` to an `OperationPolicy` class or explicitly to `"public"`. HTTP guards apply only to HTTP. An adapter supplies the authenticated principal. Never trust an identity in the message. Protected operations require a principal and an explicit `true` from `allows(input, ctx)` before Core invokes the handler.

Core snapshots the input before calling `parse`. Send Bun-serializable data and avoid relying on custom prototypes. Uncloneable input and parser failures produce `invalid`. Validate the snapshot before using it. Each message gets its own operation context and request-scoped providers. Application singletons are shared with HTTP. A message dependency on `HttpContext`, even indirectly, fails during compilation.

Each transport accepts up to `maxInFlight` concurrent operations (default 64, positive safe integer). Excess calls fail immediately with `overloaded`. A slot stays occupied through cleanup, even if cancellation has ended the caller's wait. Observe `ctx.signal` for cancellation and `ctx.draining` for withdrawal. Core exposes failures through `OperationError.code` and omits the original error and stack. Transport metrics group outcomes by declared transport, without message data or identities. Keep sensitive data out of names and logs.

### Streaming operations

Declare a stream with `streamOperation({ name, parse, handler, access })`. Extend `StreamHandler<I, O>` and implement `async handle(call: OperationStream<I, O>, ctx: OperationContext)`. Core opens one injection scope for the entire call. For a protected stream, set `access: { open: OpenPolicy, message: MessagePolicy }`. Core checks the authenticated principal and `OperationPolicy<void>` before it invokes the handler. Each read copies and parses one value and runs `OperationPolicy<I>` before delivering it. Public streams require `access: "public"`.

Read `call.input` with `for await` and await every `call.send(output)`. One read and one write may run concurrently. Output requires an authorized input or observed end of an empty input. A server subscription must supply exactly one request and check its resource before emitting any data. A failed parse or denied message ends the stream, even if the handler catches the error. Previously delivered output remains visible.

Adapters route bindings marked `stream: true` to `host.dispatchStream(name, { input, send }, meta)`. Check for that optional method at opening when declaring any streams. Unary routes continue to use `host.dispatch`. Drivers must interrupt blocked I/O on cancellation and release the source on iterator `return()`. Core copies each output and retains the shared `maxInFlight` slot until the handler, pending I/O, iterator cleanup and scoped services have all settled.

## Lifecycle

1. Inspect or start the application. Start services after their dependencies. Release partial acquisitions on failure.
2. Use `start()` in memory or `listen()` for network traffic. Admission opens once all required listeners have started. A fatal listener failure withdraws admission across the application and triggers shutdown. Check `ready()` or the HTTP health routes. Readiness combines `acceptsTraffic()` with the registered `Probe.check()` results.
3. Await `stop()` to withdraw readiness and signal draining. Requests, tracked producers, probes and adapter work share a drain deadline. Forced HTTP socket closure has an additional safety window.
4. Services stop in reverse order with a separate cleanup budget. If shutdown fails and `hasPendingWork()` remains true, wait for the work to settle and retry `stop()` before restarting. A timeout cannot stop code that ignores cancellation. Use a supervisor for work that never settles.
