import { isDeepStrictEqual } from "node:util";
import type { EntityClass } from "./entity";
import {
  checkDialect,
  snapshot,
  validateSchema,
  type MigrationDialect,
  type MigrationSchema,
  type SchemaColumn,
  type SchemaTable,
} from "./migration-schema";
import { MigrationSQL } from "./migration-sql";

export interface MigrationOptions {
  readonly entities: readonly EntityClass[];
  readonly dialect: MigrationDialect;
  /** A parsed schema.json. Omit only for an empty database. */
  readonly previous?: unknown;
}

export interface MigrationPlan {
  readonly schema: MigrationSchema;
  readonly up: readonly string[];
  readonly down: readonly string[];
  readonly manual: readonly string[];
}

function named<T extends { name: string }>(values: readonly T[]) {
  return new Map(values.map((value) => [value.name, value]));
}

function safeAddition(column: SchemaColumn, dialect: MigrationDialect) {
  if (column.primary || column.unique || column.references) return false;
  if (column.default?.kind === "now" && dialect === "sqlite") return false;
  return column.nullable || column.default !== undefined;
}

/** Generate reviewable statements only. No database or filesystem access. */
export function generateMigration({
  entities,
  dialect,
  previous,
}: MigrationOptions): MigrationPlan {
  checkDialect(dialect);
  if (previous !== undefined) validateSchema(previous, dialect);
  const schema = snapshot(dialect, entities);
  const sql = new MigrationSQL(dialect);
  const up: string[] = [];
  const down: string[] = [];
  const manual: string[] = [];
  const old = named<SchemaTable>(previous?.tables ?? []);
  // A pre-scheduler snapshot can retain an existing application table.
  for (const { name } of schema.tables) {
    if (name.toLowerCase() === "stele_cleanup_schedule" && !old.has(name)) {
      throw new TypeError("stele_cleanup_schedule is reserved for scheduled cleanup");
    }
  }
  const current = named(schema.tables);
  const removed = [...old.keys()].filter((name) => !current.has(name));
  const created = schema.tables.filter((table) => !old.has(table.name));
  const ready = new Set<string>();

  function planIndex(
    table: string,
    column: SchemaColumn,
    before?: SchemaColumn,
  ) {
    const indexed = column.index ? column : before;
    if (!indexed?.index || column.index === before?.index) return;
    const path = table + "." + column.name;
    const index = indexed.index;
    const existing = old.has(table);
    if (existing)
      manual.push(
        `Review index ${index} on ${path}. Check existing indexes, dependencies and locking before applying either direction.`,
      );
    if (before?.index && column.index) {
      manual.push(
        `Reconcile index names ${before.index} and ${column.index} on ${path}.`,
      );
      return;
    }
    // No implicit prefix choice. A full utf8mb4 key can exceed InnoDB's
    // 3072-byte limit even with the default 16 KiB page size.
    if (
      dialect === "mysql" &&
      (indexed.type === "text" || (indexed.length ?? 0) > 768)
    ) {
      manual.push(
        `Review ${path} and choose a MySQL index prefix for ${index}. Supply the index SQL manually.`,
      );
      return;
    }
    const create = sql.createIndex(table, column.name, index);
    const drop = sql.dropIndex(table, index);
    up.push(column.index ? create : drop);
    // DROP TABLE already removes all indexes belonging to a new table.
    if (existing) down.push(column.index ? drop : create);
  }

  if (removed.length) {
    manual.push(
      "Review removed tables " +
        removed.join(", ") +
        (created.length
          ? ". Check possible renames to " +
            created.map((t) => t.name).join(", ")
          : ""),
    );
  }

  for (const table of schema.tables) {
    const before = old.get(table.name);
    if (!before) continue;
    const source = named(before.columns);
    const target = named(table.columns);
    const missing = [...source.keys()].filter((key) => !target.has(key));
    const added = table.columns.filter((c) => !source.has(c.name));
    if (missing.length) {
      manual.push(
        `Review removed columns ${missing.join(", ")} on ${table.name}` +
          (added.length
            ? ". Check possible renames to " +
              added.map((c) => c.name).join(", ")
            : ""),
      );
    }
    const primary = table.columns.find((c) => c.primary)!;
    if (isDeepStrictEqual(primary, source.get(primary.name)))
      ready.add(table.name);
    for (const column of table.columns) {
      const original = source.get(column.name);
      const path = table.name + "." + column.name;
      if (original) {
        const keys = new Set([
          ...Object.keys(original),
          ...Object.keys(column),
        ] as (keyof SchemaColumn)[]);
        const changes = [...keys].filter(
          (key) =>
            key !== "index" && !isDeepStrictEqual(original[key], column[key]),
        );
        if (
          dialect === "sqlite" &&
          original.default?.kind === "now" &&
          !("format" in original.default) &&
          column.default?.kind === "now"
        )
          manual.push(
            `Review changes to ${path} (${changes.join(", ")}). Normalize existing UTC timestamps to ISO 8601 milliseconds and rebuild the default with strftime('%Y-%m-%dT%H:%M:%fZ','now').`,
          );
        else if (changes.length)
          manual.push(`Review changes to ${path} (${changes.join(", ")})`);
      } else {
        if (missing.length) continue;
        if (!safeAddition(column, dialect)) {
          manual.push(
            "Check existing rows and constraints before adding " +
              path +
              (column.index
                ? ". Add the column before creating its index."
                : ""),
          );
        } else {
          const prefix = "ALTER TABLE " + sql.name(table.name);
          up.push(prefix + " ADD COLUMN " + sql.column(column) + ";");
          down.push(prefix + " DROP COLUMN " + sql.name(column.name) + ";");
        }
      }
      planIndex(table.name, column, original);
    }
  }

  // A new name in the same diff as a disappearance may be a rename.
  // Emit parents first. Self-references are valid inline on all three engines.
  const pending = new Set(removed.length ? [] : created);
  while (pending.size) {
    const count = pending.size;
    for (const table of pending) {
      const supported = table.columns.every((column) => {
        if (
          dialect === "mysql" &&
          column.type === "text" &&
          (column.primary || column.unique || column.references)
        )
          return false;
        const parent = column.references?.table;
        return !parent || parent === table.name || ready.has(parent);
      });
      if (!supported) continue;
      up.push(sql.create(table));
      for (const column of table.columns) planIndex(table.name, column);
      down.push("DROP TABLE " + sql.name(table.name) + ";");
      ready.add(table.name);
      pending.delete(table);
    }
    if (count === pending.size) {
      for (const table of pending)
        manual.push(
          "Review foreign key dependencies or unsupported constraints on " +
            table.name,
        );
      break;
    }
  }
  return { schema, up, down: down.reverse(), manual };
}
