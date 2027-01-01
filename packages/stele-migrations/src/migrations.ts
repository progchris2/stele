import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { basename, isAbsolute, join, relative } from "node:path";
import type { Project } from "./project";
import { Source } from "./source";
import { from } from "./naming";

const dialects = ["sqlite", "postgres", "mysql"] as const;
export type Dialect = (typeof dialects)[number];

export function migrationTargets(
  project: Project,
  persistence: string | undefined,
  all: boolean,
) {
  const { drivers } = project.settings;
  const target =
    persistence ??
    process.env.PERSISTENCE_DRIVER ??
    project.settings.persistence;
  const targets = all ? [...drivers] : target === "memory" ? [] : [target];
  for (const driver of targets)
    if (!drivers.some((d) => d === driver))
      throw new Error(
        "Persistence driver not configured in stele.config.ts: " + driver,
      );
  return { target, targets };
}

export function databaseDialects(all: boolean): readonly Dialect[] {
  if (all) return dialects;
  const url = process.env.DATABASE_URL ?? "sqlite://./app.sqlite";
  if (url === ":memory:" || url.startsWith("sqlite://")) return ["sqlite"];
  if (/^postgres(?:ql)?:\/\//.test(url)) return ["postgres"];
  if (url.startsWith("mysql://")) return ["mysql"];
  throw new Error("Expected a SQLite, PostgreSQL or MySQL DATABASE_URL");
}

// Keep stele-orm optional. Load the same package and entity classes as the
// application's migration CLI, including any project-specific entity template.
type Config = { entities: unknown[]; directory: string; dialect: Dialect };
type Files = { ormConfig: string; ormEntity: string };
export type Snapshot = {
  tables: {
    name: string;
    columns: {
      name: string;
      type: string;
      nullable: boolean;
      primary: boolean;
      unique: boolean;
      autoIncrement: boolean;
      default?: unknown;
      references?: { table: string; column: string };
      length?: number;
      index?: string;
    }[];
  }[];
};
type WriteMigration = (
  options: Config & { name: string },
) => Promise<{ path: string; manual: string[]; schema: Snapshot } | undefined>;

async function loadConfig(project: Project, files: Files) {
  // Project.open already imported the root config. Preview under a fresh
  // sibling URL to avoid reusing its cached list of entities.
  const configPath = project.path(
    ".stele-preview-" + crypto.randomUUID() + ".ts",
  );
  const entityPath = project.path(files.ormEntity);
  const config = new Source(project, files.ormConfig).resolveImport(
    from(files.ormConfig, files.ormEntity),
    entityPath,
  );
  const entity = project.read(files.ormEntity)!;
  // Bun resolves the other imports relative to the real source files. Neither
  // the config nor its new entity needs to be written for a preview.
  Bun.plugin({
    name: "stele-resource",
    setup(builder) {
      builder.module(entityPath, () => ({ contents: entity, loader: "ts" }));
      builder.module(configPath, () => ({ contents: config, loader: "ts" }));
    },
  });
  return importOrmConfig(project, files.ormConfig, configPath);
}

export async function readOrmConfig(
  project: Project,
  file = project.ormConfigFile,
) {
  return importOrmConfig(project, file, project.path(file));
}

async function importOrmConfig(
  project: Project,
  file: string,
  configPath: string,
) {
  const exported = (await import(configPath)).default;
  const value: Config = file === "stele.config.ts" ? exported.orm : exported;
  if (
    !value ||
    !Array.isArray(value.entities) ||
    typeof value.directory !== "string" ||
    !value.directory.trim() ||
    !dialects.includes(value.dialect)
  )
    throw new Error("Invalid migration configuration in " + file);
  const directory = isAbsolute(value.directory)
    ? relative(project.root, value.directory)
    : value.directory;
  return {
    ...value,
    directory: relative(project.root, project.path(directory)),
  };
}

function mirrorHistory(project: Project, dir: string, destination: string) {
  const path = project.path(dir);
  if (!existsSync(path)) return;
  const history = readdirSync(path)
    .filter((name) => /^\d/.test(name))
    .sort();
  const last = history.at(-1);
  if (!last) return;
  const source = dir + "/" + last;
  if (project.read(source + "/schema.pending.json") !== undefined)
    throw new Error("Resolve pending migration first: " + source);
  const schema = project.read(source + "/schema.json");
  if (!schema) throw new Error("Missing schema.json in " + source);
  for (const version of history)
    mkdirSync(join(destination, version), { recursive: true });
  writeFileSync(join(destination, last, "schema.json"), schema);
  return JSON.parse(schema) as Snapshot;
}

export function schemaChanges(
  previous: Snapshot | undefined,
  current: Snapshot,
) {
  const before = new Map(previous?.tables.map((t) => [t.name, t]));
  const after = new Map(current.tables.map((t) => [t.name, t]));
  const names = [...new Set([...before.keys(), ...after.keys()])].filter(
    (name) => !isDeepStrictEqual(before.get(name), after.get(name)),
  );
  const table = names[0]!;
  const operation = !before.has(table)
    ? "create"
    : !after.has(table)
      ? "remove"
      : "update";
  const summary = names.map((name) => {
    const old = new Map(before.get(name)?.columns.map((c) => [c.name, c]));
    const now = new Map(after.get(name)?.columns.map((c) => [c.name, c]));
    const fields = [...new Set([...old.keys(), ...now.keys()])].filter(
      (k) => !isDeepStrictEqual(old.get(k), now.get(k)),
    );
    return (
      name +
      "  " +
      fields
        .map((k) => (!old.has(k) ? "+ " : !now.has(k) ? "- " : "~ ") + k)
        .join(", ")
    );
  });
  return {
    name: names.length === 1 ? operation + "_" + table : "update_schema",
    summary,
  };
}

export async function registerOrmMigrations(
  project: Project,
  files: Files | undefined,
  {
    name,
    all,
    dryRun,
    summaries,
  }: {
    name: string | undefined;
    all: boolean;
    dryRun: boolean;
    summaries?: string[];
  },
  finish: (manual: string[]) => string,
) {
  const require = createRequire(project.path("package.json"));
  let writeMigration: WriteMigration;
  try {
    writeMigration = require("stele-orm").writeMigration;
  } catch (error) {
    throw new Error(
      "Cannot load stele-orm from the project. Install its dependencies.",
      { cause: error },
    );
  }
  const config = files
    ? await loadConfig(project, files)
    : await readOrmConfig(project);
  // The public ORM writer consumes the version names and the last snapshot.
  // Mirror just those inputs outside the app so every dialect can succeed or
  // fail together, without publishing anything until the whole plan is ready.
  const scratch = mkdtempSync(join(tmpdir(), "stele-migrations-"));
  const locks: string[] = [];
  const manual: string[] = [];
  try {
    for (const dialect of all ? dialects : [config.dialect]) {
      const dir = config.directory + "/" + dialect;
      const lock = project.path(dir + "/.generating");
      if (existsSync(lock))
        throw new Error("Migration generation in progress in " + dir);
      if (!dryRun) {
        mkdirSync(project.path(dir), { recursive: true });
        mkdirSync(lock);
        locks.push(lock);
      }
      const previous = mirrorHistory(project, dir, join(scratch, dialect));
      const result = await writeMigration({
        name: name ?? "schema",
        dialect,
        entities: config.entities,
        directory: scratch,
      });
      if (!result) continue;
      const diff = schemaChanges(previous, result.schema);
      const label = basename(result.path).slice(0, 7) + (name ?? diff.name);
      const target = dir + "/" + label;
      summaries?.push(
        ...diff.summary.map((line) => "orm · " + dialect + " · " + line),
      );
      for (const step of result.manual) manual.push(target + " - " + step);
      const schema = result.manual.length
        ? "schema.pending.json"
        : "schema.json";
      for (const file of ["up.sql", "down.sql", schema])
        project.create(
          target + "/" + file,
          readFileSync(join(result.path, file), "utf8"),
        );
    }
    return finish(manual);
  } finally {
    for (const lock of locks.reverse()) rmdirSync(lock);
    rmSync(scratch, { recursive: true, force: true });
  }
}
