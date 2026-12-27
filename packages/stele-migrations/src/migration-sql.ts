import { SQL } from "bun";
import { Database } from "bun:sqlite";
import { stat } from "node:fs/promises";
import type { Migration } from "./migration-catalog";
import {
  runResources,
  destructiveRollback,
  protectData,
  type Operation,
  type Entry,
  type Store,
} from "./migration-history";
import type { Dialect } from "./migrations";

type Value = number | string | null | boolean;
export type Query = <T extends object = Record<string, unknown>>(
  statement: string,
  ...args: Value[]
) => Promise<T[]>;

export function queryFor(db: Database | SQL, dialect: Dialect): Query {
  return async <T extends object>(statement: string, ...args: Value[]) => {
    if (db instanceof Database)
      return db.query<T, Value[]>(statement).all(...args);
    let i = 0;
    const sql =
      dialect === "postgres"
        ? statement.replace(/\?/g, () => "$" + ++i)
        : statement;
    return await db.unsafe<T[]>(sql, args);
  };
}

export async function sqlSession(
  url: string,
  dialect: Dialect,
  write: boolean,
  work: (query: Query | undefined) => Promise<string[]>,
  create = false,
) {
  if (dialect === "sqlite") {
    if (!url.startsWith("sqlite://"))
      throw new Error("Migrations require persistent SQLite storage");
    const [file, params] = url.slice("sqlite://".length).split("?", 2);
    const mode = new URLSearchParams(params).get("mode");
    if (!file || file === ":memory:" || mode === "memory")
      throw new Error("Migrations require persistent SQLite storage");
    if (
      !create &&
      !(await stat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }))
    )
      return work(undefined);
    const db = new Database(
      file,
      !write || mode === "ro"
        ? { readonly: true }
        : { readwrite: true, create: create && mode !== "rw" },
    );
    try {
      if (write) db.run("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
      const lines = await work(queryFor(db, dialect));
      if (write) db.run("COMMIT");
      return lines;
    } finally {
      if (db.inTransaction) db.run("ROLLBACK");
      db.close();
    }
  }
  const db = new SQL(url);
  const busy = new Error("Another migration is running");
  try {
    if (!write) return await work(queryFor(db, dialect));
    if (dialect === "postgres")
      return await db.begin(async (tx) => {
        const [lock] =
          await tx`SELECT pg_try_advisory_xact_lock(hashtext('stele_migrations')) AS acquired`;
        if (!lock?.acquired) throw busy;
        return work(queryFor(tx, dialect));
      });
    const connection = await db.reserve();
    try {
      const [lock] =
        await connection`SELECT GET_LOCK(LEFT(CONCAT('stele:',DATABASE()),64),0) AS acquired`;
      if (Number(lock?.acquired) !== 1) throw busy;
      try {
        return await work(queryFor(connection, dialect));
      } finally {
        await connection`SELECT RELEASE_LOCK(LEFT(CONCAT('stele:',DATABASE()),64))`;
      }
    } finally {
      connection.release();
    }
  } finally {
    await db.close();
  }
}

export function quote(dialect: Dialect, table: string) {
  if (!/^[a-zA-Z_][a-zA-Z_0-9]{0,62}$/.test(table))
    throw new Error("Invalid table name");
  const q = dialect === "mysql" ? "`" : '"';
  return q + table + q;
}

export async function nonempty(query: Query, dialect: Dialect, table: string) {
  return (
    (await query("SELECT 1 FROM " + quote(dialect, table) + " LIMIT 1"))
      .length !== 0
  );
}

// Resource scripts describe one CREATE TABLE. Remove IF NOT EXISTS so a
// concurrent creator can never give this migration ownership of their table.
function definition(item: Migration) {
  const match =
    /^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?(\w+)["`]?\s*\(([^;]+)\)\s*;?\s*$/i.exec(
      item.sql!,
    );
  if (!match || match[1] !== item.table)
    throw new Error(
      "Review SQL for " +
        item.label +
        ". Expected one CREATE TABLE for " +
        item.table,
    );
  return match[2]!;
}

function createStatement(item: Migration, dialect: Dialect) {
  const marker = "stele:" + crypto.randomUUID();
  let sql = "CREATE TABLE " + quote(dialect, item.table) + " (";
  // SQLite stores the original CREATE text. MySQL exposes a table comment.
  // PostgreSQL already assigns a unique object ID.
  if (dialect === "sqlite") sql += "/* " + marker + " */ ";
  sql += definition(item) + ")";
  if (dialect === "mysql") sql += " COMMENT='" + marker + "'";
  return sql;
}

