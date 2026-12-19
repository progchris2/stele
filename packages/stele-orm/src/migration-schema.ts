import { createHash } from "node:crypto";
import {
  acceptsValue,
  checkIntegerRange,
  type ColumnDefault,
  type ColumnMetadata,
  type ReferenceTarget,
} from "./column";
import { Entity, type EntityClass } from "./entity";

export type MigrationDialect = "sqlite" | "postgres" | "mysql";

export interface SchemaColumn extends Omit<
  ColumnMetadata,
  "property" | "references" | "default" | "indexed"
> {
  /** Physical name of a secondary index managed separately from constraints. */
  readonly index?: string;
  readonly default?:
    | Exclude<ColumnDefault, { kind: "now" }>
    | { readonly kind: "now"; readonly format?: "iso8601" };
  readonly references?: { readonly table: string; readonly column: string };
}

export interface SchemaTable {
  readonly name: string;
  readonly columns: readonly SchemaColumn[];
}

export interface MigrationSchema {
  readonly version: 1;
  readonly dialect: MigrationDialect;
  readonly tables: readonly SchemaTable[];
}

export function checkDialect(value: string) {
  if (!["sqlite", "postgres", "mysql"].includes(value))
    throw new TypeError("Unsupported migration dialect");
}

function byName(a: { name: string }, b: { name: string }) {
  return a.name < b.name ? -1 : a.name === b.name ? 0 : 1;
}

// Keep names within 63 ASCII bytes and disambiguate truncated names and
// underscore boundaries using both complete physical identifiers.
function indexName(table: string, column: string) {
  const suffix = createHash("sha256")
    .update(table + "." + column)
    .digest("hex")
    .slice(0, 12);
  return `idx_${table.slice(0, 24)}_${column.slice(0, 20)}_${suffix}`;
}

/** Only physical DDL state belongs in a snapshot. Ignore properties, hooks and read relations. */
export function snapshot(
  dialect: MigrationDialect,
  entities: readonly EntityClass[],
): MigrationSchema {
  const included = new Map<ReferenceTarget, EntityClass>(
    entities.map((model) => [model, model]),
  );
  const tables = entities.map((model) => {
    if (!(model?.prototype instanceof Entity))
      throw new TypeError("Expected an entity class");
    const { table, columns } = model.metadata();
    const fields = Object.values(columns).map(
      ({
        property: _property,
        references,
        indexed,
        ...metadata
      }): SchemaColumn => {
        // Check newly generated defaults only. Historical snapshots must stay
        // readable so an invalid legacy default can be fixed in a new migration.
        if (metadata.default?.kind === "value")
          checkIntegerRange(
            dialect,
            metadata.type,
            metadata.default.value,
            table + "." + metadata.name,
          );
        // InnoDB supplies a supporting index for every foreign key.
        const covered =
          metadata.primary ||
          metadata.unique ||
          (dialect === "mysql" && references);
        const column: SchemaColumn = {
          ...metadata,
          ...(dialect === "sqlite" && metadata.default?.kind === "now"
            ? { default: { kind: "now", format: "iso8601" } as const }
            : {}),
          ...(!covered && (indexed || references)
            ? { index: indexName(table, metadata.name) }
            : {}),
        };
        if (!references) return column;
        const target = included.get(references());
        if (!target)
          throw new TypeError(
            `Missing reference target for ${table}.${column.name}`,
          );
        const parent = target.metadata();
        return {
          ...column,
          references: { table: parent.table, column: parent.primaryKey.name },
        };
      },
    );
    return { name: table, columns: fields.sort(byName) };
  });
  const result = { version: 1, dialect, tables: tables.sort(byName) } as const;
  validateSchema(result, dialect);
  return result;
}

function check(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new TypeError("Invalid migration schema: " + detail);
}

function fields(value: unknown, allowed: string[]) {
  check(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) => allowed.includes(key)),
    "unexpected fields",
  );
}

