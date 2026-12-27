import { SQL } from "bun";
import { Database } from "bun:sqlite";
import type { Project } from "./project";
import type { Migration } from "./migration-catalog";
import { previousFields } from "./migration-generate";
import { runResources } from "./migration-history";
import { inspectSql } from "./migration-inspect";
import {
  checkTransition,
  emptyShape,
  ormShape,
  resourceShape,
  type Shape,
} from "./migration-review-sql";
import type {
  Fixtures,
  Row,
  SimulationSession,
  SqlTarget,
} from "./migration-simulate";
import {
  queryFor,
  quote,
  sqlStore,
  validateSql,
  type Query,
} from "./migration-sql";
import type { Dialect, Snapshot } from "./migrations";

export type Script = {
  up: string;
  down: string;
  schema: Shape;
  snapshot?: Snapshot;
};

// Freeze and check the whole prefix before executing any of it. Earlier SQL
// must obey the same unqualified DDL grammar as the version under review.
export function scripts(project: Project, target: SqlTarget) {
  const dialect = target.engine;
  const steps: Script[] = [];
  if ("items" in target) {
    for (const item of target.items) {
      const shape = resourceShape(item.table, previousFields(item, dialect));
      const tables = new Map(steps.at(-1)?.schema.tables);
      const fields = shape.tables.get(item.table)!;
      if (
        item.table === "users" &&
        target.items[0]?.label === "001_users" &&
        fields.has("username")
      )
        fields.set("username", "VARCHAR(32) NOT NULL UNIQUE");
      tables.set(item.table, fields);
      if (item.plan?.kind === "alter") {
        validateSql(item, "up", dialect);
        validateSql(item, "down", dialect);
      }
      const statements = (sql: string[]) =>
        sql.map((s) => s.replace(/;$/, "")).join(";\n");
      steps.push({
        up: item.sql ?? statements(item.plan!.up.sql!),
        down:
          item.plan?.kind === "alter"
            ? statements(item.plan.down.sql!)
            : "DROP TABLE " + quote(dialect, item.table) + ";",
        schema: { ...emptyShape(), tables },
      });
    }
  } else {
    for (const label of target.versions) {
      const dir = target.dir + "/" + label + "/";
      const reviewed =
        label === target.versions.at(-1) ? target.reviewed : undefined;
      const snapshot = JSON.parse(
        project.read(
          dir + (reviewed ? "schema.pending.json" : "schema.json"),
        ) ?? "null",
      ) as Snapshot & { dialect: Dialect; version: number };
      if (snapshot?.version !== 1 || snapshot.dialect !== dialect)
        throw new Error("Cannot verify schema in " + dir);
      steps.push({
        up: reviewed?.up ?? project.read(dir + "up.sql") ?? "",
        down: reviewed?.down ?? project.read(dir + "down.sql") ?? "",
        schema: ormShape(snapshot, dialect),
        snapshot,
      });
    }
  }
  for (const [index, step] of steps.entries()) {
    const prior = steps[index - 1]?.schema ?? emptyShape();
    checkTransition(
      prior,
      step.schema,
      dialect,
      step.up,
      "version " + (index + 1) + " up.sql",
    );
    if (index === steps.length - 1)
      checkTransition(
        step.schema,
        prior,
        dialect,
        step.down,
        "version " + (index + 1) + " down.sql",
      );
  }
  return steps;
}

function example(definition: string, n: number, dialect: Dialect) {
  if (/^(INTEGER|REAL|DOUBLE PRECISION)/.test(definition)) return n;
  if (definition.startsWith("BOOLEAN"))
    return dialect === "sqlite" ? n % 2 : n === 1;
  if (/^(DATETIME|TIMESTAMPTZ)/.test(definition))
    return "2020-01-0" + n + " 12:00:00";
  const length = Number(/^VARCHAR\((\d+)\)/.exec(definition)?.[1] ?? 32);
  return ("sample" + n).slice(-length);
}

