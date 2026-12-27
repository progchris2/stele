import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import type { Project } from "./project";
import { validateFields, type Field } from "./fields";
import { internalTable } from "./migration-internal";

type Direction = {
  sql?: string[];
  validator?: Record<string, unknown>;
  dropTable?: string;
  dropCollection?: string;
};
export type ResourcePlan = {
  kind: "create" | "alter";
  table: string;
  schema: Field[];
  up: Direction;
  down: Direction;
  review: string[];
  reviewState?: { tasks: string[]; approved: number[]; fingerprint: string };
};

export type Migration = {
  label: string;
  table: string;
  checksum: string;
  sql?: string;
  validator?: Record<string, unknown>;
  plan?: ResourcePlan;
};

function entries(project: Project, dir: string) {
  const path = project.path(dir);
  return existsSync(path)
    ? readdirSync(path)
        .filter((name) => !name.startsWith("."))
        .sort()
    : [];
}

function versions(project: Project, dir: string) {
  const seen = new Set<string>();
  return entries(project, dir + "/versions").map((file, index) => {
    const match = /^(\d{6})_([A-Za-z0-9][A-Za-z0-9_-]*)\.json$/.exec(file);
    if (!match || Number(match[1]) !== index + 1)
      throw new Error(
        "Missing, duplicate or invalid resource migration version in " +
          dir +
          ": " +
          file,
      );
    const json = read(project, dir + "/versions/" + file);
    const plan = JSON.parse(json) as ResourcePlan;
    const table: string = plan.kind
      ? plan.table
      : (/^create_([a-z][a-z0-9_]*)$/.exec(match[2]!)?.[1] ?? "");
    if (
      typeof table !== "string" ||
      !/^[a-z][a-z0-9_]{0,62}$/.test(table) ||
      internalTable(table) ||
      (plan.kind !== "alter" && seen.has(table))
    )
      throw new Error("Invalid or duplicate migration target in " + file);
    if (plan.kind !== "alter") seen.add(table);
    return { file, table, json, plan };
  });
}

// Keep direct SQL versions out of the ORM's numbered directory sequence.
export function versionResource(
  project: Project,
  driver: string,
  table: string,
  schema?: string,
) {
  const dir = "migrations/" + driver;
  const list = versions(project, dir);
  const previous = list.find((v) => v.table === table);
  // Re-registering an existing resource must not renumber legacy scripts
  // that may already be recorded in the database under their original label.
  if (
    !previous &&
    !schema &&
    project.read(dir + "/create_" + table + ".sql") !== undefined
  )
    return undefined;
  if (list.some((v) => v.plan.review?.length))
    throw new Error("Resolve pending migration first in " + dir);
  // migration:generate may have created a self-contained first version after
  // --no-migration. Re-registering must not introduce a second creation script.
  if (previous?.plan.kind === "create") return null;
  const number = String(list.length + 1).padStart(6, "0");
  if (number.length > 6)
    throw new Error("Resource migration version limit reached");
  const file = previous?.file ?? number + "_create_" + table + ".json";
  const plan = schema
    ? {
        up: {
          createCollection: table,
          validator: { $jsonSchema: JSON.parse(schema) },
        },
        down: { dropCollection: table },
      }
    : {
        up: { createTable: table, sql: "create_" + table + ".sql" },
        down: { dropTable: table },
      };
  project.create(
    dir + "/versions/" + file,
    JSON.stringify(plan, null, 2) + "\n",
    true,
  );
  return file;
}

function read(project: Project, path: string) {
  const content = project.read(path);
  if (!content?.trim()) throw new Error("Missing migration file " + path);
  return content;
}

function digest(...parts: string[]) {
  const hash = createHash("sha256");
  for (const part of parts)
    hash.update(Buffer.byteLength(part) + ":").update(part);
  return hash.digest("hex");
}

