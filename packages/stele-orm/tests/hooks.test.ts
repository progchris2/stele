import { ConfigService } from "stele-core";
import { DatabaseService, type DatabaseSession } from "stele-database";
import { describe, expect, it, vi, type TestContext } from "vitest";
import {
  Entity,
  Column,
  EntityMapper,
  EntityRepository,
  Relation,
  type EntityHooks,
} from "../src";

const engines = [
  ["sqlite", "sqlite://:memory:", "INTEGER PRIMARY KEY AUTOINCREMENT", "TEXT"],
  [
    "postgres",
    process.env.STELE_TEST_POSTGRES_URL,
    "SERIAL PRIMARY KEY",
    "TIMESTAMPTZ",
  ],
  [
    "mysql",
    process.env.STELE_TEST_MYSQL_URL,
    "INTEGER PRIMARY KEY AUTO_INCREMENT",
    "DATETIME(3)",
  ],
] as const;

describe("Hook declarations", () => {
  it("checks hook names and snapshots callbacks without invoking them", () => {
    const afterLoad = vi.fn();
    class Model extends Entity {
      static readonly table = "items";
      static readonly columns = { id: Column.integer().primary() };
      static readonly hooks = { afterLoad };
      declare id: number;
    }
    const metadata = Model.metadata();
    Model.hooks.afterLoad = vi.fn();
    expect(Object.isFrozen(metadata.hooks)).toBe(true);
    expect(metadata.hooks.afterLoad).toBe(afterLoad);
    new EntityMapper(Model).hydrate({ id: 1 });
    expect(afterLoad).not.toHaveBeenCalled();
    for (const hooks of [
      null,
      [],
      { beforeSave() {} },
      { afterUpdate: true },
    ]) {
      class Invalid extends Entity {
        static readonly table = "invalid";
        static readonly columns = Model.columns;
        static readonly hooks = hooks;
      }
      expect(() => Reflect.apply(Entity.metadata, Invalid, [])).toThrow(/hook/);
    }
  });
});

