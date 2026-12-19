# Stele Database 0.1.0

Use an injectable SQL service, a typed query builder and repositories with SQLite, PostgreSQL and MySQL. The default adapter uses Bun SQL. It requires Bun 1.4.2 or newer and shares the application's `stele-core@^1.1.1` installation. The SQL package works independently of the ORM, MongoDB and View.

## Installation

For applications using the npm release, install the matching packages together.

```sh
bun add stele-core@^1.1.1 stele-database@0.1.0
```

For a local candidate before publication, build the archive from the repository root.

```sh
mkdir -p dist
(cd packages/stele-database && bun pm pack --destination ../../dist)
```

In an application with a compatible Core version, run `bun add /path/to/stele/dist/stele-database-0.1.0.tgz`. Keep one copy of Core for dependency injection. The following example uses an in-memory database and needs no external server.

## Inject the service

Set `DATABASE_URL` in the environment or supply a `ConfigService`. This example runs in memory with SQLite.

```ts
import { Application, ConfigService, Service } from "stele-core";
import { DatabaseProbe, DatabaseService } from "stele-database";

class Users extends Service {
  static readonly inject = [DatabaseService] as const;

  constructor(private readonly db: DatabaseService) {
    super();
  }

  override async start() {
    await this.db.query("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)");
    await this.db.transaction(async (tx) => {
      await tx.table<User>("users").insert({ id: 1, name: "Ada" });
      console.log(await this.find(1));
    });
  }

  async find(id: number) {
    return this.db.table<User>("users").where("id", id).first();
  }
}

type User = { id: number; name: string };

class App extends Application {
  override readonly services = [Users];
  override readonly probes = [DatabaseProbe];
}

const app = new App({
  config: new ConfigService({ DATABASE_URL: "sqlite://:memory:" }),
});
await app.start();
try {
  console.log(await app.ready());
} finally {
  await app.stop();
}
```

Stele shares one instance per application run. Inspection opens no connections. Startup executes `SELECT 1` and fails if the database is unavailable. Registering `DatabaseProbe` also includes this check in `app.ready()` and `/health/ready`. Shutdown rejects new work and waits for admitted operations before closing the connection or pool.

## Repositories

Extend `Repository<Row>` to share access to one table. Stele injects `DatabaseService` through the inherited constructor. Inject the concrete repository into a service or controller. The table name shorthand uses the row's `id` field as its primary key.

```ts
import { Service } from "stele-core";
import { Repository } from "stele-database";

type User = { id: number; name: string; email: string };

export class UserRepository extends Repository<User> {
  readonly table = "users";

  findByEmail(email: string) {
    return this.findOneBy({ email });
  }

  search(prefix: string) {
    return this.query()
      .select("id", "name")
      .where("name", "like", prefix + "%")
      .orderBy("name")
      .get();
  }
}

export class Directory extends Service {
  static readonly inject = [UserRepository] as const;

  constructor(private readonly users: UserRepository) {
    super();
  }

  lookup(email: string) {
    return this.users.findByEmail(email);
  }
}
```

| Method | Result |
| --- | --- |
| `findById(id)`, `findOneBy(criteria)` | One row or `undefined`. Use a unique criterion when the match must be deterministic. |
| `findAll()`, `findBy(criteria)` | All matching rows, with no implicit ordering. |
| `count(criteria?)` | Number of matching rows. Omit the argument to count all rows. |
| `paginate(page, perPage?)` | A page ordered by ascending primary key. The default page size is 20. |
| `create(values)`, `update(id, changes)`, `delete(id)` | Affected row count. |
| `createReturning(values)` | One inserted row including its primary key and defaults. Uses the builder's `insertReturning` method. |

Criteria are nonempty objects of column equalities combined with AND. Use `this.query()` for more complex filters, joins, projections or custom ordering. It returns a fresh typed builder for the table. The `Row` type describes database values. Results are plain rows without entity hydration.

For a different primary key, specify its name in both the type and the table definition. TypeScript checks the name and infers the argument of `findById`, `update` and `delete`.

