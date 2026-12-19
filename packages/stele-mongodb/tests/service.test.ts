import type { MongoClient } from "mongodb";
import { Application, ConfigService, ServiceOverride } from "stele-core";
import { DatabaseProbe, DatabaseService } from "stele-database";
import { describe, expect, it, vi } from "vitest";
import {
  MongoAdapter,
  MongoService,
  MongoProbe,
  MongoRepository,
  ObjectId,
  type MongoSession,
} from "../src";

const config = new ConfigService({
  MONGODB_URL: "mongodb://localhost/stele",
  DATABASE_URL: "sqlite://:memory:",
});
class Notes extends MongoRepository<{ text: string }> {
  readonly collection = "notes";
}

function fixture() {
  const command = vi.fn(async (_query: object) => ({ ok: 1 }));
  const close = vi.fn(async () => {});
  const countDocuments = vi.fn(async (_filter: object, _options: object) => 1);
  const updateOne = vi.fn(
    async (_filter: object, _update: object, _options: object) => ({
      acknowledged: true,
      modifiedCount: 1,
    }),
  );
  const findOne = vi.fn(async (_filter: object, _options: object) => null);
  const deleteOne = vi.fn(async (_filter: object, _options: object) => ({
    acknowledged: true,
    deletedCount: 1,
  }));
  const insertOne = vi.fn(async (doc: { _id?: ObjectId }, _options: object) => {
    doc._id ??= new ObjectId();
    return { acknowledged: true, insertedId: doc._id };
  });
  const session = {
    withTransaction: vi.fn((work: () => Promise<unknown>) => work()),
  };
  const client = {
    db: () => ({
      command,
      collection: () => ({
        countDocuments,
        updateOne,
        findOne,
        deleteOne,
        insertOne,
      }),
    }),
    close,
    withSession: (work: (s: typeof session) => Promise<unknown>) =>
      work(session),
  };
  const connect = vi.fn(() => client as unknown as MongoClient);
  class TestMongo extends MongoService {
    static override readonly adapter = { connect };
  }
  const mongo = new TestMongo(config);
  return {
    mongo,
    TestMongo,
    connect,
    command,
    close,
    countDocuments,
    session,
    updateOne,
    findOne,
    deleteOne,
    insertOne,
  };
}

