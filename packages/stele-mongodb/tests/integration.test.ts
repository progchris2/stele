import { randomUUID } from "node:crypto";
import { Application, ConfigService, Service } from "stele-core";
import { DatabaseProbe, DatabaseService } from "stele-database";
import { describe, expect, it } from "vitest";
import {
  MongoAdapter,
  MongoProbe,
  MongoRepository,
  MongoService,
  ObjectId,
  type MongoSession,
} from "../src";

const url = process.env.STELE_TEST_MONGODB_URL;

describe.skipIf(!url)("MongoDB replica set", () => {
  async function run(
    test: (mongo: MongoService, name: string) => Promise<void>,
  ) {
    const name = "stele_" + randomUUID();
    const mongo = new MongoService(new ConfigService({ MONGODB_URL: url! }));
    await mongo.start();
    try {
      expect(await new MongoProbe(mongo).check()).toBe(true);
      await test(mongo, name);
    } finally {
      await mongo.stop();
      const cleanup = MongoAdapter.connect(url!);
      try {
        await cleanup.db().collection(name).drop();
      } finally {
        await cleanup.close();
      }
    }
  }

  it("isolates concurrent requests using a shared injected repository alongside SQLite", async () => {
    const name = "stele_" + randomUUID();
    class Notes extends MongoRepository<{ _id: string; text: string }> {
      readonly collection = name;
    }
    class Writer extends Service {
      static readonly inject = [MongoService, Notes, DatabaseService] as const;
      constructor(
        private mongo: MongoService,
        private notes: Notes,
        private sql: DatabaseService,
      ) {
        super();
      }
      override async start() {
        await this.notes.create({ _id: "base", text: "shared" });
        const inserted = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const write = this.mongo.transaction(async () => {
          await this.notes.create({ _id: "tx", text: "private" });
          inserted.resolve();
          await resume.promise;
          expect(await this.notes.count()).toBe(2);
        });
        try {
          await Promise.race([inserted.promise, write]);
          expect(await this.notes.count()).toBe(1);
          expect((await this.sql.query("SELECT 1 AS n")).rows).toEqual([
            { n: 1 },
          ]);
        } finally {
          resume.resolve();
          await write;
        }
        expect(await this.notes.count()).toBe(2);
      }
    }
    class App extends Application {
      override readonly services = [Writer];
      override readonly probes = [DatabaseProbe, MongoProbe];
    }
    const app = new App({
      config: new ConfigService({
        MONGODB_URL: url!,
        DATABASE_URL: "sqlite://:memory:",
      }),
    });
    try {
      await app.start();
      expect(await app.ready()).toBe(true);
    } finally {
      await app.stop();
      const cleanup = MongoAdapter.connect(url!);
      try {
        await cleanup.db().collection(name).drop();
      } finally {
        await cleanup.close();
      }
    }
  });

  it("supports generated ObjectIds, typed filters, sort and acknowledged CRUD counts", () =>
    run(async (mongo, name) => {
      class Notes extends MongoRepository<{ text: string; rank: number }> {
        readonly collection = name;
      }
      const repo = new Notes(mongo);
      const note = { text: "one", rank: 1 };
      const id = await repo.create(note);
      expect(id).toBeInstanceOf(ObjectId);
      expect(note).not.toHaveProperty("_id");
      expect(await repo.findById(id)).toEqual({ ...note, _id: id });
      expect(await repo.update(id, { text: "first" })).toBe(1);
      expect(await repo.update(id, { text: "first" })).toBe(0);
      await repo.create({ text: "two", rank: 2 });
      expect(await repo.count({ rank: { $gte: 1 } })).toBe(2);
      expect((await repo.findOneBy({ rank: 1 }))?.text).toBe("first");
      expect(
        (await repo.findAll({ sort: { rank: -1 }, limit: 1 }))[0]?.text,
      ).toBe("two");
      const options = {
        sort: { rank: 1 as const },
        skip: 1,
        limit: 1,
        projection: { text: 0 },
      };
      expect((await repo.findAll(options))[0]?.text).toBe("two");
      expect(await repo.findBy({ rank: 1 })).toHaveLength(1);
      expect(await repo.delete(id)).toBe(1);
      expect(await repo.delete(id)).toBe(0);
      expect(await repo.findById(id)).toBeUndefined();
    }));

  it("commits and rolls back operations through the repository, cached collection and explicit session", () =>
    run(async (mongo, name) => {
      type Note = { _id: string; score: number };
      class Notes extends MongoRepository<Note> {
        readonly collection = name;
      }
      const repo = new Notes(mongo);
      const cached = mongo.collection<Note>(name);
      await repo.create({ _id: "one", score: 1 });
      let expired!: MongoSession;
      await expect(
        mongo.transaction(async (tx) => {
          expired = tx;
          await repo.update("one", { score: 2 });
          await cached.insertOne({ _id: "two", score: 3 });
          expect(await new Notes(tx).count()).toBe(2);
          expect((await repo.findById("one"))?.score).toBe(2);
          throw new Error("cancel");
        }),
      ).rejects.toThrow("cancel");
      await expect(new Notes(expired).count()).rejects.toThrow("closed");
      expect(await repo.findAll()).toEqual([{ _id: "one", score: 1 }]);
      const id = await mongo.transaction(async (tx) => {
        await tx
          .collection<Note>(name)
          .updateOne({ _id: "one" }, { $inc: { score: 1 } });
        return repo.create({ _id: "two", score: 3 });
      });
      expect(id).toBe("two");
      expect((await repo.findById("one"))?.score).toBe(2);
      expect(await cached.countDocuments()).toBe(2);
    }));
});