```ts
class TeamRepository extends Repository<{ code: string; title: string }, "code"> {
  readonly table = { name: "teams", primaryKey: "code" } as const;
}
```

Use one non-null primary key backed by a database constraint. Updates reject changes to the key. Pass explicit application-approved fields to writes. The database enforces required columns and defaults.

### Transactions across repositories

Use the same injected `DatabaseService` for the transaction and the repositories. Await all work in the callback. A rejection rolls back the changes across both tables.

```ts
await db.transaction(async () => {
  await users.update(1, { name: "Ada Lovelace" });
  await teams.create({ code: "eng", title: "Engineering" });
});
```

You can also bind a repository explicitly with `new UserRepository(tx)` inside a transaction. The handle expires when the callback settles. For tests, construct a repository with an isolated session or use `new ServiceOverride(UserRepository, TestUserRepository)` with a subclass.

## Query builder

Start with `db.table<Row>(name)` or `tx.table<Row>(name)`. Both implement `DatabaseSession`. The builder defers SQL generation until execution. Each clause returns a new builder, so a service can reuse a base query across requests.

```ts
import type { DatabaseSession } from "stele-database";

type Account = { id: number; name: string; score: number | null };

async function leaderboard(db: DatabaseSession, page: number) {
  const accounts = db.table<Account>("accounts");
  const ranked = accounts.whereNotNull("score").where("score", ">=", 10);
  return ranked
    .select("id", "name", "score")
    .orderBy("score", "desc")
    .orderBy("id")
    .paginate(page, 20);
}
```

- `get()` returns an array. `first()` returns one row or `undefined`. A projection such as `select("name")` narrows the result to that field.
- `where("id", 1)` and `where({ id: 1, name: "Ada" })` use equality. Multiple object fields use AND. Comparisons support `=`, `!=`, `<>`, `<`, `<=`, `>`, `>=`, `like` and `not like`. Filters combine in chain order, so `where(A).orWhere(B).where(C)` means `(A OR B) AND C`.
- `whereNull` and `whereNotNull` test for null. Equality and inequality with null use the same SQL predicates. `whereIn("id", [])` matches no rows.
- `orderBy` appends a sort key. Use `limit` and `offset` for a window, or `paginate(page, perPage)` for `{ data, total, page, perPage, lastPage }`. Pages start at 1 and default to 20 rows. Pagination replaces the window and runs a count followed by a read. Concurrent writes can affect the two results. Use a unique tie-breaker for stable ordering.
- `count()`, `count("score")`, `sum("score")`, `avg("score")`, `min("score")` and `max("score")` aggregate all filtered rows, ignoring projection, ordering and pagination. Only `count` returns zero for an empty set. Sums and averages use JavaScript numbers. Use explicit SQL when exact decimal precision is required.

### Joins and projections

Use `join` for an inner join or `leftJoin` to retain unmatched base rows. The left key defaults to the base table and the right key to the joined table. Use `table.column` to qualify other references. By default only base columns are returned. Aliases avoid collisions.

```ts
const articles = await db.table<User>("users")
  .leftJoin("posts", "id", "author_id")
  .select({ author: "name", title: "posts.title" })
  .get();
```

The base column `author` is inferred as a string. Qualified columns like `posts.title` have type `unknown` because the builder has no related schema. A left join can return null for unmatched columns.

### Writes

```ts
await db.transaction(async (tx) => {
  const users = tx.table<User>("users");
  await users.insert([{ id: 2, name: "Ben" }, { id: 3, name: "Cara" }]);
  await users.where("id", 2).update({ name: "Benjamin" });
  await users.where("id", 3).delete();
});
```

`insert`, `update` and `delete` return the driver's affected row count. Batch inserts require the same columns on every row. Updates and deletes require at least one filter. Writes reject read-only clauses like joins, sorting and pagination. Use application-controlled fields for writes and select user-configurable columns from an allowlist.