export function catalog(project: Project, driver: string): Migration[] {
  const mongo = driver === "mongodb";
  const dir = "migrations/" + driver;
  const list = versions(project, dir);
  const managed = new Set(
    list.filter((v) => v.plan.kind !== "alter").map((v) => v.table),
  );
  const result: Migration[] = [];
  function add(label: string, table: string, path: string, version?: string) {
    if (internalTable(table))
      throw new Error("Reserved migration target " + table);
    const source = read(project, path);
    const json = version ? read(project, dir + "/versions/" + version) : "";
    const plan = json ? JSON.parse(json) : undefined;
    const checksum = digest(json, source);
    if (mongo) {
      // Only read the literal validator from old generated scripts. Never
      // import application scripts when inspecting the catalog.
      const legacy =
        !version &&
        /const validator\s*=\s*\{\s*\$jsonSchema:\s*(\{[\s\S]*?\})\s*\};/.exec(
          source,
        );
      const validator = legacy
        ? { $jsonSchema: JSON.parse(legacy[1]!) }
        : plan?.up?.validator;
      if (
        !validator?.$jsonSchema ||
        (version &&
          (plan.up.createCollection !== table ||
            plan.down?.dropCollection !== table))
      )
        throw new Error("Invalid MongoDB migration " + path);
      result.push({ label, table, checksum, validator });
    } else {
      if (
        version &&
        (plan?.up?.createTable !== table ||
          plan.up.sql !== "create_" + table + ".sql" ||
          plan.down?.dropTable !== table)
      )
        throw new Error("Invalid SQL migration " + path);
      result.push({ label, table, checksum, sql: source });
    }
  }
  if (!mongo && project.read("migrations/001_users.sql") !== undefined) {
    add("001_users", "users", "migrations/001_users.sql");
    if (managed.has("users")) throw new Error("Duplicate migration for users");
  }
  for (const file of entries(project, dir)) {
    const match = (
      mongo
        ? /^create_([a-z][a-z0-9_]{0,62})\.ts$/
        : /^create_([a-z][a-z0-9_]{0,62})\.sql$/
    ).exec(file);
    if (match && !managed.has(match[1]!))
      add("legacy_create_" + match[1], match[1]!, dir + "/" + file);
  }
  const known = new Set(result.map((item) => item.table));
  if (known.size !== result.length)
    throw new Error(
      "Multiple resource migrations for the same object in " + dir,
    );
  for (const { file, table, json, plan } of list) {
    if ((plan.kind === "alter") !== known.has(table))
      throw new Error("Missing or duplicate creation for " + table);
    known.add(table);
    if (!plan.kind) {
      add(
        file.slice(0, -5),
        table,
        dir + "/create_" + table + (mongo ? ".ts" : ".sql"),
        file,
      );
      continue;
    }
    if (
      !["create", "alter"].includes(plan.kind) ||
      !Array.isArray(plan.schema) ||
      !Array.isArray(plan.review) ||
      plan.review.some((task) => typeof task !== "string" || !task.trim()) ||
      (plan.reviewState !== undefined && !plan.review.length) ||
      !plan.up ||
      !plan.down
    )
      throw new Error("Invalid migration plan " + file);
    validateFields(plan.schema.map((f) => [f.key, f.type]));
    const item: Migration = {
      label: file.slice(0, -5),
      table,
      checksum: digest(json),
      plan,
    };
    if (mongo) {
      if (
        !plan.up.validator?.$jsonSchema ||
        (plan.kind === "alter"
          ? !plan.down.validator?.$jsonSchema
          : plan.down.dropCollection !== table)
      )
        throw new Error("Invalid MongoDB migration " + file);
      item.validator = plan.up.validator;
    } else {
      if (
        !Array.isArray(plan.up.sql) ||
        (plan.kind === "alter"
          ? !Array.isArray(plan.down.sql)
          : plan.down.dropTable !== table || plan.up.sql.length !== 1)
      )
        throw new Error("Invalid SQL migration " + file);
      if (plan.kind === "create") item.sql = plan.up.sql[0]!;
    }
    result.push(item);
  }
  return result;
}
