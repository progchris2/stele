# Stele MongoDB

An optional MongoDB integration for Bun 1.4.2 or newer. It requires no SQL packages.

## Installation

Install the published version with `bun add stele-core@^1.1.1 stele-mongodb@0.1.0`.

To test a local build before publication, build the archive at the repository root, then install it in your application with `bun add /path/to/stele/dist/stele-mongodb-0.1.0.tgz`.

```sh
mkdir -p dist
(cd packages/stele-mongodb && bun pm pack --destination ../../dist)
```

## Run with Stele

Set `MONGODB_URL` to a trusted connection string with an explicit database name, for example `mongodb://127.0.0.1:27017/notes` in local development. Both `mongodb://` and `mongodb+srv://` are supported. Keep credentials outside source control, enable TLS for remote deployments and give the application only the permissions it needs.

```ts
import { Application, Service } from "stele-core";
import { MongoProbe, MongoRepository, MongoService } from "stele-mongodb";

type Note = { title: string; pinned: boolean };

class Notes extends MongoRepository<Note> {
  readonly collection = "notes";

  pinned() {
    return this.findBy({ pinned: true }, { sort: { _id: -1 }, limit: 20 });
  }
}

class Notebook extends Service {
  static readonly inject = [MongoService, Notes] as const;

  constructor(private readonly mongo: MongoService, private readonly notes: Notes) {
    super();
  }

  async add(title: string) {
    const id = await this.notes.create({ title, pinned: false });
    return this.notes.findById(id);
  }

  async pin(title: string) {
    return this.mongo.transaction(async (tx) => {
      const id = await this.notes.create({ title, pinned: true });
      await tx.collection<{ noteId: typeof id }>("pins").insertOne({ noteId: id });
      return id;
    });
  }
}

class App extends Application {
  override readonly services = [Notebook];
  override readonly probes = [MongoProbe];
}

const app = new App();
await app.start();
try {
  console.log(await app.ready());
} finally {
  await app.stop();
}
```

Inspection opens no connections. The default `MongoAdapter` provides one official driver client per application run. Startup pings the selected database and closes the client on failure. `MongoProbe` checks connectivity through `app.ready()` and `/health/ready`. A successful ping does not guarantee write privileges or transaction support. Shutdown drains admitted operations before closing the client. Configure pool and server selection limits in the URI. To customize the client, override `MongoService.adapter` with a `MongoConnector` and register the subclass through Stele's `ServiceOverride`. The service owns the returned client.

You can register `DatabaseService` and `DatabaseProbe` beside these classes with a separate `DATABASE_URL`. Each database owns its own transactions. The SQL Query Builder, entity mapping and migration CLI remain specific to SQL.

## Collections and repositories

`mongo.collection<Note>("notes")` returns a scoped collection with `find`, `findOne`, `countDocuments`, `insertOne`, `updateOne` and `deleteOne`. The wrapper applies the session and materializes reads before releasing it. `find` returns an array and `findOne` returns a document or `null`. Writes return driver results.

| Repository method | Result |
| --- | --- |
| `create(document)` | Inserted identifier. Omit the model's `_id` field for generated `ObjectId` values. Declare and supply `_id: string` for string keys. |
| `findById(id)`, `findOneBy(filter)` | Document with `_id` or `undefined`. |
| `findAll(options?)`, `findBy(filter, options?)` | Documents. Set `limit`, `skip` and a stable `sort` for bounded reads. |
| `count(filter?)` | Matching document count. |
| `update(id, changes)` | Modified count. Only defined top-level fields other than `_id` can be set. Repeating an identical change returns zero. |
| `delete(id)` | Deleted count. |

Use acknowledged writes. Repository writes reject unacknowledged results. TypeScript types provide compile-time guidance. Validate external data, select writable fields explicitly and construct filters in application code. Never forward a request body, user-supplied operators or arbitrary options to the driver. The package re-exports `ObjectId`, `WithId` and `Filter`.

## Transactions

Use a [replica set or sharded cluster](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/) for multi-document transactions. The injected repository, cached collections and `new Notes(tx)` all share the current session on the same service. Handles acquired in the callback expire at the end of each attempt. Nested transactions are rejected.

Await each operation sequentially. Let errors propagate for rollback. The [driver's transaction helper](https://www.mongodb.com/docs/drivers/node/current/crud/transactions/) may retry the callback. Keep external effects such as sending messages outside it.

## Verify

From the repository root, run `bun --bun vitest run packages/stele-mongodb`. Set `STELE_TEST_MONGODB_URL` to a disposable replica set database to include live CRUD, commit and rollback tests. The tests create and drop uniquely named collections. The root `bun run verify` also installs and typechecks a packed consumer without SQL dependencies.