Use `await tx.table<User>("users").insertReturning({ name: "Ada" }, "id")` for one complete inserted row. An empty object requests database defaults for every column. SQLite and PostgreSQL use `RETURNING *`. On MySQL, run this operation or `createReturning` inside a transaction so the insert and lookup stay together. Supply the primary key or use an auto-increment column. MySQL adapters must return the generated key in the statement's `QueryResult.insertId` for the latter.

### Execution boundary

`QueryBuilder.from<Row>(executor, table)` works with any `DatabaseExecutor` reporting `sqlite`, `postgres` or `mysql`. The builder quotes simple identifiers (ASCII letters, digits and underscores, starting with a letter or underscore) and binds values separately. Use `toSQL()` to inspect the SELECT statement as `{ sql, parameters }`. Parameters may contain private data. Use `query()` for engine-specific expressions.

## SQL and parameters

| Engine | Example DATABASE_URL | db.dialect | Parameters |
| --- | --- | --- | --- |
| SQLite | `sqlite://:memory:` or `sqlite://./app.sqlite` | `sqlite` | `?` |
| PostgreSQL | `postgresql://localhost/app` | `postgres` | `$1`, `$2` |
| MySQL | `mysql://localhost/app?sslmode=require` | `mysql` | `?` |

Pass one trusted SQL statement to `query<Row>(sql, parameters)`. Bind all user values separately. Select dynamic identifiers such as table names from an allowlist. The driver receives the original SQL, including engine-specific syntax. Bound values can be strings, numbers, bigints, booleans, byte arrays or null. Use the representation supported by the target column.

The result contains `rows` and `count`. For reads, count is the number of returned rows. For writes without returned rows, it is the driver's affected row count. The generic parameter describes the expected row shape. It provides no runtime validation.

## Transactions

Await each operation inside `db.transaction(async (tx) => ...)`. The callback result is returned after commit. Throw or reject to roll back. Pass `tx` to code accepting a `DatabaseExecutor`, or use the same injected service across asynchronous calls as in `find` above. Other requests stay outside the transaction. SQLite queues them until the transaction ends. Keep callbacks short.

A transaction executor expires when its callback settles. Nested `transaction` calls are rejected. A reusable operation can call `db.withTransaction(work)` to join the current transaction or start one when needed. Only the outer owner commits or rolls back. Let errors propagate to the owner to roll back all changes. Use the callback API for transaction control and avoid manual `BEGIN`, `COMMIT` and `ROLLBACK` statements on a pool.

## Replace the adapter

The default `BunSqlAdapter` uses Bun SQL. Supply a class with a static `connect(url)` or an object implementing `DatabaseAdapter`. Apply the override to share the replacement with the readiness probe and all consumers.

```ts
import { ServiceOverride } from "stele-core";
import { DatabaseService, type DatabaseAdapter } from "stele-database";

function useAdapter(adapter: DatabaseAdapter) {
  class CustomDatabase extends DatabaseService {
    static override readonly adapter = adapter;
  }

  return new ServiceOverride(DatabaseService, CustomDatabase);
}
// Pass { overrides: [useAdapter(myAdapter)] } to your application.
```

Each call to `connect` owns its resources until it returns a `DatabaseConnection`. Clean up on connection failure. The connection supplies a dialect, query execution, transactions pinned to one session, and close. Stele owns the returned connection and closes it even if the startup check fails.

## Migration and tests

Opt in by injecting the service or a concrete repository. Schemas, migrations and entity mapping remain application-owned.

The default SQLite adapter enables and verifies [foreign keys on each connection](https://www.sqlite.org/foreignkeys.html#fk_enable) before the first query or transaction. Writes that previously created orphans can now fail. Before upgrading an existing file, run `PRAGMA foreign_key_check` or use the ORM's `migration:status`. Resolve any reported rows explicitly. Starting the service never scans or deletes historical data. Custom adapters remain responsible for their own connection settings.

Run `bun run --cwd packages/stele-database test` from the repository root. SQLite runs in memory. Set `STELE_TEST_POSTGRES_URL` and/or `STELE_TEST_MYSQL_URL` to test disposable databases as well. Tests create and drop uniquely named tables.
