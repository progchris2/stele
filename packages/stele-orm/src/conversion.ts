import type { DatabaseValue } from "stele-database";
import { acceptsValue, checkIntegerRange, type ColumnMetadata } from "./column";

// SQL timestamps without a zone use UTC, independent of the process timezone.
const timestamp =
  /^((?:\d{4}|[+-]\d{6})-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

function parseTimestamp(value: string) {
  const match = timestamp.exec(value);
  if (!match) return undefined;
  const [, date, time, fraction = "", zone = "Z"] = match;
  const local = date + "T" + time + "." + fraction.padEnd(3, "0").slice(0, 3);
  const utc = new Date(local + "Z");
  // JavaScript normalizes impossible calendar dates instead of rejecting them.
  if (!Number.isFinite(utc.getTime()) || utc.toISOString() !== local + "Z")
    return undefined;
  if (zone === "Z") return utc;
  const offset = zone.replace(":", "").padEnd(5, "0");
  const hours = Number(offset.slice(1, 3));
  const minutes = Number(offset.slice(3));
  if (hours > 23 || minutes > 59) return undefined;
  const sign = offset[0] === "+" ? 1 : -1;
  return new Date(utc.getTime() - sign * (hours * 60 + minutes) * 60_000);
}

function decode(column: ColumnMetadata, raw: unknown): unknown {
  switch (column.type) {
    case "integer":
      if (
        typeof raw === "bigint" ||
        (typeof raw === "string" && /^[+-]?\d+$/.test(raw))
      )
        return Number(raw);
      break;
    case "float":
      if (
        typeof raw === "string" &&
        /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)
      )
        return Number(raw);
      break;
    case "boolean":
      if (raw === 1 || raw === 1n) return true;
      if (raw === 0 || raw === 0n) return false;
      if (typeof raw === "string") {
        if (/^(?:1|true|t)$/i.test(raw)) return true;
        if (/^(?:0|false|f)$/i.test(raw)) return false;
      }
      break;
    case "datetime":
      if (raw instanceof Date) return new Date(raw.getTime());
      if (typeof raw === "string") return parseTimestamp(raw);
      break;
  }
  return raw;
}

export function readValue(table: string, column: ColumnMetadata, raw: unknown) {
  const value = decode(column, raw);
  if (!acceptsValue(column, value))
    throw new TypeError(
      `Invalid ${column.type} value reading ${table}.${column.name}`,
    );
  return value;
}

export function writeValue(
  table: string,
  column: ColumnMetadata,
  value: unknown,
  dialect: string,
): DatabaseValue {
  if (!acceptsValue(column, value))
    throw new TypeError(
      `Invalid ${column.type} value writing ${table}.${column.property}`,
    );
  if (column.type === "integer")
    checkIntegerRange(dialect, column.type, value, table + "." + column.name);
  if (!(value instanceof Date)) return value;
  const iso = value.toISOString();
  if (dialect !== "mysql") return iso;
  if (value.getUTCFullYear() < 1000 || value.getUTCFullYear() > 9999)
    throw new RangeError(
      `Date outside MySQL DATETIME range for ${table}.${column.name}`,
    );
  return iso.slice(0, 10) + " " + iso.slice(11, -1);
}
