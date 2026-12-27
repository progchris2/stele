import { createRequire } from "node:module";
import {
  ScheduleBusy,
  validate,
  type ScheduleCheckpoint,
  type RemoteScheduleStore,
  type SchedulerProject,
} from "./backend";

type Document = Record<string, unknown>;
type Lease = {
  schema: string;
  expiresAt: Date;
  owner?: string;
  checkpoints: Record<string, ScheduleCheckpoint>;
};
type Mongo = {
  command(
    command: Document,
    options: Document,
  ): Promise<{
    localTime?: Date;
    value?: Lease | null;
    writeConcernError?: unknown;
  }>;
  collection(name: string): {
    findOne(filter: Document, options: Document): Promise<Lease | null>;
  };
};
const collection = "stele_cleanup_schedule";
const schema = "stele-cleanup-v1";
const leaseMs = 30_000;
const primary = { readPreference: "primary" };

// Keep the lease and checkpoints in one document. Saving a checkpoint is
// conditional on ownership in the very same write, including after failover.
export async function mongoScheduleSession<T>(
  db: Mongo,
  namespaceKey: string,
  readonly: boolean,
  run: (store: RemoteScheduleStore) => Promise<T>,
): Promise<T> {
  const identity = { _id: namespaceKey };
  const owner = crypto.randomUUID();
  const lost = new Error("Cannot verify MongoDB cleanup lease.");
  async function find() {
    const doc = await db.collection(collection).findOne(identity, {
      ...primary,
      readConcern: { level: "majority" },
    });
    if (
      doc &&
      (doc.schema !== schema ||
        !(doc.expiresAt instanceof Date) ||
        !Number.isSafeInteger(doc.expiresAt.getTime()) ||
        (doc.owner !== undefined && typeof doc.owner !== "string") ||
        (!doc.owner && doc.expiresAt.getTime() !== 0) ||
        !doc.checkpoints ||
        typeof doc.checkpoints !== "object" ||
        Array.isArray(doc.checkpoints))
    )
      throw lost;
    return doc;
  }
  async function modify(
    query: Document,
    update: Document | Document[],
    upsert = false,
  ) {
    const result = await db.command(
      {
        findAndModify: collection,
        query: { ...identity, ...query },
        update,
        upsert,
        new: true,
        fields: { _id: 1, owner: 1, schema: 1 },
        writeConcern: { w: "majority", wtimeout: 5000 },
        maxTimeMS: 5000,
      },
      primary,
    );
    if (result.writeConcernError || result.value === undefined) throw lost;
    return result.value;
  }
  async function now() {
    const { localTime } = await db.command({ hello: 1 }, primary);
    if (
      !(localTime instanceof Date) ||
      !Number.isSafeInteger(localTime.getTime())
    )
      throw lost;
    return localTime.getTime();
  }
  async function read(key: string) {
    const doc = await find();
    if (!readonly && doc?.owner !== owner) throw lost;
    if (!doc || !Object.hasOwn(doc.checkpoints, key)) return undefined;
    const value = doc.checkpoints[key]!;
    validate(value);
    return value;
  }
  if (readonly) {
    const denied = async () => {
      throw lost;
    };
    return run({ now, read, save: denied, assertHeld: denied });
  }

  // Initialize separately. An expiry predicate on an upsert would try to
  // insert a duplicate whenever a live lease already exists.
  if (!(await find())) {
    try {
      await modify(
        {},
        { $setOnInsert: { schema, expiresAt: new Date(0), checkpoints: {} } },
        true,
      );
    } catch (error) {
      if ((error as { code?: number }).code !== 11000 || !(await find()))
        throw error;
    }
  }
  const extension = { owner, expiresAt: { $add: ["$$NOW", leaseMs] } };
  const acquired = await modify(
    { schema, $expr: { $lte: ["$expiresAt", "$$NOW"] } },
    [{ $set: extension }],
  );
  if (!acquired) {
    const current = await find();
    if (current) throw new ScheduleBusy();
    throw lost;
  }

  let failed = false;
  let pending = Promise.resolve();
  let renewing = false;
  async function renew(changes: Document = {}) {
    if (failed) throw lost;
    const start = performance.now();
    const updated = await modify(
      { schema, owner, $expr: { $gt: ["$expiresAt", "$$NOW"] } },
      [{ $set: { ...extension, ...changes } }],
    );
    if (updated?.owner !== owner || performance.now() - start >= leaseMs)
      throw lost;
  }
  // Serialize the timer with explicit ownership checks and checkpoint writes.
  // A slow request must never be overtaken by a later heartbeat.
  function refresh(changes?: Document) {
    renewing = true;
    const operation = pending.then(() => renew(changes));
    const drained = operation
      .catch(() => {
        failed = true;
      })
      .finally(() => {
        if (pending === drained) renewing = false;
      });
    pending = drained;
    return operation;
  }
  const timer = setInterval(() => {
    if (!renewing && !failed) void refresh();
  }, leaseMs / 3);
  let result: T;
  try {
    result = await run({
      now,
      read,
      assertHeld: () => refresh(),
      async save(key, value) {
        validate(value);
        await refresh({ ["checkpoints." + key]: { $literal: value } });
      },
    });
  } finally {
    clearInterval(timer);
    await pending;
    // A previous owner must never release the successor's lease.
    const released = await modify(
      { schema, owner },
      {
        $unset: { owner: "" },
        $set: { expiresAt: new Date(0) },
      },
    );
    if (!released) failed = true;
  }
  if (failed) throw lost;
  return result;
}

export async function withMongoSchedule<T>(
  project: SchedulerProject,
  url: string,
  namespaceKey: string,
  readonly: boolean,
  run: (store: RemoteScheduleStore) => Promise<T>,
) {
  const { MongoAdapter } = createRequire(project.path("package.json"))(
    "stele-mongodb",
  );
  const client = await MongoAdapter.connect(url);
  try {
    return await mongoScheduleSession(client.db(), namespaceKey, readonly, run);
  } finally {
    await client.close();
  }
}
