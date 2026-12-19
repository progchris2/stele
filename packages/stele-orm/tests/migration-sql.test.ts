import { ConfigService } from "stele-core";
import { DatabaseService } from "stele-database";
import { expect, it } from "vitest";
import { Column, Entity, EntityRepository, generateMigration } from "../src";

const engines = [
  ["sqlite", "sqlite://:memory:"],
  ["postgres", process.env.STELE_TEST_POSTGRES_URL],
  ["mysql", process.env.STELE_TEST_MYSQL_URL],
] as const;

for (const [dialect, url] of engines) {
  if (!url) continue;
  it(`round-trips INTEGER defaults and validates entity writes on ${dialect}`, async () => {
    class Metric extends Entity {
      static readonly table =
        "metrics_" + crypto.randomUUID().replaceAll("-", "");
      static readonly columns = {
        id: Column.integer().primary(),
        low: Column.integer().default(-2147483648),
        high: Column.integer().default(2147483647),
      };
      declare id: number;
      declare low: number;
      declare high: number;
    }
    class Metrics extends EntityRepository<Metric> {
      readonly entity = Metric;
    }
    const plan = generateMigration({ dialect, entities: [Metric] });
    const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
    const metrics = new Metrics(db);
    await db.start();
    try {
      await db.query(plan.up[0]!);
      expect(await metrics.create({ id: 1 })).toMatchObject({
        low: -2147483648,
        high: 2147483647,
      });
      expect(
        await metrics.update(1, { low: 2147483647, high: -2147483648 }),
      ).toMatchObject({ low: 2147483647, high: -2147483648 });
      if (dialect === "sqlite") {
        expect(
          await metrics.create({ id: 2, low: -2147483649, high: 2147483648 }),
        ).toMatchObject({ low: -2147483649, high: 2147483648 });
      } else {
        await expect(
          metrics.create({ id: 2, high: 2147483648 }),
        ).rejects.toThrow(RangeError);
        await expect(metrics.update(1, { low: -2147483649 })).rejects.toThrow(
          RangeError,
        );
        expect(await metrics.count()).toBe(1);
      }
    } finally {
      try {
        await db.query("DROP TABLE IF EXISTS " + Metric.table);
      } finally {
        await db.stop();
      }
    }
  });
  it(`executes generated up/down SQL and enforces explicit foreign keys on ${dialect}`, async () => {
    const suffix = crypto.randomUUID().replaceAll("-", "");
    const text = "It's a test; \\' SQL";
    class Parent extends Entity {
      static readonly table = "parents_" + suffix;
      static readonly columns = {
        id: Column.integer().name("parent_pk").primary().autoIncrement(),
        name: Column.string(90).name("order").unique().default("D'Angelo"),
        active: Column.boolean().default(true),
        score: Column.float().default(1.25),
        description: Column.text().default(text),
        created: Column.datetime().defaultNow(),
        fixed: Column.datetime().default(new Date("2026-03-01T10:00:00.123Z")),
      };
      declare id: number;
      declare name: string;
      declare active: boolean;
      declare score: number;
      declare description: string;
      declare created: Date;
      declare fixed: Date;
    }
    class Child extends Entity {
      static readonly table = "children_" + suffix;
      static readonly columns = {
        code: Column.string(10).primary(),
        parentId: Column.integer()
          .name("parent_id")
          .index()
          .references(() => Parent),
      };
      declare code: string;
      declare parentId: number;
    }
    class Parents extends EntityRepository<Parent> {
      readonly entity = Parent;
    }
    class Children extends EntityRepository<Child> {
      readonly entity = Child;
    }
    const init = generateMigration({ dialect, entities: [Child, Parent] });
    expect(init.manual).toEqual([]);
    const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
    const parents = new Parents(db);
    const children = new Children(db);
    const indexes = async () => {
      if (dialect === "mysql")
        return (await db.query("SHOW INDEX FROM " + Child.table)).rows.map(
          (row) => row.Column_name,
        );
      if (dialect === "postgres")
        return (
          await db.query(
            "SELECT indexdef FROM pg_indexes WHERE schemaname=current_schema() AND tablename=$1",
            [Child.table],
          )
        ).rows.map((row) => row.indexdef);
      return (
        await db.query(
          `SELECT i.name FROM pragma_index_list(?) AS l, pragma_index_info(l.name) AS i`,
          [Child.table],
        )
      ).rows.map((row) => row.name);
    };
    await db.start();
    try {
      for (const sql of init.up) await db.query(sql);
      const initialIndexes = await indexes();
      expect(initialIndexes).toHaveLength(2);
      expect(
        initialIndexes.filter((name) => String(name).includes("parent_id")),
      ).toHaveLength(1);
      const parent = await parents.create({});
      expect(parent).toMatchObject({
        id: 1,
        name: "D'Angelo",
        active: true,
        score: 1.25,
        description: text,
        fixed: new Date("2026-03-01T10:00:00.123Z"),
      });
      expect(parent.created).toBeInstanceOf(Date);
      await expect(parents.create({})).rejects.toThrow();
      await expect(
        children.create({ code: "bad", parentId: 1234 }),
      ).rejects.toThrow();
      const child = await children.create({ code: "ok", parentId: parent.id });
      expect(child.parentId).toBe(parent.id);
      class Next extends Entity {
        static readonly table = Child.table;
        static readonly columns = {
          ...Child.columns,
          rankNumber: Column.integer().name("rank_number").default(42).index(),
          note: Column.text().nullable(),
        };
      }
      const change = generateMigration({
        dialect,
        entities: [Next, Parent],
        previous: JSON.parse(JSON.stringify(init.schema)),
      });
      expect(change.manual).toEqual([
        expect.stringContaining(Child.table + ".rank_number"),
      ]);
      expect(change.up).toHaveLength(3);
      for (const sql of change.up) await db.query(sql);
      expect(await indexes()).toHaveLength(3);
      // Avoid reusing a prepared SELECT * across different PostgreSQL result shapes.
      expect(
        await db.table(Child.table).select("rank_number", "note").first(),
      ).toEqual({ rank_number: 42, note: null });
      for (const sql of change.down) await db.query(sql);
      expect((await indexes()).sort()).toEqual(initialIndexes.sort());
      expect(await db.table(Child.table).first()).toEqual({
        code: "ok",
        parent_id: 1,
      });
      for (const sql of init.down) await db.query(sql);
      await expect(parents.count()).rejects.toThrow();
    } finally {
      try {
        await db.query(`DROP TABLE IF EXISTS ${Child.table}`);
        await db.query(`DROP TABLE IF EXISTS ${Parent.table}`);
      } finally {
        await db.stop();
      }
    }
  });
}
