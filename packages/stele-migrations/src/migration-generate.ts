import { isDeepStrictEqual } from "node:util";
import type { PersistenceMapping } from "./config";
import { columnType, databaseDDL, mongoSchema, type Field } from "./fields";
import {
  catalog,
  type Migration,
  type ResourcePlan,
} from "./migration-catalog";
import {
  databaseDialects,
  registerOrmMigrations,
  type Dialect,
} from "./migrations";
import type { Project } from "./project";
import { layout, names, pluralize } from "./naming";
import { Source } from "./source";

type Driver = "database" | "mongodb";
type Target = Dialect | "mongodb";
type Options = { name: string | undefined; dryRun: boolean; all: boolean };

function resources(project: Project, driver: Driver) {
  const found = new Map<string, PersistenceMapping>();
  const root =
    project.settings.architecture === "hexagonal"
      ? "src/bootstrap/providers.ts"
      : "src/Application.ts";
  if (project.read(root) !== undefined) {
    for (const resource of new Source(project, root).resources()) {
      const n = names(resource);
      const files = layout(project, n);
      if (
        project.read(files.providers) === undefined ||
        project.read(files[driver]) === undefined
      )
        continue;
      // The ORM owns the shared SQL table when both repositories exist.
      if (driver === "database" && project.read(files.orm) !== undefined)
        continue;
      const table = pluralize(n.kebab).replaceAll("-", "_");
      found.set(table, {
        source: files.entity,
        entity: n.name + "Fields",
        table,
        drivers: [driver],
      });
    }
  }
  for (const mapping of project.settings.mappings)
    if (mapping.drivers.includes(driver)) found.set(mapping.table, mapping);
  return [...found.values()].map(({ table, source, entity, columns }) => {
    const fields = new Source(project, source).fields(entity, columns);
    // SQL represents both an absent value and an explicit null as NULL.
    const schema =
      driver === "mongodb"
        ? fields
        : fields.map(({ key, type, optional, nullable }) => ({
            key,
            type,
            ...(optional || nullable ? { nullable: true } : {}),
          }));
    return { table, schema };
  });
}

