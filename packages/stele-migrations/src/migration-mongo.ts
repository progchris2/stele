import { createRequire } from "node:module";
import type { Project } from "./project";
import type { Migration } from "./migration-catalog";
import {
  runResources,
  protectData,
  type Entry,
  type Operation,
  type Store,
} from "./migration-history";

// Only the MongoDB adapter needs the project's optional Mongo driver.
type Document = Record<string, unknown>;
export type MongoDatabase = {
  command(command: Document): Promise<unknown>;
  listCollections(
    filter: Document,
    options: { nameOnly: false },
  ): {
    next(): Promise<{
      info?: { uuid?: { toString(encoding: "hex"): string } };
    } | null>;
  };
  collection(name: string): {
    find(filter: Document): {
      sort(sort: Document): { toArray(): Promise<Entry[]> };
    };
    findOne(filter: Document, options: Document): Promise<Document | null>;
    insertOne(doc: Document): Promise<unknown>;
    updateOne(
      filter: Document,
      update: Document,
    ): Promise<{ matchedCount: number }>;
    deleteOne(filter: Document): Promise<unknown>;
  };
  createCollection(name: string, options: Document): Promise<unknown>;
  dropCollection(name: string): Promise<boolean>;
};

export function mongoStore(db: MongoDatabase): Store {
  const history = db.collection("stele_migrations");
  async function identity(table: string) {
    const info = await db
      .listCollections({ name: table }, { nameOnly: false })
      .next();
    if (!info) return undefined;
    if (!info.info?.uuid)
      throw new Error("Cannot verify collection identity for " + table);
    return info.info.uuid.toString("hex");
  }
  async function nonempty(table: string) {
    return (
      (await db.collection(table).findOne({}, { projection: { _id: 1 } })) !==
      null
    );
  }
  async function validate(item: Migration, direction: "up" | "down") {
    if (item.plan?.kind !== "alter") return;
    const validator = item.plan[direction].validator!;
    const invalid = await db
      .collection(item.table)
      .findOne({ $nor: [validator] }, { projection: { _id: 1 } });
    if (invalid)
      throw new Error(
        "Existing documents do not match " +
          direction +
          " validator for " +
          item.label +
          ". Migrate the documents first.",
      );
  }
  async function alter(item: Migration, direction: "up" | "down") {
    await db.command({
      collMod: item.table,
      validator: item.plan![direction].validator,
      validationLevel: "strict",
      validationAction: "error",
    });
  }
  return {
    identity,
    nonempty,
    validate,
    history: () =>
      history
        .find({ _id: { $ne: "lock" } })
        .sort({ sequence_id: 1 })
        .toArray(),
    async apply(item, owner) {
      const modifying = item.plan?.kind === "alter";
      if ((modifying && !owner) || (await identity(item.table)) !== owner)
        throw new Error("Collection changed during migration: " + item.table);
      const sequence = (await this.history()).length + 1;
      await history.insertOne({
        _id: item.label,
        version: item.label,
        sequence_id: sequence,
        state: "applying",
        checksum: item.checksum,
      });
      if (modifying) await alter(item, "up");
      else
        await db.createCollection(item.table, {
          validator: item.validator,
          validationLevel: "strict",
          validationAction: "error",
        });
      const id = await identity(item.table);
      if (!id || (modifying && id !== owner))
        throw new Error("Could not verify collection " + item.table);
      const applied = await history.updateOne(
        { _id: item.label, state: "applying" },
        {
          $set: {
            identity: id,
            state: "applied",
            applied_at: new Date().toISOString(),
          },
        },
      );
      if (!applied.matchedCount)
        throw new Error("Interrupted migration " + item.label);
      return id;
    },
    async revert(item, row, allowDataLoss) {
      if ((await identity(item.table)) !== row.identity)
        throw new Error("Refusing to drop replaced collection " + item.table);
      const modifying = item.plan?.kind === "alter";
      if (!modifying && !allowDataLoss && (await nonempty(item.table)))
        throw protectData(item.table);
      const changed = await history.updateOne(
        { _id: item.label, state: "applied", identity: row.identity },
        { $set: { state: "reverting" } },
      );
      if (!changed.matchedCount)
        throw new Error("Collection changed during rollback of " + item.label);
      if (modifying) await alter(item, "down");
      else if (!(await db.dropCollection(item.table)))
        throw new Error("Collection changed during rollback of " + item.label);
      await history.deleteOne({ _id: item.label, state: "reverting" });
    },
  };
}

export async function runMongo(
  project: Project,
  items: Migration[],
  op: Operation,
) {
  const url = process.env.MONGODB_URL;
  if (!url) throw new Error("Set MONGODB_URL with a database name");
  const { MongoAdapter } = createRequire(project.path("package.json"))(
    "stele-mongodb",
  );
  const client = MongoAdapter.connect(url);
  try {
    const db: MongoDatabase = client.db();
    const store = mongoStore(db);
    if (op.dryRun || op.action === "status" || !items.length)
      return await runResources(items, store, op);
    const history = db.collection("stele_migrations");
    if (op.action === "down" && !(await store.history()).length)
      return ["No applied migrations."];
    const lock = { _id: "lock", owner: crypto.randomUUID() };
    try {
      await history.insertOne(lock);
    } catch (error) {
      if ((error as { code?: number }).code === 11000)
        throw new Error(
          "Another MongoDB migration is running. Check the migration lock.",
          { cause: error },
        );
      throw error;
    }
    try {
      return await runResources(items, store, op);
    } finally {
      await history.deleteOne(lock);
    }
  } finally {
    await client.close();
  }
}
