import { SQL } from "bun";
import { mkdtemp, readFile, rm, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigService } from "stele-core";
import { DatabaseService } from "stele-database";
import { it, expect, type TestContext } from "vitest";
import { Column, Entity, EntityRepository, writeMigration } from "../src";
import { runMigrations } from "../src/migration-runner";

class Parent extends Entity {
  static readonly table = "parents";
  static readonly columns = { id: Column.integer().primary() };
}
class Entry extends Entity {
  static readonly table = "entries";
  static readonly columns = {
    id: Column.integer().primary(),
    owner: Column.integer().references(() => Parent),
    created: Column.datetime().name("created_at").defaultNow(),
    fixed: Column.datetime().default(new Date("2026-03-01T10:00:00.123Z")),
  };
  declare id: number;
  declare owner: number;
  declare created: Date;
  declare fixed: Date;
}
class Entries extends EntityRepository<Entry> {
  readonly entity = Entry;
}

async function setup({ onTestFinished }: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "stele-reopen-"));
  const config = {
    dialect: "sqlite",
    entities: [Parent, Entry],
    directory,
  } as const;
  const url = "sqlite://" + join(directory, "test.sqlite");
  const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
  onTestFinished(async () => {
    await db.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const init = await writeMigration({ ...config, name: "initial" });
  return { config, url, db, folder: init!.path, entries: new Entries(db) };
}

it("enforces foreign keys after migrations and on subsequent opens", async (context) => {
  const { config, url, db, entries } = await setup(context);
  await runMigrations(config, url, "up");
  await db.start();
  await expect(entries.create({ id: 1, owner: 9 })).rejects.toThrow(
    /foreign key/i,
  );
  await db.table("parents").insert({ id: 9 });
  await entries.create({ id: 1, owner: 9 });
  await db.stop();
  await db.start();
  await expect(db.table("parents").where("id", 9).delete()).rejects.toThrow(
    /foreign key/i,
  );
  expect(await entries.count()).toBe(1);
});

it("reports legacy foreign key violations during status without changing rows", async (context) => {
  const { config, url, db, entries } = await setup(context);
  await runMigrations(config, url, "up");
  const legacy = new SQL(url);
  try {
    await legacy.unsafe("PRAGMA foreign_keys = OFF");
    await legacy.unsafe("INSERT INTO entries(id,owner) VALUES(1,9)");
  } finally {
    await legacy.close();
  }
  expect((await runMigrations(config, url, "status")).join("\n")).toMatch(
    /foreign key violation/i,
  );
  await db.start();
  expect(await entries.count()).toBe(1);
  await db.table("parents").insert({ id: 9 });
  await db.stop();
  expect((await runMigrations(config, url, "status")).join("\n")).not.toMatch(
    /foreign key violation/i,
  );
});

it("round-trips SQLite defaults through indexed datetime equality after reopening", async (context) => {
  const { config, url, db, entries } = await setup(context);
  await runMigrations(config, url, "up");
  await db.start();
  await db.query("CREATE INDEX entry_time ON entries(created_at)");
  await db.table("parents").insert({ id: 1 });
  const { created, fixed } = await entries.create({ id: 1, owner: 1 });
  expect((await db.table("entries").first())?.created_at).toBe(
    created.toISOString(),
  );
  await db.stop();
  await db.start();
  expect(await entries.findBy({ created })).toHaveLength(1);
  expect(await entries.count({ created, fixed })).toBe(1);
  const plan = await db.query(
    "EXPLAIN QUERY PLAN SELECT * FROM entries WHERE created_at = ?",
    [created.toISOString()],
  );
  expect(plan.rows[0]?.detail).toContain("entry_time");
});

it("requires a reviewed upgrade for old SQLite now defaults and preserves history", async (context) => {
  const { config, url, db, entries, folder } = await setup(context);
  const schemaFile = join(folder, "schema.json");
  const legacy = JSON.parse(await readFile(schemaFile, "utf8"));
  // This version predates both managed FK indexes and canonical timestamps.
  for (const column of legacy.tables[0].columns) delete column.index;
  legacy.tables[0].columns.find(
    (c: { name: string }) => c.name === "created_at",
  ).default = { kind: "now" };
  await writeFile(schemaFile, JSON.stringify(legacy));
  const oldSql = join(folder, "up.sql");
  const original = (await readFile(oldSql, "utf8"))
    .replace(/^CREATE INDEX .*;$/gm, "")
    .replace(/DEFAULT \(strftime\([^)]+\)\)/i, "DEFAULT CURRENT_TIMESTAMP");
  await writeFile(oldSql, original);
  await runMigrations(config, url, "up");
  await db.start();
  await db.table("parents").insert({ id: 1 });
  const { created } = await entries.create({ id: 1, owner: 1 });
  expect(await entries.count({ created })).toBe(0);
  await db.stop();
  const upgrade = await writeMigration({ ...config, name: "normalize" });
  expect(upgrade?.manual.join(" ")).toMatch(/entries\.created_at.*ISO/i);
  await expect(runMigrations(config, url, "up")).rejects.toThrow(
    /manual review/i,
  );
  const path = upgrade!.path;
  expect(upgrade!.manual).toHaveLength(2);
  expect(upgrade!.up).toEqual([
    expect.stringContaining('ON "entries" ("owner")'),
  ]);
  // A maintainer reviewed this leaf table and its constraints before rebuilding.
  const rebuild = (ddl: string, time: string) =>
    [
      "ALTER TABLE entries RENAME TO old_entries;",
      ddl,
      "INSERT INTO entries(id,owner,created_at,fixed) SELECT id,owner," +
        time +
        ",fixed FROM old_entries;",
      "DROP TABLE old_entries;",
    ].join("\n");
  const replacement = original.slice(
    original.indexOf('CREATE TABLE "entries"'),
  );
  const corrected = replacement.replace(
    "CURRENT_TIMESTAMP",
    "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
  );
  const normalize =
    rebuild(corrected, "strftime('%Y-%m-%dT%H:%M:%fZ',created_at)") +
    "\n" +
    upgrade!.up[0]!;
  await writeFile(
    join(path, "up.sql"),
    normalize + "\nINSERT INTO missing VALUES(1);",
  );
  await writeFile(join(path, "down.sql"), rebuild(replacement, "created_at"));
  await rename(join(path, "schema.pending.json"), join(path, "schema.json"));
  await expect(runMigrations(config, url, "up")).rejects.toThrow(
    /000002_normalize/,
  );
  await db.start();
  expect(await entries.count()).toBe(1);
  expect(await entries.count({ created })).toBe(0);
  await db.stop();
  await writeFile(join(path, "up.sql"), normalize);
  await runMigrations(config, url, "up");
  expect(await readFile(oldSql, "utf8")).toBe(original);
  expect(await writeMigration({ ...config, name: "noop" })).toBeUndefined();
  await db.start();
  expect(await entries.count({ created })).toBe(1);
  expect((await db.query("PRAGMA index_list(entries)")).rows).toHaveLength(1);
  const next = await entries.create({ id: 2, owner: 1 });
  expect(
    await entries.findBy({ id: 2, created: next.created, fixed: next.fixed }),
  ).toHaveLength(1);
  await db.stop();
  await runMigrations(config, url, "down");
  expect(await runMigrations(config, url, "status")).toHaveLength(2);
  await db.start();
  expect((await db.query("PRAGMA index_list(entries)")).rows).toHaveLength(0);
});