// Pre-snapshot resource versions contain a generated CREATE statement or
// validator. Only infer fields when the complete original shape is recognized.
export function previousFields(item: Migration, target: Target): Field[] {
  if (item.plan) return item.plan.schema;
  const fields: Field[] = [];
  if (target === "mongodb") {
    const validator = item.validator?.$jsonSchema as {
      properties: Record<string, { bsonType: unknown }>;
    };
    for (const [key, property] of Object.entries(validator.properties)) {
      if (key === "_id") continue;
      const type =
        property.bsonType === "string"
          ? "string"
          : property.bsonType === "bool"
            ? "boolean"
            : "number";
      fields.push({ key, type });
    }
    if (isDeepStrictEqual(validator, mongoSchema(fields))) return fields;
  } else {
    const sql = item.sql!.trim().replaceAll("\r\n", "\n");
    if (
      item.label === "001_users" &&
      sql.replace(/\s+/g, " ") ===
        "CREATE TABLE IF NOT EXISTS users ( id VARCHAR(36) NOT NULL PRIMARY KEY, username VARCHAR(32) NOT NULL UNIQUE );"
    )
      return [{ key: "username", type: "string" }];
    for (const match of sql.matchAll(
      /^ {2}["`](\w+)["`] (VARCHAR\(255\)|DOUBLE PRECISION|BOOLEAN) NOT NULL/gm,
    )) {
      const type =
        match[2] === "BOOLEAN"
          ? "boolean"
          : match[2] === "DOUBLE PRECISION"
            ? "number"
            : "string";
      fields.push({ key: match[1]!, type });
    }
    if (sql === databaseDDL(fields, item.table)[target]) return fields;
  }
  throw new Error(
    "Cannot infer the original schema from custom migration " + item.label,
  );
}

export function planChange(
  target: Target,
  table: string,
  schema: Field[],
  previous?: Migration,
) {
  const before = previous ? previousFields(previous, target) : [];
  const byKey = new Map(before.map((field) => [field.key, field]));
  const plan: ResourcePlan = {
    kind: previous ? "alter" : "create",
    table,
    schema,
    up: {},
    down: {},
    review: [],
  };
  const changes: string[] = [];
  const added: Field[] = [];
  for (const field of schema) {
    const old = byKey.get(field.key);
    byKey.delete(field.key);
    if (isDeepStrictEqual(old, field)) continue;
    changes.push((old ? "~ " : "+ ") + field.key);
    if (old)
      plan.review.push("Review type or nullability change for " + field.key);
    else if (
      previous &&
      !(target === "mongodb" ? field.optional : field.nullable)
    )
      plan.review.push(
        "Populate required field " + field.key + " for existing records",
      );
    else added.push(field);
  }
  for (const key of byKey.keys()) {
    changes.push("- " + key);
    plan.review.push("Check removal or rename of " + key);
  }
  if (previous && !changes.length) return;
  if (target === "mongodb") {
    plan.up.validator = { $jsonSchema: mongoSchema(schema) };
    plan.down = previous
      ? { validator: previous.validator! }
      : { dropCollection: table };
  } else if (!previous) {
    plan.up.sql = [databaseDDL(schema, table)[target]!];
    plan.down.dropTable = table;
  } else {
    const q = target === "mysql" ? "`" : '"';
    const alter = "ALTER TABLE " + q + table + q;
    plan.up.sql = added.map(
      (f) => alter + " ADD COLUMN " + q + f.key + q + " " + columnType(f) + ";",
    );
    plan.down.sql = added
      .reverse()
      .map((f) => alter + " DROP COLUMN " + q + f.key + q + ";");
    if (plan.review.length) {
      plan.up.sql.push("-- TODO: implement the reviewed changes");
      plan.down.sql.unshift("-- TODO: reverse the reviewed changes");
    }
  }
  return { plan, changes };
}

export async function generateMigrations(
  project: Project,
  targets: string[],
  options: Options,
) {
  const summaries: string[] = [];
  const review: string[] = [];
  let orm = targets.includes("orm");
  for (const driver of ["database", "mongodb"] as const) {
    if (!targets.includes(driver)) continue;
    const mapped = resources(project, driver);
    const destinations: readonly Target[] =
      driver === "mongodb" ? ["mongodb"] : databaseDialects(options.all);
    for (const target of destinations) {
      const dir = "migrations/" + target;
      const items = catalog(project, target);
      if (
        driver === "database" &&
        !mapped.length &&
        !items.length &&
        project.settings.drivers.includes("orm")
      )
        orm = true;
      const latest = new Map(items.map((item) => [item.table, item]));
      const pending = items.find((item) => item.plan?.review.length);
      if (pending)
        throw new Error(
          "Resolve pending migration first: " +
            dir +
            "/versions/" +
            pending.label +
            ".json",
        );
      let next = items.filter((item) => /^\d{6}_/.test(item.label)).length + 1;
      for (const { table, schema } of mapped) {
        const result = planChange(target, table, schema, latest.get(table));
        if (!result) continue;
        const { plan, changes } = result;
        if (next > 999999)
          throw new Error("Resource migration version limit reached");
        const label =
          options.name ??
          (plan.kind === "create" ? "create_" : "update_") + table;
        const file =
          dir +
          "/versions/" +
          String(next++).padStart(6, "0") +
          "_" +
          label +
          ".json";
        summaries.push(target + " · " + table + "  " + changes.join(", "));
        for (const step of plan.review) review.push(file + " - " + step);
        project.create(file, JSON.stringify(plan, null, 2) + "\n");
      }
    }
  }
  function finish(manual: string[]) {
    const pending = [...review, ...manual];
    return [
      project.finish(options.dryRun),
      ...summaries,
      ...(pending.length
        ? [
            "Manual migration review required",
            ...pending,
            "Run stele migration:review to inspect pending items.",
          ]
        : []),
    ].join("\n");
  }
  if (orm) {
    if (project.read(project.ormConfigFile) !== undefined)
      return registerOrmMigrations(
        project,
        undefined,
        { ...options, summaries },
        finish,
      );
    if (targets.length === 1)
      throw new Error(
        "Missing stele-orm.config.ts. Register an ORM entity first.",
      );
    summaries.push("Skipped ORM (no stele-orm.config.ts).");
  }
  return finish([]);
}
