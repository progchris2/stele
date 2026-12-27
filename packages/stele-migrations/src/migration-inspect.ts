import { isDeepStrictEqual } from "node:util";
import { emptyShape, signature, type Shape } from "./migration-review-sql";
import type { Query } from "./migration-sql";
import type { Dialect } from "./migrations";
import { internalTable } from "./migration-internal";

type Column = {
  relation: string;
  field: string;
  declared_type: string;
  nullable: string;
  identity_flag: string;
  default_value: string | null;
  primary_flag: number;
};
type Index = {
  relation: string;
  field: string;
  index_name: string;
  unique_flag: number;
  primary_flag: number;
};

// Read physical metadata without row counts, sequence counters, object ids or
// positional column numbers that can legitimately change during a rollback.
const columns = {
  sqlite: `
    SELECT m.name AS relation,p.name AS field,p.type AS declared_type,
      CASE p."notnull" WHEN 0 THEN 'YES' ELSE 'NO' END AS nullable,
      CASE WHEN p.pk AND instr(upper(m.sql),'AUTOINCREMENT') THEN 'YES' ELSE 'NO' END AS identity_flag,
      p.dflt_value AS default_value,p.pk AS primary_flag
    FROM sqlite_master m JOIN pragma_table_info(m.name) p
    WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%'`,
  postgres: `
    SELECT c.relname AS relation,a.attname AS field,format_type(a.atttypid,a.atttypmod) AS declared_type,
      CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END AS nullable,
      CASE WHEN a.attidentity<>'' THEN 'YES' ELSE 'NO' END AS identity_flag,
      pg_get_expr(d.adbin,d.adrelid) AS default_value,0 AS primary_flag
    FROM pg_class c JOIN pg_attribute a ON c.oid=a.attrelid
      LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    WHERE c.relnamespace=current_schema()::regnamespace AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped`,
  mysql: `
    SELECT table_name AS relation,column_name AS field,column_type AS declared_type,is_nullable AS nullable,
      IF(extra LIKE '%auto_increment%','YES','NO') AS identity_flag,
      column_default AS default_value,0 AS primary_flag
    FROM information_schema.columns WHERE table_schema=DATABASE()`,
};
const indexes = {
  sqlite: `
    SELECT m.name AS relation,c.name AS field,i.name AS index_name,
      i."unique" AS unique_flag,i.origin='pk' AS primary_flag
    FROM sqlite_master m JOIN pragma_index_list(m.name) i JOIN pragma_index_info(i.name) c
    WHERE m.type='table'`,
  postgres: `
    SELECT c.relname AS relation,a.attname AS field,i.relname AS index_name,
      x.indisunique::int AS unique_flag,x.indisprimary::int AS primary_flag
    FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid JOIN pg_class i ON i.oid=x.indexrelid
      JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=ANY(x.indkey)
    WHERE c.relnamespace=current_schema()::regnamespace`,
  mysql: `
    SELECT table_name AS relation,column_name AS field,index_name AS index_name,
      (non_unique=0) AS unique_flag,(index_name='PRIMARY') AS primary_flag
    FROM information_schema.statistics WHERE table_schema=DATABASE()`,
};

const references = {
  sqlite: `SELECT m.name AS relation,f."from" AS field,f."table" AS parent,f."to" AS parent_field
    FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f WHERE m.type='table'`,
  postgres: `SELECT c.relname AS relation,a.attname AS field,p.relname AS parent,b.attname AS parent_field
    FROM pg_constraint k JOIN pg_class c ON k.conrelid=c.oid JOIN pg_class p ON k.confrelid=p.oid
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.conkey[1]
    JOIN pg_attribute b ON b.attrelid=p.oid AND b.attnum=k.confkey[1]
    WHERE c.relnamespace=current_schema()::regnamespace AND k.contype='f'`,
  mysql: `SELECT table_name AS relation,column_name AS field,referenced_table_name AS parent,referenced_column_name AS parent_field
    FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND referenced_table_name IS NOT NULL`,
};

function typeName(type: string) {
  return type
    .toUpperCase()
    .replace(/^CHARACTER VARYING/, "VARCHAR")
    .replace(/^TIMESTAMP\(3\) WITH TIME ZONE$/, "TIMESTAMPTZ(3)")
    .replace(/^INT$/, "INTEGER")
    .replace(/^TINYINT\(1\)$/, "BOOLEAN")
    .replace(/^DOUBLE$/, "DOUBLE PRECISION");
}

export async function sqlReferences(query: Query, dialect: Dialect) {
  const result = new Map<string, string>();
  for (const row of await query<{
    relation: string;
    field: string;
    parent: string;
    parent_field: string | null;
  }>(references[dialect]))
    result.set(
      row.relation + "." + row.field,
      row.parent + "." + (row.parent_field ?? "id"),
    );
  return result;
}

export async function inspectSql(
  query: Query,
  dialect: Dialect,
  expected: Shape,
) {
  const shape = emptyShape();
  shape.references = await sqlReferences(query, dialect);
  const defaults = new Map<string, string>();
  const primary = new Set<string>(),
    unique = new Set<string>();
  for (const index of await query<Index>(indexes[dialect])) {
    if (internalTable(index.relation)) continue;
    const path = index.relation + "." + index.field;
    if (Number(index.primary_flag)) primary.add(path);
    else if (Number(index.unique_flag)) unique.add(path);
    // MySQL supplies an implicit supporting index for a foreign key.
    else if (
      dialect !== "mysql" ||
      !shape.references.has(path) ||
      expected.indexes.has(index.index_name)
    )
      shape.indexes.set(index.index_name, path);
  }
  for (const column of await query<Column>(columns[dialect])) {
    const { relation, field } = column;
    if (internalTable(relation)) continue;
    const path = relation + "." + field;
    const table = shape.tables.get(relation) ?? new Map<string, string>();
    table.set(
      field,
      signature(typeName(column.declared_type), column.nullable === "YES", {
        primary: !!Number(column.primary_flag) || primary.has(path),
        unique: unique.has(path),
        autoIncrement: column.identity_flag === "YES",
        hasDefault: column.default_value !== null,
      }),
    );
    if (column.default_value !== null) defaults.set(path, column.default_value);
    shape.tables.set(relation, table);
  }
  if (!isDeepStrictEqual(shape, expected)) {
    for (const table of new Set([
      ...shape.tables.keys(),
      ...expected.tables.keys(),
    ])) {
      if (
        !isDeepStrictEqual(shape.tables.get(table), expected.tables.get(table))
      )
        throw new Error("Schema mismatch for columns of " + table);
    }
    if (!isDeepStrictEqual(shape.references, expected.references))
      throw new Error("Schema mismatch for foreign keys");
    throw new Error("Schema mismatch for indexes");
  }
  if (dialect === "sqlite" && (await query("PRAGMA foreign_key_check")).length)
    throw new Error("Schema mismatch for SQLite foreign keys");
  return { shape, defaults };
}
