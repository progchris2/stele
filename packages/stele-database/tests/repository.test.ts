import {
  Application,
  ConfigService,
  Service,
  ServiceOverride,
} from "stele-core";
import { describe, expect, it, type TestContext } from "vitest";
import { DatabaseService, Repository } from "../src";
import { engines } from "./engines";

interface User {
  id: number;
  name: string;
  team: string | null;
}

interface Team {
  code: string;
  title: string;
}

async function setup(url: string, { onTestFinished }: TestContext) {
  const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
  const suffix = crypto.randomUUID().replaceAll("-", "");
  class Users extends Repository<User> {
    readonly table = "users_" + suffix;

    findByName(name: string) {
      return this.findOneBy({ name });
    }

    namesInTeam(team: string) {
      return this.query()
        .where("team", team)
        .select("name")
        .orderBy("name")
        .get();
    }
  }
  class Teams extends Repository<Team, "code"> {
    readonly table = { name: "teams_" + suffix, primaryKey: "code" } as const;
  }
  const users = new Users(db);
  const teams = new Teams(db);
  await db.start();
  onTestFinished(async () => {
    try {
      await db.query(`DROP TABLE IF EXISTS ${users.table}`);
      await db.query(`DROP TABLE IF EXISTS ${teams.table.name}`);
    } finally {
      await db.stop();
    }
  });
  await db.query(
    `CREATE TABLE ${users.table} (id INTEGER PRIMARY KEY, name VARCHAR(100) NOT NULL, team VARCHAR(30))`,
  );
  await db.query(
    `CREATE TABLE ${teams.table.name} (code VARCHAR(30) PRIMARY KEY, title VARCHAR(100))`,
  );
  return { db, users, teams, Users };
}

for (const [dialect, url] of engines) {
  if (!url) continue;

  describe("Repository on " + dialect, () => {
    it("reuses CRUD, criteria, stable pagination and custom typed queries", async (context) => {
      const { users } = await setup(url, context);
      expect(await users.findAll()).toEqual([]);
      expect(await users.findById(0)).toBeUndefined();
      expect(await users.findByName("unknown")).toBeUndefined();
      expect(await users.create({ id: 2, name: "Ada", team: "A" })).toBe(1);
      const user = { id: 0, name: "O'Brien", team: null };
      await users.create(user);
      await users.create({ id: 1, name: "Ben", team: "A" });
      expect(await users.findById(0)).toEqual(user);
      expect(await users.findByName(user.name)).toEqual(user);
      expect(await users.findBy({ team: null, id: 0 })).toEqual([user]);
      expect(await users.count()).toBe(3);
      expect(await users.count({ team: "A" })).toBe(2);
      expect(await users.namesInTeam("A")).toEqual([
        { name: "Ada" },
        { name: "Ben" },
      ]);
      expect(await users.paginate(2, 2)).toEqual({
        data: [{ id: 2, name: "Ada", team: "A" }],
        page: 2,
        perPage: 2,
        lastPage: 2,
        total: 3,
      });
      expect(await users.update(0, { name: "Chris" })).toBe(1);
      expect(await users.findById(0)).toEqual({ ...user, name: "Chris" });
      expect(await users.delete(0)).toBe(1);
      expect(await users.delete(0)).toBe(0);
      expect(await users.update(0, { team: "B" })).toBe(0);
      expect(await users.findAll()).toHaveLength(2);
    });

    it("supports a named string key and protects identity during updates", async (context) => {
      const { teams } = await setup(url, context);
      const code = "A'B";
      await teams.create({ code, title: "Sales" });
      expect(await teams.update(code, { title: "Planning" })).toBe(1);
      const changes = { code: "B", title: "Moved" };
      // @ts-expect-error Also protect JavaScript callers at runtime.
      await expect(teams.update(code, changes)).rejects.toThrow("primary key");
      await expect(teams.update(code, {})).rejects.toThrow("values");
      await expect(teams.findBy({})).rejects.toThrow("Empty filter");
      // @ts-expect-error Missing keys must not become null filters.
      await expect(teams.delete(null)).rejects.toThrow("primary key");
      expect(await teams.findById(code)).toEqual({ code, title: "Planning" });
      expect(await teams.delete(code)).toBe(1);
      expect(await teams.count()).toBe(0);
    });

    it("commits or rolls back across repositories and expires explicit sessions", async (context) => {
      const { db, users, teams, Users } = await setup(url, context);
      const user = { id: 1, name: "Ada", team: "A" };
      const expired = await db.transaction(async (tx) => {
        await teams.create({ code: "A", title: "Design" });
        const scoped = new Users(tx);
        await scoped.create(user);
        expect(await users.findById(1)).toEqual(user);
        return scoped;
      });
      await expect(expired.findAll()).rejects.toThrow("closed");
      await expect(
        db.transaction(async () => {
          await users.update(1, { team: null });
          await teams.delete("A");
          throw new Error("cancel changes");
        }),
      ).rejects.toThrow("cancel changes");
      expect(await users.findById(1)).toEqual(user);
      expect(await teams.count()).toBe(1);
    });
  });
}

it("resolves inherited injection and a repository override without opening during inspection", async () => {
  class Users extends Repository<User> {
    readonly table = "users";
  }
  class StubUsers extends Users {
    override async findById(id: number) {
      return { id, name: "Test", team: null };
    }
  }
  let resolved: User | undefined;
  class Consumer extends Service {
    static readonly inject = [Users] as const;
    constructor(private readonly users: Users) {
      super();
    }
    override async start() {
      resolved = await this.users.findById(1);
    }
  }
  class App extends Application {
    override readonly services = [Consumer];
  }
  const app = new App({
    config: new ConfigService({ DATABASE_URL: "sqlite://:memory:" }),
    overrides: [new ServiceOverride(Users, StubUsers)],
  });
  await app.inspect();
  expect(resolved).toBeUndefined();
  await app.start();
  try {
    expect(resolved).toEqual({ id: 1, name: "Test", team: null });
  } finally {
    await app.stop();
  }
});
