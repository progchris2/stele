import type { Project } from "./project";

const types = {
  string: {
    column: "string",
    mongo: { bsonType: "string", maxLength: 255 },
    sql: "VARCHAR(255)",
    first: "Example",
    second: "Updated",
  },
  number: {
    column: "float",
    mongo: { bsonType: ["double", "int", "long", "decimal"] },
    sql: "DOUBLE PRECISION",
    first: 12.5,
    second: 0,
  },
  boolean: {
    column: "boolean",
    mongo: { bsonType: "bool" },
    sql: "BOOLEAN",
    first: true,
    second: false,
  },
};
export type Field = {
  key: string;
  type: keyof typeof types;
  optional?: boolean;
  nullable?: boolean;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && !!value && !Array.isArray(value);
}

function schemaFields(project: Project, path: string) {
  const text = project.read(path);
  if (!text) throw new Error("Missing schema " + path);
  const schema: unknown = JSON.parse(text);
  if (!record(schema)) throw new Error("Expected a JSON object with fields");
  if (record(schema.fields)) {
    if (Object.keys(schema).length !== 1)
      throw new Error("Only fields is supported in a resource schema");
    return Object.entries(schema.fields);
  }
  return Object.entries(schema);
}

export function parseFields(
  project: Project,
  fields?: string,
  schema?: string,
): Field[] {
  if (fields !== undefined && schema !== undefined)
    throw new Error("Use either --fields or --schema");
  const entries =
    schema !== undefined
      ? schemaFields(project, schema)
      : (fields ?? "name:string").split(",").map((entry) => {
          const parts = entry.split(":");
          if (parts.length !== 2) throw new Error("Expected field:type");
          return [parts[0]!.trim(), parts[1]!.trim()] as const;
        });
  if (!entries.length) throw new Error("A resource needs at least one field");
  return validateFields(entries);
}

export function validateFields(
  entries: readonly (readonly [string, unknown])[],
): Field[] {
  const seen = new Set([
    "id",
    "constructor",
    "prototype",
    "then",
    "tojson",
    "entitybrand",
  ]);
  return entries.map(([key, type]) => {
    if (
      !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(key) ||
      key in Object.prototype ||
      seen.has(key.toLowerCase())
    )
      throw new Error("Invalid, reserved or duplicate field " + key);
    seen.add(key.toLowerCase());
    if (typeof type !== "string" || !Object.hasOwn(types, type))
      throw new Error("Expected string, number or boolean for " + key);
    return { key, type: type as Field["type"] };
  });
}

export function columnType(field: Field) {
  return types[field.type].sql;
}

export function databaseDDL(fields: Field[], table: string) {
  // Only validated identifiers and fixed column types reach these DDL statements.
  return Object.fromEntries(
    ["sqlite", "postgres", "mysql"].map((dialect) => {
      const quote = dialect === "mysql" ? "`" : '"';
      const column = (key: string, type: string, nullable = false) =>
        "  " + quote + key + quote + " " + type + (nullable ? "" : " NOT NULL");
      const columns = [
        column("id", "VARCHAR(36)") + " PRIMARY KEY",
        ...fields.map((f) =>
          column(f.key, columnType(f), f.nullable || f.optional),
        ),
      ];
      return [
        dialect,
        "CREATE TABLE IF NOT EXISTS " +
          quote +
          table +
          quote +
          " (\n" +
          columns.join(",\n") +
          "\n);",
      ];
    }),
  );
}

export function mongoSchema(fields: Field[]) {
  return {
    bsonType: "object",
    required: ["_id", ...fields.filter((f) => !f.optional).map((f) => f.key)],
    additionalProperties: false,
    properties: {
      _id: { bsonType: "string" },
      ...Object.fromEntries(
        fields.map((f) => {
          const spec = types[f.type].mongo;
          return [
            f.key,
            f.nullable
              ? { ...spec, bsonType: [...[spec.bsonType].flat(), "null"] }
              : spec,
          ];
        }),
      ),
    },
  };
}

export function fieldVariables(fields: Field[]) {
  const lines = (format: (f: Field) => string) => fields.map(format).join("\n");
  const json = (value: (f: Field) => unknown) =>
    JSON.stringify(
      Object.fromEntries(fields.map((f) => [f.key, value(f)])),
      null,
      2,
    );
  return {
    fieldTypes: lines((f) => "  " + f.key + ": " + f.type + ";"),
    declarations: lines((f) => "  readonly " + f.key + ": " + f.type + ";"),
    assignments: lines((f) => "    this." + f.key + " = fields." + f.key + ";"),
    properties: json((f) =>
      f.type === "string" ? { type: f.type, maxLength: 255 } : { type: f.type },
    ),
    ormTypes: lines((f) => "  declare " + f.key + ": " + f.type + ";"),
    columns: lines(
      (f) => "    " + f.key + ": Column." + types[f.type].column + "(),",
    ),
    decodeRow: lines(({ key, type }) => {
      const value = "row." + key;
      const decoded =
        type === "boolean"
          ? '["true", "1", "t"].includes(String(' + value + "))"
          : type === "number"
            ? "Number(" + value + ")"
            : value;
      return "    " + key + ": " + decoded + ",";
    }),
    mongoSchema: JSON.stringify(mongoSchema(fields), null, 2),
    example: json((f) => types[f.type].first),
    replacement: json((f) => types[f.type].second),
  };
}
