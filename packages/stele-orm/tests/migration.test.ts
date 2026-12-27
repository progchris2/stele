import { mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  Column,
  Entity,
  Relation,
  generateMigration,
  writeMigration,
} from "../src";

const id = Column.integer().primary().autoIncrement();
class User extends Entity {
  static readonly table = "users";
  static readonly columns = { id: id.name("user_id"), name: Column.string(30) };
}
const dialect = "sqlite";
const initial = () => generateMigration({ dialect, entities: [User] });

describe("migration generation", () => {
  it("protects the scheduler's checkpoint table from application migrations", () => {
    class Task extends Entity {
      static readonly table = "stele_cleanup_schedule";
      static readonly columns = { id };
    }
    expect(() =>
      generateMigration({ dialect: "postgres", entities: [Task] }),
    ).toThrow(/reserved for scheduled cleanup/);
  });
  it("reads legacy scheduler table names for manual migration without generating a DROP", () => {
    const previous = JSON.parse(JSON.stringify(initial().schema));
    previous.tables[0].name = "stele_cleanup_schedule";
    class Historical extends Entity {
      static readonly table = "stele_cleanup_schedule";
      static readonly columns = User.columns;
    }
    const unchanged = generateMigration({ dialect, entities: [Historical], previous });
    expect(unchanged.up).toEqual([]);
    expect(unchanged.down).toEqual([]);
    expect(unchanged.manual).toEqual([]);
    const change = generateMigration({ dialect, entities: [User], previous });
    expect(change.manual.join(" ")).toContain("stele_cleanup_schedule");
    expect(change.up.join(" ")).not.toContain("DROP TABLE");
  });
  it("keeps historical out-of-range defaults readable while generating a corrective migration", () => {
    class Counter extends Entity {
      static readonly table = "counters";
      static readonly columns = { id, value: Column.integer().default(1) };
    }
    const config = { dialect: "postgres", entities: [Counter] } as const;
    const previous = JSON.parse(
      JSON.stringify(generateMigration(config).schema),
    );
    previous.tables[0].columns.find(
      (c: { name: string }) => c.name === "value",
    ).default.value = 2147483648;
    const change = generateMigration({ ...config, previous });
    expect(change.manual).toEqual([
      "Review changes to counters.value (default)",
    ]);
    expect(change.up).toEqual([]);
  });
  for (const dialect of ["postgres", "mysql", "sqlite"] as const) {
    it("validates integer defaults for " + dialect, () => {
      const plan = (value: number) => {
        class Metric extends Entity {
          static readonly table = "metrics";
          static readonly columns = {
            id,
            score: Column.integer().default(value),
          };
        }
        return generateMigration({ dialect, entities: [Metric] });
      };
      for (const n of [-2147483648, 2147483647])
        expect(plan(n).up[0]).toContain("DEFAULT " + n);
      for (const n of [-2147483649, 2147483648]) {
        if (dialect === "sqlite")
          expect(plan(n).up[0]).toContain("DEFAULT " + n);
        else expect(() => plan(n)).toThrow(/metrics.score.*INTEGER/);
      }
    });
  }
  it("uses physical names, deterministic order and only explicit references", () => {
    const run = vi.fn();
    class Article extends Entity {
      static readonly table = "articles";
      static readonly columns = {
        id,
        ownerId: Column.integer()
          .name("owner_id")
          .references(() => User),
      };
      static readonly relations = {
        owner: Relation.belongsTo(() => {
          run();
          return User;
        }, "ownerId"),
      };
      static readonly hooks = { beforeInsert: run };
      constructor() {
        super();
        run();
      }
    }
    class Link extends Entity {
      static readonly table = "links";
      static readonly columns = {
        id,
        ownerId: Column.integer().name("owner_id"),
      };
      static readonly relations = Article.relations;
    }
    const entities = [Link, Article, User];
    const plan = generateMigration({ dialect, entities });
    expect(
      generateMigration({ dialect, entities: [...entities].reverse() }),
    ).toEqual(plan);
    expect(plan.up).toHaveLength(4);
    expect(plan.up.filter((s) => s.startsWith("CREATE INDEX"))).toEqual([
      expect.stringContaining('ON "articles" ("owner_id")'),
    ]);
    const sql = plan.up.join("\n");
    expect(sql.indexOf('CREATE TABLE "users"')).toBeLessThan(
      sql.indexOf('CREATE TABLE "articles"'),
    );
    expect(sql.match(/FOREIGN KEY/g)).toHaveLength(1);
    expect(sql).toContain(
      'FOREIGN KEY ("owner_id") REFERENCES "users" ("user_id")',
    );
    expect(plan.down.join(" ")).toMatch(
      /DROP TABLE "articles".*DROP TABLE "users"/,
    );
    expect(plan.manual).toEqual([]);
    const previous = JSON.parse(JSON.stringify(plan.schema));
    expect(JSON.stringify(previous)).not.toMatch(/hooks|ownerId|relations/);
    expect(generateMigration({ dialect, entities, previous })).toMatchObject({
      up: [],
      down: [],
      manual: [],
    });
    expect(run).not.toHaveBeenCalled();
    expect(() => generateMigration({ dialect, entities: [Article] })).toThrow(
      /target/i,
    );
  });

  it("adds compatible columns and ignores a renamed property retaining its SQL name", () => {
    class Next extends User {
      static override readonly columns = {
        ...User.columns,
        active: Column.boolean().default(false),
        note: Column.text().nullable(),
      };
    }
    const plan = generateMigration({
      dialect,
      entities: [Next],
      previous: initial().schema,
    });
    expect(plan.up).toHaveLength(2);
    expect(plan.up[0]).toContain('ALTER TABLE "users" ADD COLUMN "active"');
    expect(plan.up[0]).toContain("DEFAULT 0");
    expect(plan.down[0]).toContain('DROP COLUMN "note"');
    expect(plan.manual).toEqual([]);
    class Renamed extends Entity {
      static readonly table = "users";
      static readonly columns = {
        id: User.columns.id,
        fullName: Column.string(30).name("name"),
      };
    }
    expect(
      generateMigration({
        dialect,
        entities: [Renamed],
        previous: initial().schema,
      }).up,
    ).toEqual([]);
  });

  it("requires manual steps for removals, ambiguous renames, and risky additions", () => {
    const previous = initial().schema;
    class Next extends Entity {
      static readonly table = "users";
      static readonly columns = {
        id: User.columns.id,
        label: Column.string(30).nullable(),
      };
    }
    const plan = generateMigration({ dialect, previous, entities: [Next] });
    expect(plan.up).toEqual([]);
    expect(plan.down).toEqual([]);
    expect(plan.manual.join(" ")).toMatch(/name.*label/);
    class Modified extends Entity {
      static readonly table = "users";
      static readonly columns = {
        id: User.columns.id,
        name: Column.string(5),
        age: Column.integer(),
        code: Column.string().unique().nullable(),
        note: Column.text().nullable(),
      };
    }
    const modified = generateMigration({
      dialect,
      previous,
      entities: [Modified],
    });
    expect(modified.up).toHaveLength(1);
    expect(modified.up[0]).toContain('"note"');
    expect(modified.manual).toHaveLength(3);
    const removed = generateMigration({ dialect, previous, entities: [] });
    expect(removed.up).toEqual([]);
    expect(removed.manual.join(" ")).toContain("users");
  });

  it("rejects malformed, incompatible and ambiguous schemas", () => {
    const { schema } = initial();
    for (const previous of [
      null,
      {},
      { ...schema, version: 2 },
      { ...schema, dialect: "mysql" },
      { ...schema, tables: [...schema.tables, ...schema.tables] },
      { ...schema, tables: [{ name: "users;--", columns: [] }] },
      { ...schema, tables: [{ name: "users", columns: [{ name: "id" }] }] },
    ])
      expect(() =>
        generateMigration({ previous, dialect, entities: [User] }),
      ).toThrow();
    expect(() =>
      generateMigration({ dialect, entities: [User, User] }),
    ).toThrow(/duplicate/i);
    class Invalid extends Entity {
      static readonly table = "invalid";
      static readonly columns = {
        id,
        userId: Column.string().references(() => User),
      };
    }
    expect(() =>
      generateMigration({ dialect, entities: [User, Invalid] }),
    ).toThrow(/incompatible/i);
  });

  it("supports self references and leaves mutual dependencies for review", () => {
    class Category extends Entity {
      static readonly table = "categories";
      static readonly columns = {
        id,
        parentId: Column.integer()
          .nullable()
          .references(() => Category),
      };
    }
    class First extends Entity {
      static readonly table = "firsts";
      static readonly columns = {
        id,
        second: Column.integer().references(() => Second),
      };
    }
    class Second extends Entity {
      static readonly table = "seconds";
      static readonly columns = {
        id,
        first: Column.integer().references(() => First),
      };
    }
    const plan = generateMigration({
      dialect,
      entities: [First, Second, Category],
    });
    expect(plan.up).toHaveLength(2);
    expect(plan.up[0]).toContain('REFERENCES "categories" ("id")');
    expect(plan.up[1]).toContain('ON "categories" ("parentId")');
    expect(plan.manual).toHaveLength(2);
  });

  it("accounts for dialect-specific defaults and add-column restrictions", () => {
    class Expanded extends User {
      static override readonly columns = {
        ...User.columns,
        created: Column.datetime().defaultNow(),
      };
    }
    const sqlite = generateMigration({
      dialect,
      entities: [Expanded],
      previous: initial().schema,
    });
    expect(sqlite.up).toEqual([]);
    expect(sqlite.manual.join(" ")).toContain("users.created");
    for (const engine of ["mysql", "postgres"] as const) {
      const { schema } = generateMigration({
        dialect: engine,
        entities: [User],
      });
      const plan = generateMigration({
        dialect: engine,
        entities: [Expanded],
        previous: schema,
      });
      expect(plan.manual).toEqual([]);
      expect(plan.up[0]).toContain("CURRENT_TIMESTAMP(3)");
    }
  });

  it("reads the last snapshot, skips empty diffs and keeps manual work pending", async ({
    onTestFinished,
  }) => {
    const directory = await mkdtemp(join(tmpdir(), "stele-migrations-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const config = {
      dialect,
      directory,
      entities: [User],
      name: "init",
    } as const;
    await expect(
      writeMigration({ ...config, name: "../escape" }),
    ).rejects.toThrow(/name/i);
    const first = await writeMigration(config);
    const dir = first!.path;
    expect((await readdir(dir)).sort()).toEqual([
      "down.sql",
      "schema.json",
      "up.sql",
    ]);
    expect(await readFile(join(dir, "up.sql"), "utf8")).toContain(
      'CREATE TABLE "users"',
    );
    expect(await readFile(join(dir, "down.sql"), "utf8")).toContain(
      'DROP TABLE "users"',
    );
    expect(
      JSON.parse(await readFile(join(dir, "schema.json"), "utf8")),
    ).toEqual(initial().schema);
    expect(await writeMigration(config)).toBeUndefined();
    const change = { ...config, name: "retire", entities: [] };
    const second = await writeMigration(change);
    expect(second!.manual).toHaveLength(1);
    expect(await readFile(join(second!.path, "up.sql"), "utf8")).toContain(
      "TODO",
    );
    expect(await readFile(join(second!.path, "up.sql"), "utf8")).not.toContain(
      "DROP TABLE",
    );
    await expect(writeMigration(change)).rejects.toThrow(/pending/i);
    await rename(
      join(second!.path, "schema.pending.json"),
      join(second!.path, "schema.json"),
    );
    expect(await writeMigration(change)).toBeUndefined();
  });
});