for (const [dialect, url, generated, timestamp] of engines) {
  if (!url) continue;
  describe("Lifecycle on " + dialect, () => {
    async function setup({ onTestFinished }: TestContext) {
      const suffix = crypto.randomUUID().replaceAll("-", "");
      const events: string[] = [];
      const sessions: DatabaseSession[] = [];
      const audit = "audit_" + suffix;
      const control = { fail: "", audit: false, tamper: false };
      async function event(name: string, db: DatabaseSession) {
        await Promise.resolve();
        sessions.push(db);
        events.push(name);
        if (control.audit) await db.table(audit).insert({ label: name });
        if (control.fail === name) throw new Error("failed " + name);
      }
      class User extends Entity {
        static readonly table = "users_" + suffix;
        static readonly columns = {
          id: Column.integer().primary().autoIncrement(),
          fullName: Column.string().name("full_name"),
          touchedAt: Column.datetime().name("touched_at"),
        };
        static readonly relations = {
          posts: Relation.hasMany(() => Post, "ownerId"),
        };
        static readonly hooks = {
          async beforeInsert(values, { db, table }) {
            expect(table).toBe(User.table);
            await event("beforeInsert", db);
            values.fullName = values.fullName?.trim() ?? "Default";
            values.touchedAt ??= new Date("2026-01-01T00:00:00Z");
            values.touchedAt.setUTCFullYear(2026);
          },
          async afterInsert(user, { db }) {
            expect(user).toBeInstanceOf(User);
            expect(user.id).toBeGreaterThan(0);
            await event("afterInsert", db);
          },
          async beforeUpdate(changes, { db, id }) {
            expect(typeof id).toBe("number");
            expect(Object.keys(changes)).toEqual(["fullName"]);
            await event("beforeUpdate", db);
            changes.fullName = changes.fullName!.trim();
            changes.touchedAt = new Date("2027-01-01T00:00:00Z");
            if (control.tamper) Object.assign(changes, { id: 5 });
          },
          async afterUpdate(user, { db, id }) {
            expect(user.id).toBe(id);
            expect(user.touchedAt.getUTCFullYear()).toBe(2027);
            await event("afterUpdate", db);
          },
          async beforeDelete(id, { db }) {
            expect(typeof id).toBe("number");
            await event("beforeDelete", db);
          },
          async afterDelete(count, { db, id }) {
            expect(count).toBe(1);
            expect(typeof id).toBe("number");
            await event("afterDelete", db);
          },
          async afterLoad(user, { db }) {
            await event("user", db);
            user.display =
              user.posts?.map((post) => post.display).join(",") ??
              user.fullName;
          },
        } satisfies EntityHooks<typeof User>;
        declare id: number;
        declare fullName: string;
        declare touchedAt: Date;
        declare posts?: Post[];
        display = "";
      }
      class Post extends Entity {
        static readonly table = "posts_" + suffix;
        static readonly columns = {
          id: Column.integer().primary(),
          ownerId: Column.integer().name("owner_id"),
        };
        static readonly relations = {
          owner: Relation.belongsTo(() => User, "ownerId"),
        };
        static readonly hooks = {
          afterLoad(post) {
            if (control.fail === "post") throw new Error("failed post");
            events.push("post");
            post.display = "post-" + post.id;
          },
        } satisfies EntityHooks<typeof Post>;
        declare id: number;
        declare ownerId: number;
        declare owner?: User | null;
        display = "";
      }
      class Users extends EntityRepository<User> {
        readonly entity = User;
      }
      class Posts extends EntityRepository<Post> {
        readonly entity = Post;
      }
      const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
      await db.start();
      onTestFinished(async () => {
        try {
          for (const name of [Post.table, User.table, audit])
            await db.query(`DROP TABLE IF EXISTS ${name}`);
        } finally {
          await db.stop();
        }
      });
      await db.query(
        `CREATE TABLE ${User.table} (id ${generated},full_name VARCHAR(255) NOT NULL,touched_at ${timestamp} NOT NULL)`,
      );
      await db.query(
        `CREATE TABLE ${Post.table} (id INTEGER PRIMARY KEY,owner_id INTEGER NOT NULL)`,
      );
      await db.query(`CREATE TABLE ${audit} (label VARCHAR(100))`);
      return {
        db,
        users: new Users(db),
        posts: new Posts(db),
        User,
        Post,
        Users,
        audit,
        events,
        sessions,
        control,
      };
    }

    it("awaits hooks on field copies and dispatches save exactly once per write", async (context) => {
      const { users, User, events, sessions } = await setup(context);
      const initial = new User();
      initial.fullName = " Ann ";
      initial.touchedAt = new Date("2000-01-01T00:00:00Z");
      const user = await users.save(initial);
      expect(user.fullName).toBe("Ann");
      expect(initial.fullName).toBe(" Ann ");
      expect(initial.touchedAt.getUTCFullYear()).toBe(2000);
      expect(user.touchedAt.getUTCFullYear()).toBe(2026);
      expect(sessions[0]).toBe(sessions[1]);
      expect(events).toEqual(["beforeInsert", "afterInsert"]);
      events.length = 0;
      user.fullName = " Ana ";
      const updated = await users.save(user);
      expect(updated.fullName).toBe("Ana");
      expect(user.fullName).toBe(" Ana ");
      expect(events).toEqual(["beforeUpdate", "afterUpdate"]);
      events.length = 0;
      await users.save(updated);
      expect(events).toEqual([]);
      const changes = { fullName: " Dana " };
      expect((await users.update(user.id, changes))?.fullName).toBe("Dana");
      expect(changes).toEqual({ fullName: " Dana " });
      expect(await users.delete(user.id)).toBe(1);
      expect(events).toEqual([
        "beforeUpdate",
        "afterUpdate",
        "beforeDelete",
        "afterDelete",
      ]);
      events.length = 0;
      expect(await users.update(user.id, changes)).toBeUndefined();
      expect(await users.delete(user.id)).toBe(0);
      expect(events).toEqual(["beforeUpdate", "beforeDelete"]);
    });

    it("rolls back hook writes and the entity write together, including deletion", async (context) => {
      const { users, db, User, audit, control } = await setup(context);
      control.audit = true;
      for (const fail of ["beforeInsert", "afterInsert"]) {
        control.fail = fail;
        await expect(users.create({})).rejects.toThrow("failed " + fail);
        expect(await users.count()).toBe(0);
        expect(await db.table(audit).count()).toBe(0);
      }
      control.fail = "";
      const user = await users.create({});
      expect(user.fullName).toBe("Default");
      control.fail = "afterUpdate";
      await expect(users.update(user.id, { fullName: "Lost" })).rejects.toThrow(
        "failed afterUpdate",
      );
      control.fail = "afterDelete";
      await expect(users.delete(user.id)).rejects.toThrow("failed afterDelete");
      expect((await db.table(User.table).first())?.full_name).toBe("Default");
      control.tamper = true;
      await expect(users.update(user.id, { fullName: "Lost" })).rejects.toThrow(
        "primary key",
      );
      expect(await db.table(audit).count()).toBe(2);
    });

    it("shares the session and never preloads the old row", async (context) => {
      const { users, db, Users, sessions, events } = await setup(context);
      const user = await users.create({});
      sessions.length = 0;
      events.length = 0;
      await expect(
        db.transaction(async (tx) => {
          const statements = vi.spyOn(tx, "query");
          await users.update(user.id, { fullName: "New" });
          expect(statements).toHaveBeenCalledTimes(2);
          await new Users(tx).delete(user.id);
          expect(statements).toHaveBeenCalledTimes(3);
          expect(sessions).toHaveLength(4);
          expect(sessions.every((session) => session === tx)).toBe(true);
          throw new Error("cancel");
        }),
      ).rejects.toThrow("cancel");
      expect((await users.findById(user.id))?.fullName).toBe("Default");
    });

    it("runs afterLoad once per hydrated instance, children first, without extra SQL", async (context) => {
      const { users, posts, User, Post, db, events } = await setup(context);
      const user = await users.create({});
      await db.table(Post.table).insert([
        { id: 1, owner_id: user.id },
        { id: 2, owner_id: user.id },
      ]);
      events.length = 0;
      const queries = vi.spyOn(db, "query");
      const page = await users.paginate(1, 10, { with: ["posts", "posts"] });
      expect(queries).toHaveBeenCalledTimes(3);
      expect(events).toEqual(["post", "post", "user"]);
      expect(page.data[0]?.display).toBe("post-1,post-2");
      events.length = 0;
      await users.load(page.data, "posts");
      expect(events).toEqual(["post", "post"]);
      events.length = 0;
      await posts.findAll({ with: ["owner"] });
      expect(events).toEqual(["user", "post", "post"]);
      events.length = 0;
      await users.findById(user.id);
      await users.findOneBy({ fullName: "Default" });
      await users.findBy({ fullName: "Default" });
      await users.findById(-1);
      await users.count();
      new EntityMapper(User, db.dialect).hydrate({
        id: 1,
        full_name: "Ada",
        touched_at: "2026-01-01 10:00:00",
      });
      expect(events).toEqual(["user", "user", "user"]);
    });

    it("propagates read failures and leaves existing parents alone on relation failure", async (context) => {
      const { users, Post, db, control } = await setup(context);
      const user = await users.create({});
      await db.table(Post.table).insert({ id: 1, owner_id: user.id });
      control.fail = "post";
      await expect(users.load(user, "posts")).rejects.toThrow("failed post");
      expect(user.posts).toBeUndefined();
      control.fail = "user";
      await expect(users.findById(user.id)).rejects.toThrow("failed user");
    });
  });
}
