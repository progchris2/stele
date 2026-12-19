import { expect, it } from "vitest";
import { Column, Entity, generateMigration } from "../src";

const id = Column.integer().primary();
const owner = Column.integer().name("owner_id");
class User extends Entity {
  static readonly table = "users";
  static readonly columns = { id };
}
class Article extends Entity {
  static readonly table = "articles";
  static readonly columns = {
    id: id.index(),
    owner: owner.references(() => User).index(),
    editor: Column.integer()
      .index()
      .unique()
      .references(() => User),
    title: Column.string().index().name("order").nullable().index(),
  };
  declare id: number;
  declare owner: number;
  declare editor: number;
  declare title: string | null;
}

for (const dialect of ["sqlite", "postgres", "mysql"] as const) {
  const config = { dialect, entities: [Article, User] };
  it("only generates non-redundant physical indexes on " + dialect, () => {
    const plan = generateMigration(config);
    const indexes = plan.up.filter((s) => s.startsWith("CREATE INDEX"));
    const mysql = dialect === "mysql";
    expect(indexes).toHaveLength(mysql ? 1 : 2);
    expect(indexes.join(" ")).not.toMatch(/\(["`](id|editor)["`]\)/);
    expect(indexes[0]).toContain(
      mysql ? "ON `articles` (`order`)" : 'ON "articles" ("order")',
    );
    if (!mysql) expect(indexes[1]).toContain('ON "articles" ("owner_id")');
    expect(plan.manual).toEqual([]);
    expect(owner.options.indexed).toBeUndefined();
    expect(Article.metadata().columns.title.indexed).toBe(true);
    expect(
      generateMigration({ ...config, previous: plan.schema }),
    ).toMatchObject({ up: [], down: [], manual: [] });
    const previous = JSON.parse(JSON.stringify(plan.schema));
    for (const column of previous.tables[0].columns) delete column.index;
    const change = generateMigration({ ...config, previous });
    expect(change.up).toEqual(indexes);
    expect(change.down).toHaveLength(indexes.length);
    expect(change.down[0]).toMatch(
      mysql ? /^DROP INDEX .+ ON `articles`;/ : /^DROP INDEX "[^"]+";$/,
    );
    expect(change.manual).toHaveLength(indexes.length);
    expect(change.manual.join(" ")).toMatch(/articles.order.*lock/i);
    if (!mysql) expect(change.manual.join(" ")).toContain("articles.owner_id");
  });

  it(
    "orders reviewed additions and reverses a standalone index change on " +
      dialect,
    () => {
      class Extended extends User {
        static override readonly columns = {
          ...User.columns,
          tenant: Column.integer().nullable().index(),
        };
      }
      class Plain extends User {
        static override readonly columns = {
          ...User.columns,
          tenant: Column.integer().nullable(),
        };
      }
      const before = generateMigration({ dialect, entities: [User] }).schema;
      const next = generateMigration({
        dialect,
        entities: [Extended],
        previous: before,
      });
      expect(next.manual).toHaveLength(1);
      expect(next.up.map((s) => s.split(" ")[0])).toEqual(["ALTER", "CREATE"]);
      expect(next.down.map((s) => s.split(" ")[0])).toEqual(["DROP", "ALTER"]);
      const remove = generateMigration({
        dialect,
        entities: [Plain],
        previous: next.schema,
      });
      expect(remove.manual).toHaveLength(1);
      expect(remove.up).toEqual([next.down[0]!]);
      expect(remove.down).toEqual([next.up[1]!]);
    },
  );
}

it("keeps physical index names stable, distinct and within the PostgreSQL identifier limit", () => {
  const base = "x".repeat(57);
  class Long extends Entity {
    static readonly table = base;
    static readonly columns = {
      id,
      a: owner.name(base + "1").index(),
      b: owner.name(base + "2").index(),
    };
  }
  const config = { entities: [Long], dialect: "postgres" } as const;
  const first = generateMigration(config);
  const names = first.schema.tables[0]!.columns.flatMap((c) =>
    c.index ? [c.index] : [],
  );
  expect(new Set(names).size).toBe(2);
  for (const name of names) expect(name.length).toBeLessThanOrEqual(63);
  expect(generateMigration(config)).toEqual(first);
  for (const index of [true, null, "bad/name", "a".repeat(64), names[1]]) {
    const previous = JSON.parse(JSON.stringify(first.schema));
    previous.tables[0].columns[1].index = index;
    expect(() => generateMigration({ ...config, previous })).toThrow(
      /invalid migration schema/i,
    );
  }
});

it("includes index SQL when a new foreign key needs a manual backfill", () => {
  class Draft extends Entity {
    static readonly table = Article.table;
    static readonly columns = { id };
  }
  class Published extends Draft {
    static override readonly columns = {
      id,
      owner: owner.references(() => User),
    };
  }
  const dialect = "postgres";
  const previous = generateMigration({
    dialect,
    entities: [User, Draft],
  }).schema;
  const plan = generateMigration({
    dialect,
    entities: [User, Published],
    previous,
  });
  expect(plan.manual.join(" ")).toMatch(
    /articles.owner_id.*before creating its index/i,
  );
  expect(plan.up).toEqual([
    expect.stringContaining('ON "articles" ("owner_id")'),
  ]);
  expect(plan.down).toEqual([expect.stringContaining("DROP INDEX")]);
});

it("leaves MySQL text prefix decisions to the reviewer", () => {
  class Note extends Entity {
    static readonly table = "notes";
    static readonly columns = {
      id,
      value: Column.text().index(),
      label: Column.string(1024).index(),
    };
  }
  const plan = generateMigration({ dialect: "mysql", entities: [Note] });
  expect(plan.manual.join(" ")).toMatch(/notes.value.*prefix/i);
  expect(plan.manual.join(" ")).toContain("notes.label");
  expect(plan.up.join(" ")).not.toContain("CREATE INDEX");
});
