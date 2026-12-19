import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { checkDialect } from "./migration-schema";
import {
  generateMigration,
  type MigrationOptions,
  type MigrationPlan,
} from "./migration";

export interface MigrationFileOptions extends Omit<
  MigrationOptions,
  "previous"
> {
  readonly directory: string;
  readonly name: string;
}
export type OrmConfig = Omit<MigrationFileOptions, "name">;

export async function migrationVersions(root: string) {
  const entries = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const versions = entries.filter((file) => /^\d/.test(file)).sort();
  for (const [index, entry] of versions.entries()) {
    if (
      !/^\d{6}_[A-Za-z0-9][A-Za-z0-9_-]*$/.test(entry) ||
      Number(entry.slice(0, 6)) !== index + 1
    )
      throw new Error(
        "Missing, invalid or duplicate migration version: " + entry,
      );
  }
  return versions;
}

function render(plan: MigrationPlan, direction: "up" | "down") {
  const lines = ["-- Review before applying to " + plan.schema.dialect + "."];
  if (direction === "down" && plan.down.length)
    lines.push("-- Reverting additions removes their stored data.");
  if (plan.manual.length) {
    lines.push(
      "-- INCOMPLETE. Supply the manual steps before using either direction.",
    );
    for (const task of plan.manual) lines.push("-- TODO " + task);
  }
  return lines.join("\n") + "\n\n" + plan[direction].join("\n\n") + "\n";
}

/** Write a new numbered directory atomically. Never replace a reviewed migration. */
export async function writeMigration({
  directory,
  name,
  dialect,
  entities,
}: MigrationFileOptions) {
  checkDialect(dialect);
  if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name))
    throw new TypeError("Invalid migration name");
  const root = join(directory, dialect);
  await mkdir(root, { recursive: true });
  // A concurrent writer must not generate from the same previous version.
  const staging = join(root, ".generating");
  await mkdir(staging);
  let published = false;
  try {
    const versions = await migrationVersions(root);
    const last = versions.at(-1);
    let previous: unknown;
    if (last) {
      const files = await readdir(join(root, last));
      if (files.includes("schema.pending.json"))
        throw new Error("Resolve pending migration first: " + last);
      previous = JSON.parse(
        await readFile(join(root, last, "schema.json"), "utf8"),
      );
    }
    const plan = generateMigration({ entities, dialect, previous });
    if (!plan.up.length && !plan.manual.length) return undefined;
    const version = String(versions.length + 1).padStart(6, "0");
    if (version.length > 6)
      throw new RangeError("Migration version limit reached");
    const path = join(root, version + "_" + name);
    await writeFile(join(staging, "up.sql"), render(plan, "up"));
    await writeFile(join(staging, "down.sql"), render(plan, "down"));
    const filename = plan.manual.length ? "schema.pending.json" : "schema.json";
    await writeFile(
      join(staging, filename),
      JSON.stringify(plan.schema, null, 2) + "\n",
    );
    await rename(staging, path);
    published = true;
    return { ...plan, path };
  } finally {
    if (!published) await rm(staging, { recursive: true, force: true });
  }
}
