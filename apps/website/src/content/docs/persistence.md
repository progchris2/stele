---
title: "Persistence"
description: "Choose SQL, the ORM or MongoDB for a new or existing Stele application and configure the first connection."
---

Use SQL directly for queries and transactions, add the ORM to work with entity classes, or store documents in MongoDB. A single application can use both SQL and MongoDB.

## Choose packages

With Bun 1.4.2 or newer, run `bunx create-stele@1.3.0`. After choosing a template, press Space to toggle each package and Enter to continue. Leave the selection empty to skip persistence.

| [CLI option](../cli/) | Package | When to use it |
| --- | --- | --- |
| `--with database` | [stele-database 0.1.0](https://www.npmjs.com/package/stele-database/v/0.1.0) | Query SQLite, PostgreSQL or MySQL with a typed query builder and `Repository`. |
| `--with orm` | [stele-orm 0.1.0](https://www.npmjs.com/package/stele-orm/v/0.1.0) | Add entities, relations and migrations. Includes Database. |
| `--with mongodb` | [stele-mongodb 0.1.0](https://www.npmjs.com/package/stele-mongodb/v/0.1.0) | Access collections and use a typed `MongoRepository`. |

## Start a project

This example installs all three packages and [Stele View](../view/). On `base`, `module` and `hexagonal`, `--with view` leaves your routes and choice of rendering engine intact. Twig and the three Inertia templates already include View.

```bash
bunx create-stele@1.3.0 inventory --template module --with orm,mongodb,view --package-manager bun --install
cd inventory
bun run typecheck
bun test
bun run dev
```

Open [the Hello route](http://127.0.0.1:4444/hello/Stele). The application starts without a database server. The generator selects `^0.1.0` for each persistence package. It adds dependencies, setup instructions in `README.md` and example settings in `.env.example`. You decide when to connect.

## Add to an existing application

Keep one copy of Core and commit the updated lockfile. Run the command for your SQL setup. You can install MongoDB independently or alongside either option.

| Setup | Command |
| --- | --- |
| SQL | `bun add stele-core@^1.2.0 stele-database@0.1.0` |
| SQL with ORM | `bun add stele-core@^1.2.0 stele-database@0.1.0 stele-orm@0.1.0` |
| MongoDB | `bun add stele-core@^1.2.0 stele-mongodb@0.1.0` |

## Configure connections

Set only the variables your application needs in its local environment. Keep real credentials out of version control.

```sh
DATABASE_URL=sqlite://./app.sqlite
MONGODB_URL=mongodb://127.0.0.1:27017/stele
```

- **SQL** — Inject `DatabaseService` into your service and add `DatabaseProbe` to check availability. Start with the [in-memory SQLite example](https://github.com/progchris2/stele/tree/main/packages/stele-database#inject-the-service).
- **ORM** — Define columns and relations as static class properties without decorators. Use `EntityRepository` for reads and writes. List your entities, dialect and migration directory in `stele-orm.config.ts`. Review the generated SQL and check `bun run stele-orm migration:status` before applying [migrations](https://github.com/progchris2/stele/tree/main/packages/stele-orm).
- **MongoDB** — Include the database name in the URL. Inject `MongoService` and use `MongoProbe` to check connectivity. For [transactions](https://github.com/progchris2/stele/tree/main/packages/stele-mongodb), use a replica set or sharded cluster. SQL and MongoDB transactions are independent.

## ORM and SQLite

Stop the [hexagonal API](../cli/#hexagonal-api) to free port 4444. From a directory where `people-orm` does not exist yet, create a project with the same use case and a persistent repository.

```sh
bunx create-stele@1.3.0 people-orm --template hexagonal --with orm --package-manager bun --install
cd people-orm
bun run typecheck
bun test
bun run start
```

On first startup the app creates `app.sqlite` and applies migration `000001_users`. Create a user in a second terminal.

```sh
curl -i http://127.0.0.1:4444/users -H 'Content-Type: application/json' -d '{"username":"Ada"}'
```

The `201` response contains the name `ada`. Copy the `Location` path. In the first terminal, stop the server with Ctrl+C, check that the migration shows as `applied`, then restart.

```sh
DATABASE_URL=sqlite://./app.sqlite bun run stele-orm migration:status
bun run start
```

In the second terminal, run `curl -i http://127.0.0.1:4444/users/ID` replacing `/users/ID` with the copied path. Expect `200` and the same user. Repeat the POST to check that the API rejects the duplicate (`409`).

### Read and write an entity

In `src/infrastructure/persistence/entities/UserEntity.ts`, `UserEntity` maps to the `users` table. The `id` column is the primary key and `username` is unique. In `OrmUserRepository.ts`, `UserEntities` extends `EntityRepository<UserEntity>`.

- **Write** — `await this.entities.create({ id: user.id, username: user.username })` inserts the row. The adapter returns `false` to the use case on a username conflict.
- **Read** — `await this.entities.findById(id)` looks up the row by primary key. The adapter rebuilds a `User` if the row exists.

After changing the entity, [generate and review the migration](../cli/) before applying it. Run `bun test tests/persistence.test.ts` to check concurrent writes and restarts against a temporary SQLite database.

## Other adapters

For a database client such as Prisma, implement the [repository port](../patterns/) in an application service. Map rows to domain objects and manage the connection through the service lifecycle. Choose one migration owner for each table. The Stele generator only configures the adapters listed above.
