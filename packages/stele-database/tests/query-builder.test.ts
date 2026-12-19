import { ConfigService } from "stele-core";
import { describe, expect, it, type TestContext, vi } from "vitest";
import { DatabaseService, QueryBuilder, type DatabaseExecutor } from "../src";
import { engines } from "./engines";

interface User {
  id: number;
  name: string;
  score: number | null;
}

function tableName() {
  return "stele_" + crypto.randomUUID().replaceAll("-", "");
}

async function setup(url: string, { onTestFinished }: TestContext) {
  const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
  const table = tableName();
  const posts = tableName();
  const users = db.table<User>(table);
  await db.start();
  onTestFinished(async () => {
    try {
      await db.query(`DROP TABLE IF EXISTS ${posts}`);
      await db.query(`DROP TABLE IF EXISTS ${table}`);
    } finally {
      await db.stop();
    }
  });
  await db.query(
    `CREATE TABLE ${table} (id INTEGER PRIMARY KEY, name VARCHAR(100), score INTEGER)`,
  );
  return { db, users, table, posts };
}

for (const [dialect, url] of engines) {
  if (!url) continue;

  describe("QueryBuilder on " + dialect, () => {
    it("reuses filters safely across reads, pagination and aggregates", async (context) => {
      const { users } = await setup(url, context);
      expect(
        await users.insert([
          { id: 1, name: "Ada", score: 1 },
          { name: "Ben", score: 2, id: 2 },
          { id: 3, name: "Ann", score: 4 },
          { id: 4, name: "Sam", score: null },
        ]),
      ).toBe(4);
      const scored = users.whereNotNull("score").orderBy("score", "desc");
      const [page, all, first] = await Promise.all([
        scored.select("id", "name").paginate(2, 2),
        users.count(),
        scored.where("score", "<", 4).first(),
      ]);
      expect(page).toEqual({
        data: [{ id: 1, name: "Ada" }],
        total: 3,
        page: 2,
        perPage: 2,
        lastPage: 2,
      });
      expect(all).toBe(4);
      expect(first).toEqual({ id: 2, name: "Ben", score: 2 });
      expect(await scored.offset(2).select("name").get()).toEqual([
        { name: "Ada" },
      ]);
      expect(await scored.limit(0).first()).toBeUndefined();
      expect(await users.whereIn("id", []).get()).toEqual([]);
      expect(await users.where("score", null).count()).toBe(1);
      expect(await users.whereNull("score").sum("score")).toBeNull();
      expect(await users.whereIn("id", [1, 2]).avg("score")).toBe(1.5);
      expect(await scored.sum("score")).toBe(7);
      expect(await users.min("score")).toBe(1);
      expect(await users.max("score")).toBe(4);
      expect(await users.limit(1).count("score")).toBe(3);
      expect(
        await users
          .where("id", 1)
          .orWhere("name", "like", "A%")
          .where("score", ">=", 2)
          .select("name")
          .get(),
      ).toEqual([{ name: "Ann" }]);
    });

    it("qualifies columns and supports explicit aliases on joins", async (context) => {
      const { db, table, users, posts } = await setup(url, context);
      await db.query(
        `CREATE TABLE ${posts} (id INTEGER PRIMARY KEY, author_id INTEGER, title VARCHAR(100))`,
      );
      await users.insert([
        { id: 1, name: "Ada" },
        { id: 2, name: "Ben" },
      ]);
      await db.table(posts).insert({ id: 10, author_id: 1, title: "Hello" });
      const joined = users.join(posts, "id", "author_id");
      expect(await joined.get()).toEqual([{ id: 1, name: "Ada", score: null }]);
      expect(await joined.where(`${posts}.id`, 10).count()).toBe(1);
      expect(
        await users
          .leftJoin(posts, `${table}.id`, `${posts}.author_id`)
          .select({ user: "name", post: `${posts}.title` })
          .orderBy("id")
          .get(),
      ).toEqual([
        { user: "Ada", post: "Hello" },
        { user: "Ben", post: null },
      ]);
    });

    it("binds writes in SQL order and preserves transaction scope", async (context) => {
      const { db, table, users } = await setup(url, context);
      const name = "O'Brien'); -- ?";
      await users.insert({ id: 1, name, score: null });
      const original = users.where("name", name);
      expect((await original.first())?.id).toBe(1);
      // SQLite double-quoted string compatibility must not turn a typo into
      // a true predicate on every row.
      await expect(
        db.table(table).where("typo", "typo").delete(),
      ).rejects.toThrow();
      expect(await users.where({ id: 1, score: null }).count()).toBe(1);
      await expect(
        db.transaction(async (tx) => {
          const query = tx.table<User>(table);
          expect(
            await query
              .where("id", 1)
              .whereNull("score")
              .update({ name: "Ada", score: 2 }),
          ).toBe(1);
          expect(await original.count()).toBe(0);
          expect(await users.where("score", 2).delete()).toBe(1);
          throw new Error("cancel");
        }),
      ).rejects.toThrow("cancel");
      expect(await original.count()).toBe(1);
      const expired = await db.transaction(async (tx) => {
        await original.update({ score: 9 });
        return tx.table(table);
      });
      await expect(expired.get()).rejects.toThrow("closed");
      expect(await original.max("score")).toBe(9);
      expect(await users.whereIn("id", []).delete()).toBe(0);
      expect(await original.delete()).toBe(1);
    });
  });
}

