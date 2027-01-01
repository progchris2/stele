# Stele ORM 0.1.0

Define SQL tables with TypeScript classes and static configuration. Inspect entity metadata without a database connection, environment variables or decorators. Inspection never calls the entity constructor. Hydration calls it once per valid row. The mapper converts rows and the repository handles persistence.

## Installation

Use Bun 1.4.2 or newer. Install the ORM alongside [Stele Core](https://www.npmjs.com/package/stele-core) and [Stele Database](https://www.npmjs.com/package/stele-database) so the application and its repositories share the same service classes. The ORM supports SQLite, PostgreSQL and MySQL.

For the npm release, run this command in the application directory.

```sh
bun add stele-core@^1.1.1 stele-database@^0.1.0 stele-orm@0.1.0
```

To try a candidate before publication, build just the ORM archive from the Stele repository root.

```sh
mkdir -p dist
(cd packages/stele-orm && bun pm pack --ignore-scripts --destination ../../dist)
```

Then install that file in your application with both peers from npm. Replace the archive path with your local path.

```sh
bun add stele-core@^1.1.1 stele-database@^0.1.0 /path/to/stele/dist/stele-orm-0.1.0.tgz
bun run stele-orm --help
```

## Declare entities

```ts
import { Column, Entity, Relation, type InferColumns } from "stele-orm";

class User extends Entity {
  static readonly table = "users";
  static readonly columns = {
    id: Column.integer().primary().autoIncrement(),
    name: Column.string(100),
    email: Column.string(255).unique(),
    active: Column.boolean().default(true),
    createdAt: Column.datetime().name("created_at").defaultNow(),
  };
  static readonly relations = {
    posts: Relation.hasMany(() => Post, "userId"),
    profile: Relation.hasOne(() => Profile, "userId"),
  };

  declare id: number;
  declare name: string;
  declare email: string;
  declare active: boolean;
  declare createdAt: Date;
  declare posts?: Post[];
  declare profile?: Profile | null;
}

class Post extends Entity {
  static readonly table = "posts";
  static readonly columns = {
    id: Column.integer().primary(),
    userId: Column.integer().name("user_id"),
    content: Column.text().nullable(),
  };
  static readonly relations = {
    author: Relation.belongsTo(() => User, "userId"),
    comments: Relation.hasMany(() => Comment, "postId"),
  };

  declare id: number;
  declare userId: number;
  declare content: string | null;
  declare author?: User | null;
  declare comments?: Comment[];
}

class Profile extends Entity {
  static readonly table = "profiles";
  static readonly columns = {
    id: Column.integer().primary(),
    userId: Column.integer().name("user_id").unique(),
  };

  declare id: number;
  declare userId: number;
}

class Comment extends Entity {
  static readonly table = "comments";
  static readonly columns = {
    id: Column.integer().primary(),
    postId: Column.integer().name("post_id").index(),
  };

  declare id: number;
  declare postId: number;
}

type UserFields = InferColumns<typeof User.columns>;
const schema = User.metadata();
console.log(schema.table, schema.primaryKey.property); // users id
console.log(schema.columns.createdAt.name); // created_at
console.log(schema.relations.posts.target().table); // posts
```

Call `User.metadata()` on the concrete class to check its declared properties against the column types with strict TypeScript. `InferColumns<typeof User.columns>` also gives the data shape independently of methods and relations. The `declare` fields produce no JavaScript and initialize no values.

## Column definitions

| Factory | Entity property | Details |
| --- | --- | --- |
| `Column.integer()` | `number` | SQLite accepts safe JavaScript integers. PostgreSQL and MySQL require signed 32-bit values from −2,147,483,648 through 2,147,483,647 for generated defaults and mapped writes. |
| `Column.float()` | `number` | Finite defaults only. |
| `Column.string(length)` | `string` | Positive integer length, 255 by default. |
| `Column.text()` | `string` | No declared length limit. |
| `Column.boolean()` | `boolean` | Supports both true and false defaults. |
| `Column.datetime()` | `Date` | A fixed date is captured as a UTC ISO string in metadata. |

Each modifier returns a new declaration. Reuse an existing column safely across classes.

- `.name("created_at")` overrides the SQL name. By default it matches the TypeScript property.
- `.primary()` marks the single required, non-null primary key. Use `.autoIncrement()` only on an integer primary key without a default.
- `.unique()` records a uniqueness constraint. `.nullable()` adds null to the value type.
- `.references(() => User)` requests a foreign key to the primary key of `User` and ensures the referencing column is indexed.
- `.index()` requests a non-unique, single-column [index](#relation-indexes). It preserves the property type and creates no foreign key.
- `.default(value)` records a typed literal. Use `.nullable().default(null)` for a null literal. `.defaultNow()` records a datetime expression. Inspection never evaluates that expression.

## Inspect metadata

The first successful `metadata()` call caches a frozen snapshot for that class. Define the schema before inspection. The `columns` record is keyed by property. Its entries contain both `property` and the physical column `name`. The `primaryKey` entry references the same column metadata. The column record can be serialized as JSON. An absent default, a literal `{ kind: "value", value: ... }` and `{ kind: "now" }` are distinct.

Use simple identifiers with ASCII letters, digits and underscores, beginning with a letter or underscore. Inspection rejects duplicate physical names ignoring case, ambiguous keys, invalid identifiers and collisions with prototype members or relations.

Relations store a deferred class reference. Call `target()` after the classes are defined to resolve a target, including a self-reference. Inspecting metadata and resolving a class never fetch rows. Use a mapped **property name** for the foreign key. Inspection checks local keys and resolving the target checks keys on that class.

## Map rows and entities

Use the `User` class above with a reusable `EntityMapper`. Pass the current session's `db.dialect` when working with a database. The default dialect is `sqlite`.

```ts
import { EntityMapper } from "stele-orm";

const mapper = new EntityMapper(User, "sqlite");
const ada = mapper.hydrate({
  id: "1",
  name: "Ada",
  email: "ada@example.com",
  active: 1,
  created_at: "2026-03-29 01:45:24.531",
});

console.log(ada instanceof User); // true
console.log(ada.active); // true
console.log(ada.createdAt.toISOString()); // 2026-03-29T01:45:24.531Z
console.log(mapper.columnName("createdAt")); // created_at
console.log(mapper.toRow({ active: false })); // { active: false }
```

`hydrate(row)` requires every mapped SQL column, including nullable columns. It ignores extra columns and never resolves relations. It validates the row before calling the no-argument constructor, so instance fields, private fields and methods work normally. Keep constructors free of I/O. Use the Query Builder directly for partial projections.

`hydrateMany(rows)` preserves order and creates independent instances. `toRow(entity)` exports only mapped fields, including the primary key when present. For updates, pass just the fields to change. Omitted properties stay absent so the database can supply defaults. Explicit `undefined`, unknown keys in a plain object and null in a required column are rejected.

The mapper performs no queries. With a started `DatabaseService` or a transaction and an existing table, use the Query Builder for reads and writes.

```ts
import type { DatabaseSession } from "stele-database";

async function deactivate(db: DatabaseSession, id: number) {
  const users = new EntityMapper(User, db.dialect);
  const query = db.table(users.metadata.table).where(users.columnName("id"), id);
  await query.update(users.toRow({ active: false }));
  const row = await query.first();
  return row && users.hydrate(row);
}
```

### Conversion rules

| Column | Read from SQL | Write from an entity |
| --- | --- | --- |
| Integer | Safe integer, bigint within the safe range, or signed decimal integer string | Safe JavaScript integer |
| Float | Finite number or decimal string, including exponent notation | Finite number |
| Boolean | Boolean, numeric 0 or 1, or strings `0`, `1`, `t`, `f`, `true`, `false` ignoring case | Boolean |
| String and text | Strings only, respecting declared length | Same |
| Datetime | A copied `Date` or SQL/ISO timestamp with seconds | Valid `Date` serialized in UTC |

Timestamps without an offset are interpreted as UTC. Fractions beyond millisecond precision are truncated. SQLite and PostgreSQL receive UTC ISO strings. MySQL receives `YYYY-MM-DD HH:mm:ss.SSS` in UTC. Use `DATETIME(3)` or finer to retain milliseconds. For PostgreSQL use `TIMESTAMPTZ` to preserve the instant.

## Entity repositories

Use the `User` class above with a matching table and a [configured DatabaseService](https://github.com/progchris2/stele/blob/stele-database-v0.1.0/packages/stele-database/README.md#inject-the-service). Inject `UserRepository` into a service or controller through `static readonly inject = [UserRepository] as const`. It inherits its own `DatabaseService` dependency. For standalone use, construct it with a started service.

```ts
import { EntityRepository } from "stele-orm";
import type { DatabaseService } from "stele-database";

class UserRepository extends EntityRepository<User> {
  readonly entity = User;

  findByEmail(email: string) {
    return this.findOneBy({ email });
  }
}

async function example(db: DatabaseService) {
  const users = new UserRepository(db);
  const ada = await users.create({ name: "Ada", email: "ada@example.com" });
  console.log(ada.id, ada.active, ada.createdAt.toISOString());

  const found = await users.findByEmail(ada.email);
  if (!found) return;
  found.name = "Ada Lovelace";
  const saved = await users.save(found);
  await users.update(saved.id, { active: false });
  await users.delete(saved.id);
}
```

Use entity property names such as `createdAt` in criteria and writes. The mapper translates them to SQL names such as `created_at`. Criteria are nonempty equality filters combined with AND. Reads leave relations unloaded unless requested explicitly.

| Method | Result |
| --- | --- |
| `findById(id)`, `findOneBy(criteria)` | A hydrated entity or `undefined`. |
| `findAll()`, `findBy(criteria)` | An array of entities without implicit ordering. |
| `count(criteria?)` | Number of matching rows. |
| `paginate(page, perPage?)` | A page with hydrated `data`, ordered by primary key. Pages start at 1 and default to 20 items. |
| `create(values)` | A new entity with the inserted primary key and database defaults. |
| `update(id, changes)` | A freshly loaded entity or `undefined` for a missing key. The key is immutable. |
| `delete(id)` | Number of deleted rows. |
| `save(entity)` | A fresh entity after inserting a new instance or updating a tracked one. |

Omit generated IDs. Supply required fields and any manually assigned key. On MySQL, a key must be supplied or generated by auto-increment. Use the same defaults in the database and entity definition. The database supplies omitted values.

### Saving changes

Keep the instance returned by `save`. The repository leaves the input untouched. For example, `const stored = await users.save(draft)` inserts a new `User` and returns a tracked instance. Saving the original draft again requests another insert.

Each repository instance tracks the mapped values it hydrated in a weak map. Saving a tracked entity writes only fields that changed since hydration, then reads the current row. A missing row or modified key raises an error. Concurrent changes to the same field still follow the last write. For detached data or a different repository instance, use `update(id, changes)` to target an existing row explicitly.

### Transactions and custom queries

With `DatabaseService`, the repository runs each write that returns an entity and its hydration in one transaction. Inside `db.transaction`, repositories using that service join the caller's transaction. You can also construct `new UserRepository(tx)` for that callback. Let errors propagate to the transaction owner to roll back. Discard results from a rolled-back transaction.

For custom reads, `this.query()` exposes the underlying Query Builder with physical column names. Call `this.hydrate(row)` on each complete row to track it for later saves. Use `this.mapper.columnName(property)` to resolve aliases. Keep partial projections as plain rows.

## Load relations

The declarations above describe how to match rows by a single primary key. Use compatible types on both sides. For `hasOne`, enforce uniqueness in the database.

| Declaration | Match | Loaded value |
| --- | --- | --- |
| `User.posts` with `hasMany` | `User.id` to `Post.userId` | `Post[]` in primary key order, empty when there are no matches |
| `User.profile` with `hasOne` | `User.id` to `Profile.userId` | `Profile` or `null`. Multiple matches raise an error. |
| `Post.author` with `belongsTo` | `Post.userId` to `User.id` | `User` or `null` for a missing target or null key |

Pass `{ with: [...] }` to `findById`, `findAll`, `findBy`, `findOneBy` or `paginate`. Paths use the names in `static readonly relations`. TypeScript checks literal paths, including nested segments. Use `as const` when storing a list of paths in a variable. The repository validates all paths before the first query.

```ts
const authors = await users.findBy({ active: true }, {
  with: ["posts.comments", "profile"],
});
const page = await users.paginate(1, 20, { with: ["posts"] });

// Load one existing instance or a whole list in place.
const ada = await users.findByEmail("ada@example.com");
if (ada) await users.load(ada, "posts", "profile");
await users.load(page.data, "profile");
```

Only the selected paths are traversed. For example, `posts.comments` loads posts and their comments while `post.author` stays undefined. Reading a property runs no SQL. Calling `load` refreshes the requested branches and returns the same instance or array. It leaves unrelated branches alone. Associated rows are real class instances. References to the same author within a single `belongsTo` load can share an instance.

### Avoid N+1 queries

Request a relation for the whole list in one call. The loader groups non-null keys and issues one parameterized query per batch of up to 500 distinct keys. It reuses shared path prefixes and skips empty branches. Each level batches across all the parents for that path.

MySQL matches string and text keys using the **target column's collation**. For example, `Stèle` matches `stele` under `utf8mb4_0900_ai_ci` and stays distinct under `utf8mb4_0900_as_cs`. A forward lookup uses the child's foreign key column. A `belongsTo` lookup uses the parent's primary key. Align both collations for symmetric behavior. The loader preserves stored values and shares each matched row within the branch, including across batches. Its `afterLoad` hook runs once.

Multi-key text lookups use a [MySQL 8.0.19+ table value constructor](https://dev.mysql.com/doc/refman/8.0/en/values.html) and [`ELT`](https://dev.mysql.com/doc/refman/8.4/en/string-functions.html#function_elt) to associate bound keys with positions. Single keys use equality. Other MySQL key types, SQLite and PostgreSQL use `WHERE IN` and group by the mapped key. On those paths, keep both sides of text keys identical, including case and accents.

| Read | SQL statements when each branch has 1–500 keys |
| --- | --- |
| `users.findAll({ with: ["posts"] })` | 2 for users and posts |
| `users.findAll({ with: ["posts", "posts.comments"] })` | 3 for users, posts and comments |
| `users.paginate(1, 20, { with: ["posts"] })` | 3 for the count, the page of users and that page's posts |

Calling `load` separately inside a loop still incurs a query per call. For a common transaction, run the read inside `db.transaction`. Every branch uses the repository's session.

Writes remain explicit. Saving a parent ignores its associations. Associated instances loaded through a parent are detached from their own repository. To edit a child, call its repository's `update(id, changes)` or retrieve it there before using `save`.

## Entity lifecycle hooks

Declare callbacks on the class with `static readonly hooks`. Use `satisfies EntityHooks<typeof User>` to infer field, key and instance types from your model. The first metadata inspection validates the names and freezes a copy of the hook configuration. It never invokes a callback.

```ts
import { Column, Entity, type EntityHooks } from "stele-orm";

class Contact extends Entity {
  static readonly table = "contacts";
  static readonly columns = {
    id: Column.integer().primary().autoIncrement(),
    email: Column.string(255).unique(),
    updatedAt: Column.datetime().name("updated_at").defaultNow(),
  };
  declare id: number;
  declare email: string;
  declare updatedAt: Date;
  label = "";

  static readonly hooks = {
    beforeInsert(values) {
      if (values.email !== undefined)
        values.email = values.email.trim().toLowerCase();
    },
    beforeUpdate(changes) {
      changes.updatedAt = new Date();
    },
    async afterInsert(contact, { db }) {
      await db.table("contact_events").insert({
        contact_id: contact.id,
        event_type: "created",
      });
    },
    afterLoad(contact) {
      contact.label = contact.email.split("@")[0] ?? "";
    },
  } satisfies EntityHooks<typeof Contact>;
}
```

The example assumes matching `contacts` and `contact_events` tables. Every callback receives a second argument with the current `db` session and the physical `table` name. Update callbacks and `afterDelete` also receive `context.id` in the entity's key type. Callbacks run in order and may return `void` or `Promise<void>`. Throw or reject to fail the operation.

| Hook | First argument and timing |
| --- | --- |
| `beforeInsert` | A mutable copy of supplied fields. May fill missing required fields before the insert. |
| `afterInsert` | The inserted instance including generated values and defaults. |
| `beforeUpdate` | A mutable copy of changes in entity property names. The primary key is immutable. |
| `afterUpdate` | The refreshed instance when the row exists. |
| `beforeDelete` | The primary key supplied to `delete`. |
| `afterDelete` | The affected row count when a row was removed. |
| `afterLoad` | A newly read instance after the requested relations have loaded. |

### Write semantics

The mapper checks supplied field types and names before invoking a hook. Drafts contain only mapped properties, with independent `Date` values. Stele validates the draft again before writing. The caller's input is unchanged. Changes made to a returned instance in an after hook stay in memory until a subsequent explicit write.

`save` follows the insert or update path once. A tracked instance passes only changed fields to `beforeUpdate`. An unchanged save refreshes the instance without firing hooks. Updates and deletes fetch no previous state. Their before hooks run even if the key is missing. In that case the corresponding after hook is skipped. Use an after hook for audit rows that depend on a successful match.

Write hooks execute **before commit**, including `afterInsert`, `afterUpdate` and `afterDelete`. Await related SQL through `context.db` so it participates in the same transaction. An exception rolls back an operation owned by the repository. Inside an existing transaction, let the exception reach the owner to roll back. External effects such as sending email cannot be rolled back.

### Read semantics

`findById`, `findOneBy`, `findAll`, `findBy` and `paginate` invoke `afterLoad` once per hydrated instance, children before parents. A shared `belongsTo` target runs it once per loaded instance. Calling `load` on an existing list invokes the hook only on newly fetched associations. Avoid per-row SQL inside `afterLoad` to preserve grouped reads.

Write results, `count`, raw queries, the protected synchronous `hydrate` helper and direct `EntityMapper` calls skip `afterLoad`. Read hooks share the current session. A read outside an explicit transaction does not start one.

## Generate SQL migrations

Generation works offline. Pass the **complete list of managed entities** and one dialect from `sqlite`, `postgres` or `mysql`. The generator compares physical table and column names against the last versioned schema. It does not open a database, run SQL, construct an entity, invoke a hook or resolve a read relation. Manual database changes are invisible to this comparison.

Use the `User`, `Post`, `Profile` and `Comment` declarations above. To enforce a SQL constraint from posts to users, update the column on `Post`.

```ts
userId: Column.integer().name("user_id").references(() => User),
```

The resolver runs during generation. Include the referenced class in the same list. Both columns must have the same type and string length. Read relations such as `belongsTo` remain independent. No delete cascade is implicit.

### Relation indexes

| Declaration | Generated schema |
| --- | --- |
| `Column.integer().references(() => User)` | Foreign key plus a secondary index on SQLite and PostgreSQL. [MySQL InnoDB supplies the supporting index](https://dev.mysql.com/doc/refman/8.4/en/create-table-foreign-keys.html). |
| `Column.integer().name("post_id").index()` | A secondary index on `post_id` for lookups without a foreign key. |
| `.primary()` or `.unique()` with `.index()` | The existing constraint covers the key. No duplicate index is generated. |
| A read relation alone | No change to the schema. |

New tables receive their indexes in the initial migration. Repeated `.index()` calls and combining it with `.references()` request only one index. Version 1 snapshots record each separately managed index in the column's optional `index` field. Its name is derived from the physical table and column names. Earlier snapshots remain readable.

**Existing tables require review.** Generate a new version, including when upgrading an earlier SQLite or PostgreSQL snapshot with foreign keys. Inspect the proposed `CREATE INDEX` and `DROP INDEX` statements in both directions. Check for equivalent indexes outside the snapshot, dependent constraints and locks on large tables. Add any required columns and backfill data before creating their indexes. The CLI reports `review` and blocks application until you complete [the review steps](#write-a-numbered-migration). Keep previously applied versions intact.

For MySQL `.index()` on `TEXT` or a `VARCHAR` longer than 768 characters, supply the SQL manually after choosing a suitable prefix or type. Check the actual [InnoDB key limits](https://dev.mysql.com/doc/refman/8.4/en/innodb-limits.html) for your page size, row format and character set.

### Write a numbered migration

Run this code from a Bun script in your application.

```ts
import { writeMigration } from "stele-orm";
import { User, Post, Profile, Comment } from "./entities";

const migration = await writeMigration({
  directory: "./migrations",
  name: "create_blog",
  dialect: "postgres",
  entities: [User, Post, Profile, Comment],
});

if (migration) {
  console.log(migration.path);
  for (const task of migration.manual) console.log(task);
}
```

The first run assumes an empty schema. For an existing database, reconcile the initial snapshot against the deployed schema before using it as a baseline. Each dialect has its own sequence.

```text
migrations/postgres/000001_create_blog/
  up.sql
  down.sql
  schema.json
```

Review both SQL files, test them on a disposable database and commit them alongside the matching JSON. The next call reads the latest snapshot. An unchanged schema returns `undefined` and creates no migration. Changing a TypeScript property while keeping its SQL name through `.name()` leaves the schema unchanged.

| Change | Generated result |
| --- | --- |
| New tables | Create referenced tables first. Revert in reverse order. |
| New nullable column or column with a default | Add the column when the engine and constraints allow it. |
| Index changes on existing tables | Propose both SQL directions when supported. Require manual review. |
| Changed column definitions, removed tables or columns and ambiguous renames | Flag for manual review. No automatic rename or drop of a table or column in `up.sql`. |
| Required additions without defaults, new unique or foreign key constraints on existing tables | Supply the data backfill and constraint changes manually. |
| Mutual dependencies, MySQL text keys or a SQLite addition using `.defaultNow()` | Complete the migration manually. Self-references work inline. |

When manual work is needed, both files include `TODO` comments and the proposed schema is named `schema.pending.json`. Safe statements are still included. Fill in the missing SQL in both directions, remove the `INCOMPLETE` and `TODO` markers, verify the resulting schema and rename the reviewed file to `schema.json`. Generation stops while the latest version is pending. Reverting a newly created table or column in `down.sql` removes data stored there.

SQLite connections need foreign key enforcement enabled for those constraints to take effect. For PostgreSQL, refresh prepared queries after changing the columns returned by a query such as `SELECT *`.

### Preview without writing files

```ts
import { generateMigration } from "stele-orm";

const previous = await Bun.file("./migrations/postgres/000001_create_blog/schema.json").json();
const plan = generateMigration({
  dialect: "postgres",
  entities: [User, Post, Profile, Comment],
  previous,
});
console.log(plan.up, plan.down, plan.manual);
```

Omit `previous` for the first version. The plan contains complete statements in execution order and the proposed JSON-compatible `schema`. The generator rejects malformed snapshots, incompatible schema versions and dialect mismatches. Keep SQL review and execution separate from application startup.

## Migration CLI

The `stele-orm` executable first checks the `orm` block in `stele.config.ts`. Include all managed entity classes. The migration directory resolves relative to the selected file.

```ts
import { defineConfig } from "stele-core/cli";
import { User, Post, Profile, Comment } from "./entities";

export default defineConfig({
  architecture: "hexagonal",
  persistence: "orm",
  drivers: ["orm"],
  orm: {
    dialect: "sqlite",
    directory: "./migrations",
    entities: [User, Post, Profile, Comment],
  },
});
```

Keep `orm.entities` as a literal array for automatic registration. An explicit `--config` takes precedence. Without an inline block, standalone projects can still use `stele-orm.config.ts`. Invalid inline settings fail instead of silently switching databases.

```ts
import type { OrmConfig } from "stele-orm";
import { User, Post, Profile, Comment } from "./entities";

export default {
  dialect: "sqlite",
  directory: "./migrations",
  entities: [User, Post, Profile, Comment],
} satisfies OrmConfig;
```

Run the installed executable with Bun from the application directory. For another configuration, pass `--config ./config/production.ts`. Configuration modules run as application code. Keep them free of startup side effects.

```sh
bun run stele-orm --help
bun run stele-orm migration:generate create_blog
```

Inspect the generated SQL and commit the files. Set `DATABASE_URL` for the intended database before checking or changing its history. The dialect must match the configuration. A relative SQLite URL resolves from the working directory. Use a persistent file.

```sh
export DATABASE_URL=sqlite://./app.sqlite
bun run stele-orm migration:status
bun run stele-orm migration:up --steps 1
bun run stele-orm migration:status
```

| Command | Behavior |
| --- | --- |
| `migration:generate <name>` | Compare the entity list with the latest versioned JSON offline. |
| `migration:status` | Check applied versions and list `applied`, `pending` or `review`. Leaves the history table untouched. |
| `migration:up` | Apply all outstanding versions in order. `--steps N` limits the batch to N. |
| `migration:down --yes` | Revert the latest version. `--steps N` reverts at most N in reverse order. Check for data loss before confirming. |

Use a positive integer for `--steps`. A migration marked `review` has a pending schema, unresolved review comments or empty SQL. The CLI checks the selected batch before running any migration. Provide complete SQL for both directions. Use trusted scripts without transaction control or client-specific commands. The CLI executes each complete script through `bun:sqlite` on SQLite and Bun SQL on server databases.

### History and failure handling

The first application creates the reserved `stele_migrations` table. Each row records a version, name, UTC application time, state and SHA-256 checksum covering the exact bytes of `up.sql`, `down.sql` and `schema.json`. Reverting a version removes its row. The files remain available for a future application.

Applied versions must match the beginning of the local sequence. Gaps, missing files, edited versions and interrupted changes cause a nonzero exit. Restore the original files, including line endings, and make corrections in a new migration. History checks do not detect manual changes to the live schema. An existing database without history needs a reconciled baseline before the first `up`.

SQLite and PostgreSQL run each selected batch and its history changes in one transaction. SQLite uses an immediate transaction with foreign keys enabled. PostgreSQL takes a transaction advisory lock. MySQL takes a named lock on a dedicated connection. Its DDL can commit independently. A failed operation may leave earlier changes in place and the current version marked `applying` or `reverting`. Stop deployment, inspect the schema and reconcile it with the reviewed files and history before retrying. The CLI blocks automatic retries of interrupted versions.

### Upgrade an earlier SQLite candidate

1. Back up the database and rehearse on a copy. Run `migration:status`. This read-only command also counts historical [foreign key violations](https://www.sqlite.org/pragma.html#pragma_foreign_key_check). Inspect `PRAGMA foreign_key_check` to identify affected records. A warning leaves data unchanged. The application enforces constraints on subsequent writes.
2. Run `migration:generate normalize_dates`. Earlier SQLite snapshots with `.defaultNow()` used `CURRENT_TIMESTAMP`. The new snapshot records ISO 8601 UTC milliseconds. Affected columns trigger a manual review even if the entity is unchanged. Never edit applied migrations.
3. Check the original data, relationships, indexes, views and triggers. For a table rebuild, use `DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))` and convert verified legacy UTC values during the copy with `strftime('%Y-%m-%dT%H:%M:%fZ', created_at)`. See [SQLite date formats](https://www.sqlite.org/lang_datefunc.html). Preserve nulls and already canonical values. Investigate invalid values before copying. Plan dependent tables together. Keep foreign keys enabled and restore indexes, including those used for relations.
4. Complete both SQL files, verify the row counts and date filters, then follow the manual review steps above. Rehearse both directions and check `migration:status` again. The ORM binds the canonical value directly, so an index on the date remains usable. Unversioned tables need an explicit migration plan.

## Migration and tests

Hydration requires an entity constructible without arguments. Declarations and generation do not apply migrations. Reserve `stele_migrations` for the CLI. Correct any out-of-range PostgreSQL or MySQL integer defaults in the entity and generate a new migration. Historical snapshots remain readable for this purpose.

Run `bun run --cwd packages/stele-orm test` from the repository root. SQLite tests use in-memory databases and disposable CLI files. Set `STELE_TEST_POSTGRES_URL` and `STELE_TEST_MYSQL_URL` for regular integration tests with uniquely named tables. The optional CLI tests use `STELE_TEST_MIGRATION_POSTGRES_URL` and `STELE_TEST_MIGRATION_MYSQL_URL`. Point those at dedicated empty databases. They create and drop `items`, `others` and `stele_migrations`. The full `bun run verify` also installs the local archives, runs the installed CLI and checks positive and negative consumer types.
