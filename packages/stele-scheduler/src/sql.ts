import { SQL } from "bun";
import {
  ScheduleBusy,
  validate,
  type ScheduleCheckpoint,
  type RemoteScheduleStore,
} from "./backend";

type Backend = "postgres" | "mysql";
const marker = "stele:cleanup-schedule:v1";

async function exists(db: SQL, backend: Backend) {
  const [table] =
    backend === "postgres"
      ? await db`SELECT CASE WHEN relkind = 'r' THEN obj_description(oid, 'pg_class') END AS marker
        FROM pg_class WHERE relnamespace = current_schema()::regnamespace
        AND relname = 'stele_cleanup_schedule'`
      : await db`SELECT CASE WHEN ENGINE = 'InnoDB' THEN TABLE_COMMENT END AS marker
        FROM information_schema.tables WHERE table_schema = DATABASE()
        AND table_name = 'stele_cleanup_schedule'`;
  if (!table) return false;
  if (table.marker !== marker)
    throw new Error("Not a Stele cleanup schedule table.");
  return true;
}

async function initialize(db: SQL, backend: Backend) {
  if (await exists(db, backend)) return;
  if (backend === "postgres") {
    // Different namespaces can race to create the very first table. Use a
    // distinct two-integer lock space and never mark a pre-existing table.
    const [lock] =
      await db`SELECT pg_try_advisory_xact_lock(1398033477, 1) AS acquired`;
    if (lock?.acquired === false) throw new ScheduleBusy();
    if (lock?.acquired !== true)
      throw new Error("Cannot initialize cleanup schedule.");
    if (await exists(db, backend)) return;
    await db`CREATE TABLE stele_cleanup_schedule (
      namespace_key CHAR(64) NOT NULL, scope_key CHAR(64) NOT NULL,
      checkpoint TEXT NOT NULL, PRIMARY KEY (namespace_key, scope_key))`;
    await db`COMMENT ON TABLE stele_cleanup_schedule IS 'stele:cleanup-schedule:v1'`;
  } else {
    // DDL implicitly commits on MySQL. Keep it outside the checkpoint
    // transaction and recheck the owner even if another creator won.
    await db`CREATE TABLE IF NOT EXISTS stele_cleanup_schedule (
      namespace_key CHAR(64) NOT NULL, scope_key CHAR(64) NOT NULL,
      checkpoint TEXT NOT NULL, PRIMARY KEY (namespace_key, scope_key))
      ENGINE=InnoDB COMMENT='stele:cleanup-schedule:v1'`;
  }
  if (!(await exists(db, backend)))
    throw new Error("Missing cleanup schedule table.");
}

function store(
  db: SQL,
  backend: Backend,
  namespace: string,
  available: boolean,
  guard?: () => Promise<void>,
): RemoteScheduleStore {
  const assertHeld =
    guard ??
    (async () => {
      throw new Error("The cleanup schedule is read-only.");
    });
  async function read(key: string) {
    if (!available) return undefined;
    const rows = await db`SELECT checkpoint FROM stele_cleanup_schedule
      WHERE namespace_key = ${namespace} AND scope_key = ${key}`;
    if (!rows.length) return undefined;
    if (rows.length !== 1 || typeof rows[0].checkpoint !== "string")
      throw new Error("Invalid cleanup schedule row.");
    const value: ScheduleCheckpoint = JSON.parse(rows[0].checkpoint);
    validate(value);
    return value;
  }
  return {
    read,
    assertHeld,
    async now() {
      const [row] =
        backend === "postgres"
          ? await db`SELECT FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint AS ms`
          : await db`SELECT TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', UTC_TIMESTAMP(3)) DIV 1000 AS ms`;
      const ms = Number(row?.ms);
      if (!Number.isSafeInteger(ms) || ms <= 0)
        throw new Error("Invalid cleanup server clock.");
      return ms;
    },
    async save(key, checkpoint) {
      await assertHeld();
      validate(checkpoint);
      const json = JSON.stringify(checkpoint);
      // An unexpected unique constraint must never redirect an upsert to
      // another namespace. Check the existing row before changing it.
      if (await read(key))
        await db`UPDATE stele_cleanup_schedule SET checkpoint = ${json}
          WHERE namespace_key = ${namespace} AND scope_key = ${key}`;
      else
        await db`INSERT INTO stele_cleanup_schedule (namespace_key, scope_key, checkpoint)
          VALUES (${namespace}, ${key}, ${json})`;
    },
  };
}

export async function withSqlSchedule<T>(
  backend: Backend,
  url: string,
  namespaceKey: string,
  readonly: boolean,
  run: (store: RemoteScheduleStore) => Promise<T>,
): Promise<T> {
  // Bun also reads PGDATABASE, MYSQL_DATABASE and driver-specific ports.
  // All hosts must use the exact same database and default port for this URL.
  const parsed = new URL(url);
  const db = new SQL(url, {
    database: decodeURIComponent(parsed.pathname.slice(1)),
    port: Number(parsed.port || (backend === "postgres" ? 5432 : 3306)),
  });
  try {
    if (readonly)
      return await run(
        store(db, backend, namespaceKey, await exists(db, backend)),
      );
    if (backend === "postgres") {
      const id = BigInt.asIntN(
        64,
        BigInt("0x" + namespaceKey.slice(0, 16)),
      ).toString();
      const result = await db.begin(async (tx) => {
        const [lock] =
          await tx`SELECT pg_try_advisory_xact_lock(${id}::bigint) AS acquired,
          pg_current_xact_id()::text AS owner`;
        if (lock?.acquired === false) throw new ScheduleBusy();
        if (lock?.acquired !== true || !lock.owner)
          throw new Error("Cannot acquire cleanup schedule lock.");
        const assertHeld = async () => {
          // A transaction lock cannot outlive this transaction or be
          // released by the session. Never re-acquire after a disconnect.
          const [current] =
            await tx`SELECT pg_current_xact_id()::text AS owner`;
          if (current?.owner !== lock.owner)
            throw new Error("Lost cleanup schedule lock.");
        };
        await initialize(tx, backend);
        const value = await run(
          store(tx, backend, namespaceKey, true, assertHeld),
        );
        await assertHeld();
        return { value };
      });
      return result.value;
    }

    const connection = await db.reserve();
    try {
      const [lock] =
        await connection`SELECT GET_LOCK(${namespaceKey}, 0) AS acquired`;
      if (lock?.acquired != null && Number(lock.acquired) === 0)
        throw new ScheduleBusy();
      if (Number(lock?.acquired) !== 1)
        throw new Error("Cannot acquire cleanup schedule lock.");
      try {
        await initialize(connection, backend);
        const result = await connection.begin(async (tx) => {
          const assertHeld = async () => {
            const [current] =
              await tx`SELECT IS_USED_LOCK(${namespaceKey}) = CONNECTION_ID() AS held`;
            if (Number(current?.held) !== 1)
              throw new Error("Lost cleanup schedule lock.");
          };
          await assertHeld();
          const value = await run(
            store(tx, backend, namespaceKey, true, assertHeld),
          );
          await assertHeld();
          return { value };
        });
        return result.value;
      } finally {
        await connection`SELECT RELEASE_LOCK(${namespaceKey})`;
      }
    } finally {
      await connection.release();
    }
  } finally {
    await db.close();
  }
}
