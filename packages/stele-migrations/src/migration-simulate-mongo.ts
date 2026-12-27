import { createRequire } from "node:module";
import { cleanup } from "./migration-sandbox";
import { isDeepStrictEqual } from "node:util";
import type { Migration } from "./migration-catalog";
import { internalTable } from "./migration-internal";
import { previousFields } from "./migration-generate";
import { mongoStore, type MongoDatabase } from "./migration-mongo";
import { runResources } from "./migration-history";
import type { SimulationSession } from "./migration-simulate";
import type { Project } from "./project";
import type { SimulationTrace } from "./migration-report-data";

type TemporaryMongo = MongoDatabase & {
  databaseName: string;
  dropDatabase(): Promise<unknown>;
  collections(): Promise<
    {
      collectionName: string;
      options(): Promise<{
        validator?: unknown;
        validationLevel?: string;
        validationAction?: string;
      }>;
    }[]
  >;
};

export async function withSimulatedMongo(
  project: Project,
  url: string,
  name: string,
  history: Migration[],
  cycle: (db: SimulationSession) => Promise<string>,
  trace?: SimulationTrace,
) {
  const { MongoAdapter } = createRequire(project.path("package.json"))(
    "stele-mongodb",
  );
  const client = MongoAdapter.connect(url);
  const marker = "__stele_simulation_owner";
  try {
    const db: TemporaryMongo = client.db();
    if (db.databaseName !== name || (await db.collections()).length)
      throw new Error("Cannot verify temporary MongoDB namespace");
    await db.createCollection(marker, {});
    try {
      const store = mongoStore(db);
      const items = history.map((item) =>
        item.plan ? { ...item, plan: { ...item.plan, review: [] } } : item,
      );
      const previous = items.slice(0, -1);
      const schema = (list: Migration[]) =>
        new Map(list.map((item) => [item.table, item]));
      async function apply(versions: Migration[], action: "up" | "down") {
        await runResources(versions, store, {
          action,
          allowDataLoss: true,
          dryRun: false,
          steps: action === "up" ? undefined : 1,
        });
      }
      return await cycle({
        replay: () => apply(previous, "up"),
        migrate: (direction) => apply(items, direction),
        async seed(fixtures, insertedRow) {
          let count = 0;
          for (const [table, item] of schema(previous)) {
            const fields = previousFields(item, "mongodb");
            const rows = fixtures(table, (n) => ({
              _id: "sample" + n,
              ...Object.fromEntries(
                fields.map((f) => [
                  f.key,
                  f.type === "number"
                    ? n
                    : f.type === "boolean"
                      ? n === 1
                      : "sample" + n,
                ]),
              ),
            }));
            for (const row of rows) {
              await db.collection(table).insertOne({ ...row });
              insertedRow?.(table);
              count++;
            }
          }
          return count;
        },
        async inspect(state) {
          const expected = schema(state === "after" ? items : previous);
          const actual = new Map<string, unknown>();
          for (const collection of await db.collections()) {
            const table = collection.collectionName;
            if (table === marker || internalTable(table)) continue;
            const options = await collection.options();
            if (
              (options.validationAction ?? "error") !== "error" ||
              (options.validationLevel ?? "strict") !== "strict"
            )
              throw new Error("Schema mismatch for MongoDB validation rules");
            actual.set(table, options.validator);
          }
          if (
            !isDeepStrictEqual(
              actual,
              new Map(
                [...expected].map(([table, item]) => [table, item.validator]),
              ),
            )
          )
            throw new Error("Schema mismatch for MongoDB validators");
          return actual;
        },
      });
    } finally {
      await cleanup(
        "temporary MongoDB database " + name,
        () => db.dropDatabase(),
        trace,
        "database",
      );
    }
  } finally {
    await client.close();
  }
}