async function seedSql(
  query: Query,
  dialect: Dialect,
  shape: Shape,
  fixtures: Fixtures,
  insertedRow?: (table: string) => void,
) {
  let count = 0;
  // Snapshots are sorted alphabetically. Populate referenced parents first
  // and use their actual test keys, including custom fixture identifiers.
  const inserted = new Map<string, Row[]>();
  const visiting = new Set<string>();
  async function populate(table: string) {
    if (inserted.has(table)) return;
    if (visiting.has(table))
      throw new Error("Cannot verify cyclic fixture references for " + table);
    visiting.add(table);
    const columns = shape.tables.get(table)!;
    for (const key of columns.keys()) {
      const parent = shape.references.get(table + "." + key)?.split(".")[0];
      if (parent && parent !== table) await populate(parent);
    }
    let rows = fixtures(table, (n) => {
      const row: Row = Object.fromEntries(
        [...columns].map(([key, type]) => [key, example(type, n, dialect)]),
      );
      for (const key of columns.keys()) {
        const ref = shape.references.get(table + "." + key);
        if (!ref) continue;
        const [parent, field] = ref.split(".");
        const parents = inserted.get(parent!);
        const source =
          parent === table ? row : parents?.[(n - 1) % parents.length];
        if (source && Object.hasOwn(source, field!)) row[key] = source[field!]!;
      }
      return row;
    });
    // A sampled child can precede its parent within a self-referencing table.
    const self = [...columns.keys()].filter((key) =>
      shape.references.get(table + "." + key)?.startsWith(table + "."),
    );
    if (self.length) {
      const key = shape.references.get(table + "." + self[0])!.split(".")[1]!;
      const byId = new Map(rows.map((row) => [row[key], row]));
      const ordered = new Set<Row>();
      const visitingRows = new Set<Row>();
      function visit(row: Row) {
        if (ordered.has(row)) return;
        if (visitingRows.has(row) || visitingRows.size > 64)
          throw new Error(
            "Cannot verify cyclic or deeply nested fixture references for " +
              table,
          );
        visitingRows.add(row);
        for (const field of self) {
          if (row[field] == null) continue;
          const parent = byId.get(row[field]);
          if (parent && parent !== row) visit(parent);
        }
        visitingRows.delete(row);
        ordered.add(row);
      }
      for (const row of rows) visit(row);
      rows = [...ordered];
    }
    for (const row of rows) {
      const keys = Object.keys(row);
      if (keys.some((key) => !columns.has(key)))
        throw new Error("Unknown fixture column for " + table);
      const sql =
        "INSERT INTO " +
        quote(dialect, table) +
        " (" +
        keys.map((key) => quote(dialect, key)).join(",") +
        ") VALUES (" +
        keys.map(() => "?").join(",") +
        ")";
      const values = keys.map((key) => row[key] as Row[string]);
      await query(
        sql,
        ...values.map((v) =>
          typeof v === "boolean" && dialect === "sqlite" ? Number(v) : v,
        ),
      );
      insertedRow?.(table);
      count++;
    }
    visiting.delete(table);
    inserted.set(table, rows);
  }
  for (const name of shape.tables.keys()) await populate(name);
  return count;
}

export async function withSimulatedSql(
  url: string,
  name: string,
  target: SqlTarget,
  steps: Script[],
  cycle: (db: SimulationSession) => Promise<string>,
) {
  const dialect = target.engine;
  const last = steps.at(-1)!;
  const before = steps.at(-2)?.schema ?? emptyShape();
  const connection =
    dialect === "sqlite"
      ? new Database(url.slice("sqlite://".length), { create: true })
      : new SQL(url, { max: 1, connectionTimeout: 8 });
  async function run(db: Database | SQL) {
    const query = queryFor(db, dialect);
    if (db instanceof Database) db.run("PRAGMA foreign_keys=ON");
    else {
      const [row] = await query(
        "SELECT " +
          (dialect === "postgres" ? "current_database()" : "DATABASE()") +
          " AS db_name",
      );
      if (row?.db_name !== name)
        throw new Error("Cannot verify temporary database identity");
    }
    const items: Migration[] =
      "items" in target
        ? target.items.map((item) =>
            item.plan ? { ...item, plan: { ...item.plan, review: [] } } : item,
          )
        : [];
    const store = sqlStore(query, dialect);
    async function apply(versions: Migration[], action: "up" | "down") {
      await runResources(versions, store, {
        action,
        allowDataLoss: true,
        dryRun: false,
        steps: action === "up" ? undefined : 1,
      });
    }
    async function execute(sql: string) {
      if (db instanceof Database) db.run(sql);
      else await db.unsafe(sql).simple();
    }
    return await cycle({
      async replay() {
        if (items.length) await apply(items.slice(0, -1), "up");
        else
          for (const previous of steps.slice(0, -1)) await execute(previous.up);
      },
      seed: (fixtures, insertedRow) =>
        seedSql(query, dialect, before, fixtures, insertedRow),
      async migrate(direction) {
        if (items.length) await apply(items, direction);
        else await execute(last[direction]);
      },
      inspect: (state) =>
        inspectSql(query, dialect, state === "before" ? before : last.schema),
    });
  }
  try {
    if (connection instanceof Database) return await run(connection);
    // The resource runner uses PostgreSQL table locks and MySQL session locks.
    if (dialect === "postgres") return await connection.begin((tx) => run(tx));
    const session = await connection.reserve();
    try {
      return await run(session);
    } finally {
      session.release();
    }
  } finally {
    await connection.close();
  }
}
