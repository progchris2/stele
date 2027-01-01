import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { existsSync, readdirSync } from "node:fs";
import type { Project } from "./project";
import { readOrmConfig, type Snapshot } from "./migrations";
import { nonempty, sqlSession } from "./migration-sql";
import { type Operation, protectData } from "./migration-history";

// Use the project's installed binary, including on releases that only export
// generation APIs. The ORM remains responsible for checksums and SQL execution.
async function invoke(
  project: Project,
  url: string,
  action: string,
  steps?: number,
) {
  const require = createRequire(project.path("package.json"));
  const root = resolve(dirname(require.resolve("stele-orm")), "..");
  const bin = resolve(root, require(root + "/package.json").bin["stele-orm"]);
  const args = [
    process.execPath,
    bin,
    "migration:" + action,
    "--config",
    project.settings.orm
      ? resolve(import.meta.dir, "orm-cli-config.ts")
      : project.ormConfigFile,
  ];
  if (steps !== undefined) args.push("--steps", String(steps));
  if (action === "down") args.push("--yes");
  const proc = Bun.spawn(args, {
    cwd: project.root,
    env: { ...process.env, DATABASE_URL: url },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) throw new Error(err.trim() || "ORM migration failed");
  return out.trim().split(/\r?\n/);
}

// Accept generated inverses and exact column rename pairs. Leave arbitrary
// DDL to explicit review with the native ORM tool.
function rollbackTargets(project: Project, path: string) {
  const up = project.read(path + "/up.sql")!;
  const down = project.read(path + "/down.sql")!;
  const tables = new Set<string>();
  const created = new Set(
    [...up.matchAll(/^CREATE TABLE ["`](\w+)["`] \($/gm)].map((m) => m[1]),
  );
  for (const line of down.split(/\r?\n/).map((s) => s.trim())) {
    if (!line || line.startsWith("--")) continue;
    const rename =
      /^ALTER TABLE (["`])(\w+)\1 RENAME COLUMN \1(\w+)\1 TO \1(\w+)\1;$/.exec(
        line,
      );
    if (rename) {
      const [, q, table, current, previous] = rename;
      const reverse =
        "ALTER TABLE " +
        q +
        table +
        q +
        " RENAME COLUMN " +
        q +
        previous +
        q +
        " TO " +
        q +
        current +
        q +
        ";";
      const schema: Snapshot = JSON.parse(project.read(path + "/schema.json")!);
      if (
        up.split(/\r?\n/).some((s) => s.trim() === reverse) &&
        schema.tables.some(
          (t) =>
            t.name === table &&
            t.columns.some((c) => c.name === current) &&
            !t.columns.some((c) => c.name === previous),
        )
      )
        continue;
    }
    const drop = /^DROP TABLE ["`](\w+)["`];$/.exec(line);
    if (drop && created.has(drop[1])) {
      tables.add(drop[1]!);
      continue;
    }
    const column =
      /^ALTER TABLE ["`](\w+)["`] DROP COLUMN ["`](\w+)["`];$/.exec(line);
    if (
      column &&
      up.includes(
        line.slice(0, line.indexOf(" DROP")) +
          " ADD COLUMN " +
          line.split(" COLUMN ")[1]!.slice(0, -1) +
          " ",
      )
    ) {
      tables.add(column[1]!);
      continue;
    }
    if (
      /^(?:DROP INDEX ["`]\w+["`](?: ON ["`]\w+["`])?|CREATE INDEX ["`]\w+["`] ON ["`]\w+["`] \(["`]\w+["`]\));$/.test(
        line,
      )
    )
      continue;
    throw new Error(
      "Cannot verify ownership for " +
        path +
        ". Review this custom rollback with stele-orm.",
    );
  }
  return tables;
}

export async function runOrm(project: Project, url: string, op: Operation) {
  if (project.read(project.ormConfigFile) === undefined)
    throw new Error(
      "Missing stele-orm.config.ts. Register an ORM entity first.",
    );
  const { directory, dialect } = await readOrmConfig(project);
  const dir = directory + "/" + dialect;
  const root = project.path(dir);
  if (existsSync(root)) {
    for (const entry of readdirSync(root).filter((name) => /^\d/.test(name)))
      for (const file of [
        "up.sql",
        "down.sql",
        "schema.json",
        "schema.pending.json",
      ])
        project.path(dir + "/" + entry + "/" + file);
  }
  const lines = await invoke(project, url, "status");
  if (op.action === "status") return lines;
  const versions = lines
    .map((line) =>
      /^(applied|pending|review)\s+(\d{6}_[A-Za-z0-9_-]+)/.exec(line),
    )
    .filter((m) => m !== null);
  const up = op.action === "up";
  const selected = up
    ? versions.filter((m) => m[1] !== "applied").slice(0, op.steps)
    : versions
        .filter((m) => m[1] === "applied")
        .reverse()
        .slice(0, op.steps ?? 1);
  if (!selected.length)
    return [up ? "Already up to date." : "No applied migrations."];
  const output: string[] = [];
  for (const match of selected) {
    if (match[1] === "review")
      throw new Error("Complete the manual review for " + match[2]);
    output.push((up ? "Would apply " : "Would revert ") + match[2]);
  }
  if (!up) {
    const targets = selected.flatMap((m) => [
      ...rollbackTargets(project, dir + "/" + m[2]),
    ]);
    if (targets.length && !op.allowDataLoss)
      await sqlSession(url, dialect, false, async (query) => {
        if (!query) throw new Error("Missing SQL database");
        for (const table of targets)
          if (await nonempty(query, dialect, table)) {
            if (!op.dryRun) throw protectData(table);
            output.push(
              "Blocked nonempty " + table + " (requires --allow-data-loss)",
            );
          }
        return [];
      });
  }
  return op.dryRun ? output : invoke(project, url, op.action, op.steps);
}
