import { Database, SQLiteError } from "bun:sqlite";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  ScheduleBusy,
  validate,
  type ScheduleCheckpoint,
  type ScheduleStore,
  type SchedulerProject,
} from "./backend";
export {
  ScheduleBusy,
  validate,
  type ScheduleCheckpoint,
  type ScheduleStore,
} from "./backend";

const file = ".stele/scheduler/cleanup.sqlite";
const applicationId = 0x53544c45;
const schema = `CREATE TABLE stele_cleanup (
  key TEXT PRIMARY KEY,
  scheduledAt INTEGER NOT NULL,
  completedAt INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'unchanged')),
  trash INTEGER NOT NULL,
  purge INTEGER NOT NULL
) WITHOUT ROWID`;

function ordinaryFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink > 1))
    throw new Error("Unsafe project path " + path);
  return !!stat;
}

function inspect(project: SchedulerProject) {
  const path = project.path(file);
  // SQLite opens its own sidecars. Keep the same link checks when a
  // standalone caller supplies a plain root-relative path resolver.
  for (const dir of [dirname(dirname(path)), dirname(path)]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory())
      throw new Error("Unsafe project path " + dir);
  }
  let hasSidecar = false;
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    if (ordinaryFile(project.path(file + suffix))) hasSidecar = true;
  }
  const exists = ordinaryFile(path);
  if (!exists && hasSidecar)
    throw new Error("Missing cleanup scheduler database for existing sidecar.");
  return { path, exists };
}

// Never expose a partially initialized database. Only one publisher can
// create the final name, even if several schedulers start at the same time.
function initialize(project: SchedulerProject, path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = project.path(file + "." + crypto.randomUUID() + ".tmp");
  const db = new Database(":memory:");
  try {
    db.run(`PRAGMA application_id=${applicationId}; ${schema}`);
    writeFileSync(temporary, db.serialize(), { flag: "wx", mode: 0o600 });
  } finally {
    db.close();
  }
  try {
    linkSync(temporary, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    unlinkSync(temporary);
  }
}

function readOnly() {
  throw new Error("The cleanup schedule is read-only.");
}

// A competing initializer briefly owns two names for the published inode
// between linkSync and unlinkSync. Recheck before opening, never accept a link.
async function inspectOnOpen(project: SchedulerProject) {
  for (const delay of [1, 4, 16]) {
    try {
      return inspect(project);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !error.message.startsWith("Unsafe project path ")
      )
        throw error;
      await Bun.sleep(delay);
    }
  }
  return inspect(project);
}

export async function withScheduleStore<T>(
  project: SchedulerProject,
  readonly: boolean,
  run: (store: ScheduleStore) => Promise<T>,
): Promise<T> {
  const { path, exists } = await inspectOnOpen(project);
  if (!exists && readonly)
    return run({ read: () => undefined, save: readOnly });
  if (!exists) {
    initialize(project, path);
    await inspectOnOpen(project);
  }
  const db = new Database(
    path,
    readonly ? { readonly: true } : { readwrite: true, create: false },
  );
  let admitted = false;
  try {
    db.run("PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF");
    if (!readonly) db.run("BEGIN IMMEDIATE");
    const owner = db
      .query<{ application_id: number }, []>("PRAGMA application_id")
      .get();
    const objects = db
      .query<{ sql: string }, []>("SELECT sql FROM sqlite_master LIMIT 2")
      .all();
    if (
      owner?.application_id !== applicationId ||
      objects.length !== 1 ||
      objects[0]?.sql !== schema
    ) {
      throw new Error("Not a Stele cleanup scheduler database.");
    }

    admitted = true;
    const result = await run({
      read(key) {
        const row = db
          .query<ScheduleCheckpoint, [string]>(
            "SELECT scheduledAt, completedAt, status, trash, purge FROM stele_cleanup WHERE key = ?",
          )
          .get(key);
        if (!row) return undefined;
        validate(row);
        return row;
      },
      save(key, value) {
        if (readonly) readOnly();
        validate(value);
        inspect(project);
        db.run(
          "INSERT OR REPLACE INTO stele_cleanup VALUES (?, ?, ?, ?, ?, ?)",
          [
            key,
            value.scheduledAt,
            value.completedAt,
            value.status,
            value.trash,
            value.purge,
          ],
        );
      },
    });
    // Admission must be immediate. At commit a short status query may
    // still hold a shared lock, so give that reader time to finish.
    if (!readonly) db.run("PRAGMA busy_timeout=1000; COMMIT");
    return result;
  } catch (error) {
    // Only a lock conflict before admission means that the job was skipped.
    // A later failure must be surfaced, since files may already have changed.
    if (
      !admitted &&
      error instanceof SQLiteError &&
      [5, 6].includes(error.errno & 255)
    )
      throw new ScheduleBusy();
    throw error;
  } finally {
    try {
      if (db.inTransaction) db.run("ROLLBACK");
    } finally {
      db.close();
    }
  }
}
