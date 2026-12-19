import {
  Application,
  ConfigService,
  Service,
  ServiceOverride,
} from "stele-core";
import { describe, expect, it, vi } from "vitest";
import {
  BunSqlAdapter,
  type DatabaseAdapter,
  type DatabaseExecutor,
  DatabaseProbe,
  DatabaseService,
} from "../src";

const config = new ConfigService({ DATABASE_URL: "sqlite://:memory:" });

describe("DatabaseService", () => {
  it("uses one configured connection per application run and joins readiness", async () => {
    let healthy = true;
    const connects = vi.fn((url: string) => {
      const connection = BunSqlAdapter.connect(url);
      const query = connection.query.bind(connection);
      connection.query = (...args) => {
        if (!healthy) throw new Error("offline");
        return query(...args);
      };
      return connection;
    });
    class CustomDatabase extends DatabaseService {
      static override readonly adapter = { connect: connects };
    }
    class Users extends Service {
      static readonly inject = [DatabaseService] as const;
      constructor(private readonly db: DatabaseService) {
        super();
      }
      override async start() {
        await this.db.query("CREATE TABLE users (id INTEGER)");
      }
      override async stop() {
        await this.db.query("DROP TABLE users");
      }
    }
    class App extends Application {
      override readonly services = [Users, CustomDatabase];
      override readonly probes = [DatabaseProbe];
    }

    const app = new App({
      config,
      overrides: [new ServiceOverride(DatabaseService, CustomDatabase)],
      probeCacheMs: 0,
    });
    await app.inspect();
    expect(connects).not.toHaveBeenCalled();
    await app.start();
    try {
      expect(connects).toHaveBeenCalledExactlyOnceWith("sqlite://:memory:");
      expect(await app.ready()).toBe(true);
      healthy = false;
      const response = await app.fetch(new Request("http://test/health/ready"));
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("offline");
    } finally {
      healthy = true;
      await app.stop();
    }
    await app.start();
    await app.stop();
    expect(connects).toHaveBeenCalledTimes(2);
  });

  it("requires explicit configuration at startup and rejects unsupported URLs", async () => {
    class App extends Application {
      override readonly probes = [DatabaseProbe];
    }
    const app = new App({ config: new ConfigService({}) });
    await app.inspect();
    await expect(app.start()).rejects.toThrow("DATABASE_URL");
    const db = new DatabaseService(
      new ConfigService({ DATABASE_URL: "redis://user:secret@host" }),
    );
    await expect(db.start()).rejects.toThrow(
      /^Expected a SQLite, PostgreSQL or MySQL DATABASE_URL$/,
    );
    expect(await new DatabaseProbe(db).check()).toBe(false);
  });

  it("closes a partially acquired connection exactly once and allows a retry", async () => {
    const connection = BunSqlAdapter.connect(":memory:");
    const close = vi.spyOn(connection, "close");
    const error = new Error("startup query failed");
    vi.spyOn(connection, "query").mockRejectedValueOnce(error);
    class RetryDatabase extends DatabaseService {
      static override readonly adapter: DatabaseAdapter = {
        connect: vi.fn(BunSqlAdapter.connect).mockReturnValueOnce(connection),
      };
    }
    const db = new RetryDatabase(config);
    await expect(db.start()).rejects.toBe(error);
    await db.stop();
    expect(close).toHaveBeenCalledTimes(1);
    await Promise.all([db.start(), db.start()]);
    expect(RetryDatabase.adapter.connect).toHaveBeenCalledTimes(2);
    await Promise.all([db.stop(), db.stop()]);
  });

  it("drains transactions before closing while rejecting new work", async () => {
    const db = new DatabaseService(config);
    await expect(db.query("SELECT 1")).rejects.toThrow("not running");
    await db.start();
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const work = db.transaction(async () => {
      entered.resolve();
      await finish.promise;
      return (await db.query("SELECT 1 AS id")).rows;
    });
    await entered.promise;
    const closing = db.stop();
    await expect(db.query("SELECT 2")).rejects.toThrow("not running");
    finish.resolve();
    expect(await work).toEqual([{ id: 1 }]);
    await closing;
    await expect(db.transaction(async () => 1)).rejects.toThrow("not running");
  });

  it("rejects nested transactions and expires retained executors and async contexts", async () => {
    const db = new DatabaseService(config);
    await db.start();
    try {
      const later = Promise.withResolvers<void>();
      let deferred: Promise<unknown> | undefined;
      const saved: DatabaseExecutor = await db.transaction(async (tx) => {
        await expect(db.transaction(async () => 1)).rejects.toThrow("Nested");
        deferred = later.promise.then(() => db.query("SELECT 1"));
        return tx;
      });
      later.resolve();
      await expect(deferred).rejects.toThrow("closed");
      await expect(saved.query("SELECT 1")).rejects.toThrow("closed");
      expect(await new DatabaseProbe(db).check()).toBe(true);
    } finally {
      await db.stop();
    }
  });
});