describe("SQL generation", () => {
  const query = vi.fn(async () => ({ rows: [], count: 0 }));
  const executor: DatabaseExecutor = { dialect: "postgres", query };
  const users = QueryBuilder.from<User>(executor, "users");

  it("generates stable bindings with quoted identifiers", () => {
    const ids = [2, 3];
    const filtered = users
      .where("name", "Sam")
      .whereIn("id", ids)
      .select("name")
      .limit(5);
    ids.push(4);
    expect(filtered.toSQL()).toEqual({
      sql: 'SELECT "name" FROM "users" WHERE ("name" = $1 AND "id" IN ($2, $3)) LIMIT $4',
      parameters: ["Sam", 2, 3, 5],
    });
    const mysql = QueryBuilder.from({ ...executor, dialect: "mysql" }, "order");
    expect(mysql.where("select", "x").toSQL()).toEqual({
      sql: "SELECT * FROM `order` WHERE `select` = ?",
      parameters: ["x"],
    });
    expect(
      QueryBuilder.from({ ...executor, dialect: "sqlite" }, "users")
        .where("id", 4)
        .toSQL(),
    ).toEqual({ sql: "SELECT * FROM `users` WHERE `id` = ?", parameters: [4] });
  });

  it("rejects malformed inputs before execution", async () => {
    const unsafe = QueryBuilder.from(executor, "users; DROP TABLE users");
    expect(() => unsafe.toSQL()).toThrow("identifier");
    expect(() => users.select({ "x AS y": "id" }).toSQL()).toThrow(
      "identifier",
    );
    expect(() => users.select("id", "posts.id")).toThrow("Duplicate");
    expect(() => users.where("x.id OR 1=1", 1).toSQL()).toThrow("identifier");
    expect(() => users.where("id", "= ? OR true --" as "=", 1).toSQL()).toThrow(
      "operator",
    );
    expect(() => users.orderBy("id", "desc; --" as "asc").toSQL()).toThrow(
      "direction",
    );
    expect(() => users.where("score", ">", null).toSQL()).toThrow("null");
    expect(() => users.where({})).toThrow("Empty filter");
    expect(() => users.limit(-1)).toThrow(RangeError);
    expect(() => users.offset(1.5)).toThrow(RangeError);
    await expect(users.paginate(0)).rejects.toThrow(RangeError);
    await expect(users.paginate(Number.MAX_SAFE_INTEGER, 3)).rejects.toThrow(
      RangeError,
    );
    await expect(users.insert([])).rejects.toThrow("values");
    await expect(users.insertReturning({}, "id;--" as "id")).rejects.toThrow(
      "identifier",
    );
    await expect(users.insertReturning([] as {}, "id")).rejects.toThrow(
      "single row",
    );
    await expect(
      users.where("id", 1).insertReturning({}, "id"),
    ).rejects.toThrow("filters");
    await expect(users.insert([{ id: 1 }, { score: 2 }])).rejects.toThrow(
      "columns",
    );
    await expect(users.where("id", 1).insert({ id: 2 })).rejects.toThrow(
      "filters",
    );
    await expect(users.update({ name: "oops" })).rejects.toThrow("filter");
    await expect(users.delete()).rejects.toThrow("filter");
    await expect(users.where("id", 1).limit(1).delete()).rejects.toThrow(
      "Read clauses",
    );
    await expect(users.where("id", 1).update({})).rejects.toThrow("values");
    expect(query).not.toHaveBeenCalled();
  });
});
