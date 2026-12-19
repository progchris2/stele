import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { migrationVersions, type OrmConfig } from "./migration-files";
import { validateSchema } from "./migration-schema";

export interface Script {
  version: number;
  name: string;
  label: string;
  up: string;
  down: string;
  checksum: string;
  review: boolean;
}

export interface RecordRow {
  version: number;
  name: string;
  checksum: string;
  applied_at: string;
  state: string;
}

// Preflight trusted, reviewed scripts. Let the SQL engine parse the original file.
function incomplete(sql: string, label: string) {
  let marker = false;
  const code = sql.replace(
    /--[^\n]*|\/\*[\s\S]*?\*\/|\$(\w*)\$[\s\S]*?\$\1\$|\bE'(?:\\.|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`/gi,
    (token) => {
      if (/^--\s*(?:INCOMPLETE\b|TODO\b)/i.test(token)) marker = true;
      return token.startsWith("--") || token.startsWith("/*") ? " " : "?";
    },
  );
  if (
    /(?:^|;)\s*(?:BEGIN|COMMIT|ROLLBACK|END|START\s+TRANSACTION|SET\s+AUTOCOMMIT)\b/i.test(
      code,
    )
  )
    throw new Error("Remove transaction control from migration " + label);
  return marker || !code.replaceAll(";", "").trim();
}

/** Capture once. The bytes checked against history are the ones executed. */
export async function readScripts({
  directory,
  dialect,
}: OrmConfig): Promise<Script[]> {
  const root = join(directory, dialect);
  const versions = await migrationVersions(root);
  const scripts: Script[] = [];
  for (const label of versions) {
    const folder = join(root, label);
    const files = await readdir(folder);
    const pending = files.includes("schema.pending.json");
    const filename = pending ? "schema.pending.json" : "schema.json";
    const buffers = await Promise.all(
      ["up.sql", "down.sql", filename].map((file) =>
        readFile(join(folder, file)),
      ),
    );
    const hash = createHash("sha256");
    for (const buffer of buffers)
      hash.update(String(buffer.length) + ":").update(buffer);
    const [up, down, json] = buffers.map((buffer) =>
      new TextDecoder("utf-8", { fatal: true }).decode(buffer),
    ) as [string, string, string];
    const schema: unknown = JSON.parse(json);
    validateSchema(schema, dialect);
    scripts.push({
      version: Number(label.slice(0, 6)),
      name: label.slice(7),
      label,
      up,
      down,
      checksum: hash.digest("hex"),
      review: pending || incomplete(up, label) || incomplete(down, label),
    });
  }
  return scripts;
}

// The database must contain exactly a prefix of the local versions.
export function checkHistory(
  scripts: readonly Script[],
  rows: readonly RecordRow[],
) {
  for (const [index, row] of rows.entries()) {
    if (row.state !== "applied" || !row.applied_at)
      throw new Error(
        `Interrupted migration ${row.version} (${row.state}). Inspect the database and reconcile stele_migrations before retrying.`,
      );
    const local = scripts[index];
    if (!local || row.version !== local.version || row.name !== local.name)
      throw new Error(
        "Missing or out-of-order migration for applied version " + row.version,
      );
    if (row.checksum !== local.checksum || local.review)
      throw new Error(
        "Modified migration " +
          local.label +
          ". Restore the original reviewed files.",
      );
  }
}