function checkName(name: string, seen: Set<string>, dialect: MigrationDialect) {
  check(
    typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name),
    "identifier",
  );
  if (dialect !== "sqlite")
    check(
      name.length <= (dialect === "postgres" ? 63 : 64),
      "identifier too long: " + name,
    );
  const key = name.toLowerCase();
  check(!seen.has(key), "duplicate identifier " + name);
  seen.add(key);
}

function checkColumn(
  column: SchemaColumn,
  context: string,
  dialect: MigrationDialect,
) {
  fields(column, [
    "name",
    "type",
    "length",
    "nullable",
    "primary",
    "autoIncrement",
    "unique",
    "index",
    "default",
    "references",
  ]);
  check(
    ["integer", "float", "boolean", "datetime", "text", "string"].includes(
      column.type,
    ),
    context,
  );
  check(
    [
      column.nullable,
      column.primary,
      column.autoIncrement,
      column.unique,
    ].every((flag) => typeof flag === "boolean"),
    context,
  );
  check(
    column.type === "string"
      ? Number.isSafeInteger(column.length) && column.length! > 0
      : column.length === undefined,
    context,
  );
  check(!column.primary || !column.nullable, context);
  check(
    !column.autoIncrement ||
      (column.primary &&
        column.type === "integer" &&
        column.default === undefined),
    context,
  );
  const literal = column.default;
  if (literal !== undefined) {
    fields(
      literal,
      literal?.kind === "now" ? ["kind", "format"] : ["kind", "value"],
    );
    if (literal.kind === "now") {
      check(column.type === "datetime", context);
      if ("format" in literal)
        check(dialect === "sqlite" && literal.format === "iso8601", context);
    } else {
      check(literal.kind === "value", context);
      const value = literal.value;
      if (column.type === "datetime" && value !== null) {
        check(
          typeof value === "string" &&
            Number.isFinite(Date.parse(value)) &&
            new Date(value).toISOString() === value,
          context,
        );
      } else check(acceptsValue(column, value), context);
    }
  }
  if (column.references !== undefined)
    fields(column.references, ["table", "column"]);
}

/** Validate versioned JSON before using it as a migration baseline. */
export function validateSchema(
  input: unknown,
  dialect: MigrationDialect,
): asserts input is MigrationSchema {
  fields(input, ["version", "dialect", "tables"]);
  const schema = input as MigrationSchema;
  check(
    schema.version === 1 &&
      schema.dialect === dialect &&
      Array.isArray(schema.tables),
    "version, dialect or tables",
  );
  const names = new Set<string>();
  const primaryKeys = new Map<string, SchemaColumn>();
  for (const table of schema.tables) {
    fields(table, ["name", "columns"]);
    checkName(table.name, names, dialect);
    check(
      table.name.toLowerCase() !== "stele_migrations",
      "stele_migrations is reserved for migration history",
    );
    check(Array.isArray(table.columns), table.name);
    const columns = new Set<string>();
    for (const column of table.columns) {
      checkColumn(column, table.name + "." + column?.name, dialect);
      checkName(column.name, columns, dialect);
      if ("index" in column) {
        check(
          !column.primary &&
            !column.unique &&
            !(dialect === "mysql" && column.references),
          "redundant index on " + table.name + "." + column.name,
        );
        checkName(column.index, names, dialect);
      }
      if (column.primary) {
        check(
          !primaryKeys.has(table.name),
          "multiple primary keys on " + table.name,
        );
        primaryKeys.set(table.name, column);
      }
    }
    check(primaryKeys.has(table.name), "missing primary key on " + table.name);
  }
  for (const table of schema.tables) {
    for (const column of table.columns) {
      const ref = column.references;
      if (!ref) continue;
      const pk = primaryKeys.get(ref.table);
      check(
        pk &&
          pk.name === ref.column &&
          pk.type === column.type &&
          pk.length === column.length,
        "incompatible reference on " + table.name + "." + column.name,
      );
    }
  }
}
