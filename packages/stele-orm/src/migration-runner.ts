import { SQL } from "bun";
import { Database } from "bun:sqlite";
import { stat } from "node:fs/promises";
import type { OrmConfig } from "./migration-files";
import {
  readScripts,
  checkHistory,
  type Script,
  type RecordRow,
} from "./migration-history";
import type { MigrationDialect } from "./migration-schema";

type Command = "status" | "up" | "down";
type Session = SQL | Database;

async function select<Row extends object>(
  db: Session,
  sql: string,
): Promise<Row[]> {
  return db instanceof Database
    ? db.query<Row, []>(sql).all()
    : await db.unsafe<Row[]>(sql);
}

async function scriptSQL(db: Session, sql: string) {
  // Bun SQL 1.4.2 may run only the first SQLite statement when a later
  // statement contains SELECT. Let SQLite parse the entire reviewed script.
  if (db instanceof Database) db.run(sql);
  else await db.unsafe(sql).simple();
}

const exists = {
  sqlite:
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='stele_migrations'",
  postgres: "SELECT 1 WHERE to_regclass('stele_migrations') IS NOT NULL",
  mysql:
    "SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='stele_migrations'",
};

async function history(
  db: Session,
  dialect: MigrationDialect,
): Promise<RecordRow[]> {
  if (!(await select(db, exists[dialect])).length) return [];
  return select<RecordRow>(
    db,
    "SELECT version, name, checksum, state, applied_at FROM stele_migrations ORDER BY version",
  );
}

async function apply(db: Session, script: Script, direction: "up" | "down") {
  const { version, name, checksum } = script;
  const write =
    db instanceof Database
      ? (parts: TemplateStringsArray, ...values: (string | number)[]) =>
          db.run(parts.join("?"), values)
      : db;
  // MySQL DDL may commit independently. A durable intermediate state prevents
  // a partial migration from being treated as applied, or retried blindly.
  if (direction === "up") {
    await write`INSERT INTO stele_migrations (version,name,checksum,state,applied_at)
             VALUES (${version},${name},${checksum},'applying',NULL)`;
  } else {
    await write`UPDATE stele_migrations SET state='reverting' WHERE version=${version}`;
  }
  await scriptSQL(db, script[direction]);
  if (direction === "up") {
    await write`UPDATE stele_migrations SET state='applied', applied_at=${new Date().toISOString()} WHERE version=${version}`;
  } else {
    await write`DELETE FROM stele_migrations WHERE version=${version}`;
  }
}

function status(scripts: Script[], rows: RecordRow[]) {
  if (!scripts.length) return ["No migrations."];
  return scripts.map(({ label, review }, i) => {
    const row = rows[i];
    if (row) return `applied  ${label}  ${row.applied_at}`;
    return `${review ? "review" : "pending"}  ${label}`;
  });
}

async function execute(
  db: Session,
  dialect: MigrationDialect,
  scripts: Script[],
  command: Command,
  steps?: number,
) {
  const rows = await history(db, dialect);
  checkHistory(scripts, rows);
  if (command === "status") {
    const lines = status(scripts, rows);
    // Keep historical integrity scans out of the application's startup path.
    if (db instanceof Database) {
      const check = db
        .query<{ violations: number }, []>(
          "SELECT COUNT(*) AS violations FROM pragma_foreign_key_check",
        )
        .get();
      if (check && check.violations > 0)
        lines.push(
          `WARNING: ${check.violations} SQLite foreign key violation(s). Inspect PRAGMA foreign_key_check before migrating.`,
        );
    }
    return lines;
  }
  const selected =
    command === "up"
      ? scripts.slice(rows.length).slice(0, steps)
      : scripts
          .slice(0, rows.length)
          .reverse()
          .slice(0, steps ?? 1);
  if (!selected.length)
    return [
      command === "up" ? "Already up to date." : "No applied migrations.",
    ];
  for (const script of selected) {
    if (script.review)
      throw new Error(
        "Complete the manual review for " +
          script.label +
          " before applying it.",
      );
  }
  if (command === "up" && !rows.length) {
    await scriptSQL(
      db,
      `CREATE TABLE IF NOT EXISTS stele_migrations (
      version INTEGER PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      checksum CHAR(64) NOT NULL,
      state VARCHAR(12) NOT NULL,
      applied_at VARCHAR(24)
    )`,
    );
  }
  for (const script of selected) {
    try {
      await apply(db, script, command);
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : "SQL execution failed";
      const note =
        dialect === "mysql"
          ? " Check migration:status for partial changes."
          : "";
      throw new Error(
        `Failed ${command} for ${script.label}. ${detail}${note}`,
        { cause: error },
      );
    }
  }
  return selected.map(
    (script) => (command === "up" ? "Applied " : "Reverted ") + script.label,
  );
}

// Pin the session for locks and complete SQL scripts, including quoted semicolons.
async function withWriter(
  db: Session,
  dialect: MigrationDialect,
  work: (session: Session) => Promise<string[]>,
) {
  const busy = new Error("Another migration is running.");
  if (db instanceof Database) {
    db.run("PRAGMA foreign_keys = ON");
    const setting = db
      .query<{ foreign_keys: number }, []>("PRAGMA foreign_keys")
      .get();
    if (setting?.foreign_keys !== 1)
      throw new Error("Could not enable SQLite foreign keys");
    db.run("BEGIN IMMEDIATE");
    try {
      const result = await work(db);
      db.run("COMMIT");
      return result;
    } finally {
      if (db.inTransaction) db.run("ROLLBACK");
    }
  }
  if (dialect === "postgres") {
    return db.begin(async (tx) => {
      const [lock] =
        await tx`SELECT pg_try_advisory_xact_lock(hashtext('stele_migrations')) AS acquired`;
      if (!lock?.acquired) throw busy;
      return work(tx);
    });
  }
  const session = await db.reserve();
  try {
    const [lock] =
      await session`SELECT GET_LOCK(LEFT(CONCAT('stele:',DATABASE()),64),0) AS acquired`;
    if (Number(lock?.acquired) !== 1) throw busy;
    try {
      return await work(session);
    } finally {
      await session`SELECT RELEASE_LOCK(LEFT(CONCAT('stele:',DATABASE()),64))`;
    }
  } finally {
    session.release();
  }
}

export async function runMigrations(
  config: OrmConfig,
  url: string,
  command: Command,
  steps?: number,
) {
  const dialect = config.dialect;
  const scheme = url.split(":", 1)[0];
  if (
    (scheme === "postgresql" ? "postgres" : scheme) !== dialect ||
    !url.startsWith(scheme + "://")
  )
    throw new Error(
      "DATABASE_URL must match the configured dialect " + dialect,
    );
  const scripts = await readScripts(config);
  let db: Session;
  if (dialect === "sqlite") {
    const [file, params] = url.slice("sqlite://".length).split("?", 2);
    const mode = new URLSearchParams(params).get("mode");
    if (!file || file === ":memory:" || mode === "memory")
      throw new Error("Migrations require a persistent database");
    // Opening a SQLite connection normally creates a file, even for status.
    if (command !== "up") {
      const exists = await stat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!exists)
        return command === "status"
          ? status(scripts, [])
          : ["No applied migrations."];
    }
    db = new Database(
      file,
      command === "status" || mode === "ro"
        ? { readonly: true }
        : { readwrite: true, create: command === "up" && mode !== "rw" },
    );
  } else db = new SQL(url);
  try {
    if (command === "status")
      return await execute(db, dialect, scripts, command);
    return await withWriter(db, dialect, (session) =>
      execute(session, dialect, scripts, command, steps),
    );
  } finally {
    await db.close();
  }
}