// Permit one column operation per statement on the version's own table.
// Manual plans cannot change the table name or target another object.
export function validateSql(
  item: Migration,
  direction: "up" | "down",
  dialect: Dialect,
) {
  if (item.plan?.kind !== "alter") {
    if (direction === "up") definition(item);
    return;
  }
  const statements = item.plan[direction].sql!;
  const prefix = "ALTER TABLE " + quote(dialect, item.table) + " ";
  const column = '["`][A-Za-z][A-Za-z0-9_]{0,62}["`]';
  const type = "(?:VARCHAR\\(\\d{1,5}\\)|DOUBLE PRECISION|BOOLEAN)";
  const action = new RegExp(
    "^(?:DROP COLUMN " +
      column +
      "|RENAME COLUMN " +
      column +
      " TO " +
      column +
      "|(?:ADD|MODIFY) COLUMN " +
      column +
      " " +
      type +
      "(?: (?:NOT )?NULL)?" +
      "|ALTER COLUMN " +
      column +
      " (?:TYPE " +
      type +
      "|(?:SET|DROP) NOT NULL));?$",
    "i",
  );
  if (
    !statements.length ||
    statements.some(
      (sql) =>
        typeof sql !== "string" ||
        !sql.startsWith(prefix) ||
        !action.test(sql.slice(prefix.length)),
    )
  )
    throw new Error(
      "Review " +
        direction +
        ".sql for " +
        item.label +
        ". Expected ALTER TABLE column operations for " +
        item.table,
    );
}

export function sqlStore(query: Query, dialect: Dialect): Store {
  const identity = async (table: string) => {
    const statement = {
      sqlite:
        "SELECT sql AS marker FROM sqlite_master WHERE type='table' AND name=? COLLATE NOCASE",
      postgres:
        "SELECT oid::text AS marker FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relname=?",
      mysql:
        "SELECT TABLE_COMMENT AS marker FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=?",
    }[dialect];
    const [row] = await query<{ marker: string }>(statement, table);
    if (!row) return undefined;
    if (dialect === "sqlite")
      return /\/\* (stele:[a-f0-9-]+) \*\//.exec(row.marker)?.[1] ?? "";
    return String(row.marker);
  };
  return {
    identity,
    nonempty: (table) => nonempty(query, dialect, table),
    async history() {
      if ((await identity("stele_resource_migrations")) === undefined)
        return [];
      return query<Entry>(
        "SELECT version,checksum,state,identity,applied_at FROM stele_resource_migrations ORDER BY sequence_id",
      );
    },
    async apply(item, owner) {
      const alter = item.plan?.kind === "alter";
      if (alter) {
        if (dialect === "postgres")
          await query(
            "LOCK TABLE " +
              quote(dialect, item.table) +
              " IN ACCESS EXCLUSIVE MODE",
          );
        if (!owner || (await identity(item.table)) !== owner)
          throw new Error("Refusing to alter unowned table " + item.table);
      }
      const statements = alter
        ? item.plan!.up.sql!
        : [createStatement(item, dialect)];
      await query(
        "CREATE TABLE IF NOT EXISTS stele_resource_migrations (sequence_id INTEGER NOT NULL UNIQUE, version VARCHAR(128) PRIMARY KEY, checksum CHAR(64) NOT NULL, state VARCHAR(12) NOT NULL, identity VARCHAR(255), applied_at VARCHAR(24))",
      );
      const [row] = await query(
        "SELECT COALESCE(MAX(sequence_id),0) AS last_id FROM stele_resource_migrations",
      );
      await query(
        "INSERT INTO stele_resource_migrations (sequence_id,version,checksum,state) VALUES (?,?,?,'applying')",
        Number(row!.last_id) + 1,
        item.label,
        item.checksum,
      );
      for (const sql of statements) await query(sql);
      const id = await identity(item.table);
      if (!id || (alter && id !== owner))
        throw new Error("Could not verify table " + item.table);
      await query(
        "UPDATE stele_resource_migrations SET identity=?,state='applied',applied_at=? WHERE version=?",
        id,
        new Date().toISOString(),
        item.label,
      );
      return id;
    },
    async revert(item, row, allowDataLoss) {
      const table = quote(dialect, item.table);
      if (dialect === "postgres")
        await query("LOCK TABLE " + table + " IN ACCESS EXCLUSIVE MODE");
      // MySQL DDL commits implicitly. Keep other writers out between the
      // emptiness check and DROP, independently of the migration lock.
      if (dialect === "mysql")
        await query(
          "LOCK TABLES " + table + " WRITE, stele_resource_migrations WRITE",
        );
      try {
        if ((await identity(item.table)) !== row.identity)
          throw new Error("Refusing to drop replaced table " + item.table);
        if (
          destructiveRollback(item) &&
          !allowDataLoss &&
          (await nonempty(query, dialect, item.table))
        )
          throw protectData(item.table);
        await query(
          "UPDATE stele_resource_migrations SET state='reverting' WHERE version=?",
          item.label,
        );
        if (item.plan?.kind === "alter") {
          for (const sql of item.plan.down.sql!) await query(sql);
          if ((await identity(item.table)) !== row.identity)
            throw new Error("Could not verify table " + item.table);
        } else await query("DROP TABLE " + table);
        await query(
          "DELETE FROM stele_resource_migrations WHERE version=?",
          item.label,
        );
      } finally {
        if (dialect === "mysql") await query("UNLOCK TABLES");
      }
    },
  };
}

export function runDatabase(
  url: string,
  dialect: Dialect,
  items: Migration[],
  op: Operation,
) {
  return sqlSession(
    url,
    dialect,
    !op.dryRun && op.action !== "status",
    (query) =>
      runResources(
        items,
        query ? sqlStore(query, dialect) : undefined,
        op,
        (item, direction) => {
          validateSql(item, direction, dialect);
          if (direction === "up" && item.plan?.kind === "alter")
            validateSql(item, "down", dialect);
        },
      ),
    !op.dryRun && op.action === "up" && items.length > 0,
  );
}
