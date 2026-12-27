import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { MigrationSampling, SamplingRule } from "./config";
import type { Row } from "./migration-simulate";
import type { SimulationTrace } from "./migration-report-data";

export class SampleError extends Error {}
export type ColumnType =
  "string" | "number" | "integer" | "boolean" | "datetime";
export type SampleTable = {
  key: string;
  fields: Map<string, ColumnType>;
  changed: Set<string>;
  required?: Set<string>;
  unique?: Set<string>;
};

// Work on the projected fields only. Reject compound BSON, blobs and driver
// conversions we cannot safely represent in the simulation's scalar fixtures.
export function normalize(table: SampleTable, source: Record<string, unknown>) {
  const row: Row = Object.create(null);
  for (const [field, type] of table.fields) {
    if (!Object.hasOwn(source, field)) continue;
    const value = source[field];
    if (value === null) row[field] = null;
    else if (type === "datetime" && value instanceof Date)
      row[field] = value.toISOString();
    else if (
      type === "boolean" &&
      (value === 1 || value === 0 || typeof value === "boolean")
    )
      row[field] = !!value;
    else if (
      (type === "number" || type === "integer") &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      (type !== "integer" || Number.isSafeInteger(value))
    )
      row[field] = value;
    else if (
      (type === "string" || type === "datetime") &&
      typeof value === "string" &&
      value.length <= 65536
    )
      row[field] = value;
    else
      throw new SampleError("Sampling encountered an unsupported field value.");
  }
  if (row[table.key] == null)
    throw new SampleError("Sampling requires a primary key.");
  return row;
}

// Give changes priority. Cover missing, null, shortest/longest and numeric
// extremes, then spread remaining slots across the candidate window.
export function representative(table: SampleTable, rows: Row[], limit: number) {
  if (rows.length <= limit) return rows;
  const chosen = new Set<Row>();
  const add = (row?: Row) => {
    if (row && chosen.size < limit) chosen.add(row);
  };
  // Retain witnesses to new constraints even with a small sample size.
  for (const key of table.required ?? [])
    add(rows.find((row) => row[key] == null));
  for (const key of table.unique ?? []) {
    if (limit - chosen.size < 2) break;
    const seen = new Map<Row[string], Row>();
    for (const row of rows) {
      const value = row[key];
      if (value == null) continue;
      const first = seen.get(value);
      if (first) {
        add(first);
        add(row);
        break;
      }
      seen.set(value, row);
    }
  }
  for (const key of new Set([...table.changed, ...table.fields.keys()])) {
    if (chosen.size === limit) break;
    if (key === table.key && !table.changed.has(key)) continue;
    let min: Row | undefined, max: Row | undefined;
    let low = Infinity,
      high = -Infinity;
    for (const row of rows) {
      const value = row[key];
      if (value == null) continue;
      const size =
        typeof value === "string" ? Array.from(value).length : Number(value);
      if (size > high) {
        high = size;
        max = row;
      }
      if (size < low) {
        low = size;
        min = row;
      }
    }
    // A formerly optional field that is populated can block a validator change.
    add(max);
    add(rows.find((row) => row[key] === null));
    add(rows.find((row) => !Object.hasOwn(row, key)));
    add(min);
  }
  for (let i = 0; i < limit; i++)
    add(rows[Math.floor((i * rows.length) / limit)]);
  return [...chosen];
}

type Scalar = Exclude<Row[string], null>;
function token(
  length: number,
  alphabet = "abcdefghijklmnopqrstuvwxyz0123456789",
) {
  return Array.from(
    randomBytes(length),
    (b) => alphabet[b % alphabet.length],
  ).join("");
}
function synthetic(
  value: Scalar,
  type: ColumnType,
  rule: SamplingRule,
): Scalar {
  if (typeof value !== "string") {
    if (rule !== "auto" && rule !== "redact")
      throw new SampleError("Sampling rule does not match the field type.");
    if (typeof value === "boolean") return !value;
    const n = randomInt(1, 2147483647);
    return Number.isInteger(value) ? n : n + 0.5;
  }
  const length = Array.from(value).length;
  if (rule === "shift-date" || type === "datetime") {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()))
      throw new SampleError("Sampling requires a valid date.");
    date.setUTCDate(date.getUTCDate() + randomInt(1, 3651));
    const iso = date.toISOString();
    if (value.length === 10) return iso.slice(0, 10);
    return value.includes("T") ? iso : iso.slice(0, 23).replace("T", " ");
  }
  if (rule === "uuid") return randomUUID();
  if (rule === "email") {
    const domain = "@example.invalid";
    return token(Math.min(64, Math.max(8, length - domain.length))) + domain;
  }
  if (rule === "phone") return token(length, "0123456789");
  if (rule === "redact") return token(Math.min(length, 16));
  if (rule === "username" && length > 10) return "user_" + token(length - 5);
  return token(length);
}

function automatic(field: string, value: string): SamplingRule {
  if (/password|passwd|secret|token|credential|api_?key|hash/i.test(field))
    return "redact";
  if (/email/i.test(field)) return "email";
  if (/phone|mobile|telephone/i.test(field)) return "phone";
  if (/username/i.test(field)) return "username";
  if (/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)) return "uuid";
  if (value.includes("@")) return "email";
  return "auto";
}

// A fresh dictionary per simulation, keyed by the referenced column. Foreign
// keys, primary keys and repeated values must receive identical substitutions.
export function anonymize(
  tables: Map<string, SampleTable>,
  references: Map<string, string>,
  rows: Map<string, Row[]>,
  rules: MigrationSampling["rules"],
  trace?: SimulationTrace,
) {
  const mappings = new Map<
    string,
    { values: Map<Scalar, Scalar>; used: Set<Scalar> }
  >();
  function replace(path: string, value: Row[string]) {
    if (value === null) return null;
    let target = path;
    for (
      let i = 0;
      references.has(target) && references.get(target) !== target;
      i++
    ) {
      if (i >= 64)
        throw new SampleError(
          "Sampling cannot resolve a chain of primary key references.",
        );
      target = references.get(target)!;
    }
    const [table, key] = target.split(".") as [string, string];
    const type = tables.get(table)?.fields.get(key);
    if (!type) throw new SampleError("Sampling cannot resolve a reference.");
    let mapping = mappings.get(target);
    if (!mapping) {
      mapping = { values: new Map(), used: new Set() };
      mappings.set(target, mapping);
    }
    const rule = rules?.[table]?.[key] ?? "auto";
    const strategy =
      type === "datetime"
        ? "shift-date"
        : rule === "auto" && typeof value === "string"
          ? automatic(key, value)
          : rule;
    if (mapping.values.has(value)) {
      trace?.masked(path, strategy);
      return mapping.values.get(value)!;
    }
    for (let i = 0; i < 128; i++) {
      const next = synthetic(value, type, strategy);
      if ((next === value && value !== "") || mapping.used.has(next)) continue;
      mapping.used.add(next);
      mapping.values.set(value, next);
      trace?.masked(path, strategy);
      return next;
    }
    throw new SampleError(
      "Sampling cannot preserve distinct values. Adjust the sampling rules.",
    );
  }
  const output = new Map<string, Row[]>();
  for (const [table, list] of rows)
    output.set(
      table,
      list.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([field, value]) => [
            field,
            replace(table + "." + field, value),
          ]),
        ),
      ),
    );
  return output;
}
