import { ConfigService } from "stele-core";
import { DatabaseService } from "stele-database";
import { describe, it, expect, type TestContext } from "vitest";
import { Entity, Column, EntityRepository } from "../src";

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

for (const [dialect, url, generated, timestamp] of engines) {
  if (!url) continue;
  describe("EntityRepository on " + dialect, () => {
    async function setup({ onTestFinished }: TestContext) {
      const suffix = crypto.randomUUID().replaceAll("-", "");
      class User extends Entity {
        static readonly table = "users_" + suffix;
        static readonly columns = {
          id: Column.integer().name("user_id").primary().autoIncrement(),
          fullName: Column.string(50).name("full_name"),
          active: Column.boolean().default(true),
          note: Column.text().nullable(),
          createdAt: Column.datetime().name("created_at").defaultNow(),
        };
        declare id: number;
        declare fullName: string;
        declare active: boolean;
        declare note: string | null;
        declare createdAt: Date;
        display() {
          return this.fullName.toUpperCase();
        }
      }
      class Users extends EntityRepository<User> {
        readonly entity = User;
        byName(fullName: string) {
          return this.findOneBy({ fullName });
        }
        async inactive() {
          const rows = await this.query().where("active", false).get();
          return rows.map((row) => this.hydrate(row));
        }
      }
      class Team extends Entity {
        static readonly table = "teams_" + suffix;
        static readonly columns = {
          code: Column.string(20).name("team_code").primary(),
          label: Column.string(),
        };
        declare code: string;
        declare label: string;
      }
      class Teams extends EntityRepository<Team> {
        readonly entity = Team;
      }
      const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
      const users = new Users(db);
      const teams = new Teams(db);
      await db.start();
      onTestFinished(async () => {
        try {
          await db.query(`DROP TABLE IF EXISTS ${User.table}`);
          await db.query(`DROP TABLE IF EXISTS ${Team.table}`);
        } finally {
          await db.stop();
        }
      });
      await db.query(
        `CREATE TABLE ${User.table} (user_id ${generated},full_name VARCHAR(50) NOT NULL, active BOOLEAN DEFAULT TRUE, note TEXT, created_at ${timestamp} DEFAULT CURRENT_TIMESTAMP${dialect === "mysql" ? "(3)" : ""})`,
      );
      await db.query(
        `CREATE TABLE ${Team.table} (team_code VARCHAR(20) PRIMARY KEY,label VARCHAR(255) NOT NULL)`,
      );
      return { db, User, Users, users, Team, teams };
    }

    it("returns generated keys, defaults and hydrated queries with physical aliases", async (context) => {
      const { User, users } = await setup(context);
      const [ada, ben] = await Promise.all([
        users.create({ fullName: "O'Brien" }),
        users.create({ fullName: "Ben", active: false, note: "" }),
      ]);
      expect(ada).toBeInstanceOf(User);
      expect(ada.display()).toBe("O'BRIEN");
      expect(ada.createdAt).toBeInstanceOf(Date);
      expect(ada.id).not.toBe(ben.id);
      expect(ada.active).toBe(true);
      expect(ada.note).toBeNull();
      expect(await users.findById(ben.id)).toEqual(ben);
      expect(await users.byName(ada.fullName)).toEqual(ada);
      expect(await users.findBy({ active: false, note: "" })).toEqual([ben]);
      expect(await users.inactive()).toEqual([ben]);
      expect(await users.count({ note: null })).toBe(1);
      expect(await users.count()).toBe(2);
      const page = await users.paginate(1, 1);
      expect(page.total).toBe(2);
      expect(page.data[0]).toBeInstanceOf(User);
      expect(page.data[0]?.id).toBe(Math.min(ada.id, ben.id));
      expect(
        (await users.findAll()).every((user) => user instanceof User),
      ).toBe(true);
      expect(
        (await users.update(ben.id, { fullName: ben.fullName }))?.display(),
      ).toBe("BEN");
      expect(await users.delete(ben.id)).toBe(1);
      expect(await users.delete(ben.id)).toBe(0);
      expect(await users.findById(ben.id)).toBeUndefined();
      expect(await users.update(ben.id, { active: true })).toBeUndefined();
    });

    it("inserts new entities and only saves changed fields on tracked instances", async (context) => {
      const { User, users } = await setup(context);
      const draft = new User();
      draft.fullName = "Lin";
      const stored = await users.save(draft);
      expect(stored.id).toBeGreaterThan(0);
      expect(draft.id).toBeUndefined();
      expect(stored).not.toBe(draft);
      await users.update(stored.id, { note: "updated elsewhere" });
      stored.fullName = "Lin Chen";
      const saved = await users.save(stored);
      expect(saved).toMatchObject({
        fullName: "Lin Chen",
        note: "updated elsewhere",
        id: stored.id,
      });
      expect(await users.save(saved)).toEqual(saved);
      saved.createdAt.setUTCFullYear(2001);
      expect((await users.save(saved)).createdAt.getUTCFullYear()).toBe(2001);
      saved.id++;
      await expect(users.save(saved)).rejects.toThrow("primary key");
      await users.delete(stored.id);
      await expect(users.save(stored)).rejects.toThrow("deleted");
      expect(await users.count()).toBe(0);
    });

    it("keeps manual keys distinct from generated keys and validates writes", async (context) => {
      const { Team, teams, users } = await setup(context);
      const design = new Team();
      design.code = "D'1";
      design.label = "Design";
      const result = await teams.save(design);
      expect(result).toBeInstanceOf(Team);
      await expect(teams.create(design)).rejects.toThrow();
      expect(await teams.findById(design.code)).toEqual(design);
      result.label = "Research";
      expect((await teams.save(result)).label).toBe("Research");
      await expect(teams.create({ label: "Missing code" })).rejects.toThrow(
        "required field",
      );
      await expect(
        // @ts-expect-error The primary key is immutable even under a column alias.
        teams.update(design.code, { code: "other" }),
      ).rejects.toThrow("primary key");
      await expect(teams.findBy({})).rejects.toThrow("Empty filter");
      await expect(
        users.create({ id: 42, fullName: "Invalid" }),
      ).rejects.toThrow("auto-increment");
      expect(await teams.delete(design.code)).toBe(1);
    });

    it("rolls back a write if its returned row cannot be hydrated", async (context) => {
      const { db, User, users } = await setup(context);
      class LegacyUser extends Entity {
        static readonly table = User.table;
        static readonly columns = {
          ...User.columns,
          // A legacy schema unexpectedly returns NULL for a required column.
          note: Column.text().default("unknown"),
        };
        declare id: number;
        declare fullName: string;
        declare active: boolean;
        declare note: string;
        declare createdAt: Date;
      }
      class LegacyUsers extends EntityRepository<LegacyUser> {
        readonly entity = LegacyUser;
      }
      await expect(
        new LegacyUsers(db).create({ fullName: "Ada" }),
      ).rejects.toThrow("Invalid text value reading");
      expect(await users.count()).toBe(0);
    });

    it("joins the ambient transaction, including explicit sessions, without nested commits", async (context) => {
      const { db, users, teams, Users } = await setup(context);
      await expect(
        db.transaction(async (tx) => {
          const created = await users.create({ fullName: "A" });
          const scoped = new Users(tx);
          const updated = await scoped.update(created.id, { active: false });
          expect(updated?.active).toBe(false);
          expect(await users.findById(created.id)).toEqual(updated);
          await teams.create({ code: "a", label: "Team" });
          throw new Error("cancel");
        }),
      ).rejects.toThrow("cancel");
      expect(await users.count()).toBe(0);
      expect(await teams.count()).toBe(0);
    });
  });
}