describe("MongoService", () => {
  it("injects alongside SQL and reports readiness without revealing driver errors", async () => {
    const { TestMongo, connect, command, close } = fixture();
    class App extends Application {
      override readonly services = [Notes, TestMongo, DatabaseService];
      override readonly probes = [MongoProbe, DatabaseProbe];
    }
    const app = new App({
      config,
      overrides: [new ServiceOverride(MongoService, TestMongo)],
      probeCacheMs: 0,
    });
    await app.inspect();
    expect(connect).not.toHaveBeenCalled();
    await app.start();
    try {
      expect(connect).toHaveBeenCalledExactlyOnceWith(
        "mongodb://localhost/stele",
      );
      expect(await app.ready()).toBe(true);
      command.mockRejectedValueOnce(new Error("private diagnostic"));
      const response = await app.fetch(new Request("http://test/health/ready"));
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("private diagnostic");
    } finally {
      await app.stop();
    }
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("rejects missing configuration, other schemes and implicit databases", async () => {
    await expect(
      new MongoService(new ConfigService({})).start(),
    ).rejects.toThrow("MONGODB_URL");
    for (const url of [
      "https://user:secret@host/app",
      "mongodb://user:secret@host/?x=/db",
      "mongodb://host",
      "mongodb://user:secret@host:invalid/db",
    ]) {
      expect(() => MongoAdapter.connect(url)).toThrow(
        /^.*MONGODB_URL( with a database name)?$/,
      );
    }
    for (const url of [
      "mongodb://host1,host2/app",
      "mongodb+srv://cluster.example.org/app",
    ]) {
      const client = MongoAdapter.connect(url);
      expect(client.db().databaseName).toBe("app");
      await client.close();
    }
  });

  it("pings at startup, cleans up failed clients and coalesces lifecycle calls", async () => {
    const { mongo, command, close, connect } = fixture();
    command.mockRejectedValueOnce(new Error("offline"));
    await expect(mongo.start()).rejects.toThrow("offline");
    expect(close).toHaveBeenCalledOnce();
    expect(await new MongoProbe(mongo).check()).toBe(false);
    await Promise.all([mongo.start(), mongo.start()]);
    expect(command).toHaveBeenCalledWith({ ping: 1 });
    await Promise.all([mongo.stop(), mongo.stop()]);
    expect(close).toHaveBeenCalledTimes(2);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("waits for admitted work while denying new work during stop", async () => {
    const { mongo, close, countDocuments } = fixture();
    const gate = Promise.withResolvers<number>();
    countDocuments.mockReturnValueOnce(gate.promise);
    const docs = mongo.collection("notes");
    await mongo.start();
    const result = docs.countDocuments();
    const stopping = mongo.stop();
    await expect(docs.countDocuments()).rejects.toThrow("not running");
    expect(close).not.toHaveBeenCalled();
    gate.resolve(4);
    expect(await result).toBe(4);
    await stopping;
    expect(close).toHaveBeenCalledOnce();
  });

  it("scopes cached collections and injected repositories to each transaction attempt", async () => {
    const { mongo, countDocuments, session } = fixture();
    const notes = new Notes(mongo);
    const cached = mongo.collection("notes");
    await mongo.start();
    let expired!: MongoSession;
    const retained = await mongo.transaction(async (tx) => {
      expired = tx;
      await notes.count();
      await cached.countDocuments();
      await expect(mongo.transaction(async () => {})).rejects.toThrow("Nested");
      return mongo.collection("notes");
    });
    await notes.count();
    expect(countDocuments.mock.calls.map(([, options]) => options)).toEqual([
      { session },
      { session },
      {},
    ]);
    await expect(new Notes(expired).count()).rejects.toThrow("closed");
    await expect(retained.countDocuments()).rejects.toThrow("closed");
    await mongo.stop();
  });

  it("expires the previous attempt when the driver retries a callback", async () => {
    const { mongo, session } = fixture();
    session.withTransaction.mockImplementationOnce(async (work) => {
      await work();
      return work();
    });
    await mongo.start();
    let previous: Notes | undefined;
    const count = await mongo.transaction(async (tx) => {
      if (previous) await expect(previous.count()).rejects.toThrow("closed");
      previous = new Notes(tx);
      return previous.count();
    });
    expect(count).toBe(1);
    await mongo.stop();
  });

  it("prevents a transaction from committing with a pending write", async () => {
    const { mongo, deleteOne } = fixture();
    const gate = Promise.withResolvers<{
      acknowledged: boolean;
      deletedCount: number;
    }>();
    deleteOne.mockReturnValueOnce(gate.promise);
    await mongo.start();
    let pending!: Promise<number>;
    const tx = mongo.transaction(async () => {
      pending = new Notes(mongo).delete(new ObjectId());
    });
    await Promise.resolve();
    gate.resolve({ acknowledged: true, deletedCount: 1 });
    expect(await pending).toBe(1);
    await expect(tx).rejects.toThrow("Await all operations");
    await mongo.stop();
  });

  it("drains the whole transaction on shutdown and rejects parallel session operations", async () => {
    const { mongo, close, countDocuments } = fixture();
    const gate = Promise.withResolvers<number>();
    countDocuments.mockReturnValueOnce(gate.promise);
    await mongo.start();
    const tx = mongo.transaction(async () => {
      const notes = new Notes(mongo);
      const first = notes.count();
      await expect(notes.count()).rejects.toThrow("sequentially");
      await first;
      return notes.count();
    });
    const stopping = mongo.stop();
    expect(close).not.toHaveBeenCalled();
    gate.resolve(1);
    expect(await tx).toBe(1);
    await stopping;
    expect(close).toHaveBeenCalledOnce();
  });

  it("uses explicit equality for ids, protects immutable fields and does not mutate input", async () => {
    const { mongo, updateOne, findOne, deleteOne } = fixture();
    const repo = new Notes(mongo);
    await mongo.start();
    const doc = { text: "before" };
    const id = await repo.create(doc);
    expect(doc).not.toHaveProperty("_id");
    expect(await repo.findById(id)).toBeUndefined();
    expect(findOne).toHaveBeenCalledWith({ _id: { $eq: id } }, {});
    await expect(repo.delete(null!)).rejects.toThrow("identifier");
    expect(deleteOne).not.toHaveBeenCalled();
    for (const patch of [
      {},
      { _id: id },
      { "a.b": 1 },
      { $set: {} },
      { text: undefined },
    ])
      await expect(repo.update(id, patch as never)).rejects.toThrow("fields");
    expect(updateOne).not.toHaveBeenCalled();
    expect(await repo.update(id, { text: "after" })).toBe(1);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: { $eq: id } },
      { $set: { text: "after" } },
      {},
    );
    expect(await repo.delete(id)).toBe(1);
    await mongo.stop();
  });
});
