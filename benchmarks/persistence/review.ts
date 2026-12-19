// Run from the repository root with Bun. All SQLite data is disposable.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigService } from "../../packages/core";
import { DatabaseService, Repository } from "../../packages/stele-database/src";
import {
  Column,
  Entity,
  EntityRepository,
  Relation,
  generateMigration,
  writeMigration,
} from "../../packages/stele-orm/src";
import { runMigrations } from "../../packages/stele-orm/src/migration-runner";

import { MeasuredDatabase } from "./measure";

class Parent extends Entity {
  static readonly table = "parents";
  static readonly columns = {
    id: Column.integer().primary(),
    cohort: Column.integer(),
    created: Column.datetime().defaultNow(),
  };
  static readonly relations = {
    children: Relation.hasMany(() => Child, "parentId"),
  };
  declare id: number;
  declare cohort: number;
  declare created: Date;
  declare children?: Child[];
}

class Child extends Entity {
  static readonly table = "children";
  static readonly columns = {
    id: Column.integer().primary(),
    parentId: Column.integer().references(() => Parent),
  };
  declare id: number;
  declare parentId: number;
}
class Parents extends EntityRepository<Parent> {
  readonly entity = Parent;
}
class Children extends EntityRepository<Child> {
  readonly entity = Child;
}
class Rows extends Repository<{ id: number; cohort: number; created: string }> {
  readonly table = Parent.table;
}

const schema = { dialect: "sqlite", entities: [Parent, Child] } as const;
const checks: Record<string, unknown> = {};

async function verifyReopen() {
  const directory = await mkdtemp(join(tmpdir(), "stele-review-"));
  const url = "sqlite://" + join(directory, "app.db");
  const config = { ...schema, directory };
  const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
  try {
    await writeMigration({ ...config, name: "init" });
    await runMigrations(config, url, "up");
    await db.start();
    checks.sqlite = (
      await db.query("SELECT sqlite_version() AS version")
    ).rows[0]!.version;
    checks.foreignKeys = (
      await db.query("PRAGMA foreign_keys")
    ).rows[0]!.foreign_keys;
    checks.constraints = (
      await db.query("PRAGMA foreign_key_list(children)")
    ).rows.length;
    const parents = new Parents(db);
    const parent = await parents.create({ id: 1, cohort: 1 });
    checks.storedTime = (await new Rows(db).findById(parent.id))!.created;
    checks.boundTime = parent.created.toISOString();
    checks.defaultMatches = await parents.count({
      id: parent.id,
      created: parent.created,
    });
    await parents.create({ id: 2, cohort: 1, created: parent.created });
    checks.explicitMatches = await parents.count({
      id: 2,
      created: parent.created,
    });
    try {
      await new Children(db).create({ id: 1, parentId: 999 });
      checks.orphanAccepted = true;
    } catch (error) {
      if (!(error instanceof Error && /foreign key/i.test(error.message)))
        throw error;
      checks.orphanAccepted = false;
    }
    checks.orphans = (await db.query("PRAGMA foreign_key_check")).rows.length;
    assert.equal(checks.foreignKeys, 1);
    assert.equal(checks.constraints, 1);
    assert.equal(checks.orphanAccepted, false);
    assert.equal(checks.orphans, 0);
    assert.equal(checks.storedTime, checks.boundTime);
    assert.equal(checks.defaultMatches, 1);
    assert.equal(checks.explicitMatches, 1);
  } finally {
    await db.stop();
    await rm(directory, { force: true, recursive: true });
  }
}

async function benchmark() {
  const db = new MeasuredDatabase(
    new ConfigService({ DATABASE_URL: "sqlite://:memory:" }),
  );
  await db.start();
  try {
    const migration = generateMigration(schema);
    const indexes = migration.up.filter((sql) =>
      sql.startsWith("CREATE INDEX"),
    );
    assert.equal(indexes.length, 1);
    for (const sql of migration.up)
      if (!indexes.includes(sql)) await db.query(sql);
    await db.query(`WITH RECURSIVE seq(id) AS (
      SELECT 1 UNION ALL SELECT id+1 FROM seq WHERE id < 20000
    ) INSERT INTO parents(id,cohort) SELECT id,
      CASE WHEN id<=100 THEN 100 WHEN id<=601 THEN 501 ELSE 0 END FROM seq`);
    await db.query("INSERT INTO children SELECT id,id FROM parents");
    await db.query("CREATE INDEX parent_cohort ON parents(cohort)");
    const parents = new Parents(db);
    const rows = new Rows(db);
    const fixed = await parents.findBy({ cohort: 100 });
    assert.equal(fixed.length, 100);
    await db.measure("SQL id", () =>
      db.query("SELECT * FROM parents WHERE id = ? LIMIT ?", [1, 1]),
    );
    await db.measure("Builder id", () =>
      db.table("parents").where("id", 1).first(),
    );
    await db.measure("Repository id", () => rows.findById(1));
    await db.measure("ORM id", () => parents.findById(1));
    await db.measure("Repository 100", () => rows.findBy({ cohort: 100 }));
    await db.measure("ORM 100", () => parents.findBy({ cohort: 100 }));
    const plan = db
      .table("children")
      .whereIn(
        "parentId",
        fixed.map((p) => p.id),
      )
      .orderBy("id")
      .toSQL();
    const explain = async () =>
      (
        await db.query("EXPLAIN QUERY PLAN " + plan.sql, plan.parameters)
      ).rows.map((row) => row.detail);
    const before = await explain();
    checks.beforeIndex = before;
    assert(before.some((step) => String(step).includes("SCAN children")));
    await db.measure("load 100 no index", () =>
      parents.load(fixed, "children"),
    );
    await db.query(indexes[0]!);
    const after = await explain();
    checks.afterIndex = after;
    const name = migration.schema.tables
      .find((t) => t.name === Child.table)!
      .columns.find((c) => c.name === "parentId")!.index;
    assert(name && after.some((step) => String(step).includes(name)));
    await db.measure("load 100 indexed", () => parents.load(fixed, "children"));
    const read = (cohort: number) =>
      parents.findBy({ cohort }, { with: ["children"] });
    for (const size of [100, 501]) {
      const group = await read(size);
      assert.equal(group.length, size);
      assert(
        group.every(
          (p) => p.children?.length === 1 && p.children[0]?.parentId === p.id,
        ),
      );
      await db.measure("ORM with " + size, () => read(size));
    }
    await db.measure("ORM loop 100", async () => {
      const group = await parents.findBy({ cohort: 100 });
      for (const row of group) await parents.load(row, "children");
    });
    return db.timings;
  } finally {
    await db.stop();
  }
}

await verifyReopen();
const timings = await benchmark();
console.log(
  JSON.stringify(
    {
      bun: Bun.version,
      platform: process.platform,
      arch: process.arch,
      checks,
      timings,
    },
    null,
    2,
  ),
);
