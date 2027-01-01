import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { type OrmConfig, writeMigration } from "./migration-files";
import { checkDialect } from "./migration-schema";
import { runMigrations } from "./migration-runner";

const help = `stele-orm [--config file] <command>

  migration:generate <name>   Generate SQL and a schema snapshot offline
  migration:status            Verify history and list local versions
  migration:up [--steps N]    Apply all pending versions or at most N
  migration:down --yes [--steps N]
                              Revert one version or at most N. Can delete data.

Set DATABASE_URL for status, up and down.`;

async function loadConfig(file?: string): Promise<OrmConfig> {
  const auto = file === undefined;
  file ??= existsSync("stele.config.ts")
    ? "stele.config.ts"
    : "stele-orm.config.ts";
  const path = resolve(file);
  const exported = (await import(pathToFileURL(path).href)).default;
  if (auto && file === "stele.config.ts" && exported?.orm === undefined)
    return loadConfig("stele-orm.config.ts");
  const config: OrmConfig =
    exported?.orm === undefined ? exported : exported.orm;
  if (
    !config ||
    !Array.isArray(config.entities) ||
    typeof config.directory !== "string" ||
    !config.directory.trim()
  )
    throw new Error(
      "Export a default OrmConfig with dialect, directory and entities from " +
        file,
    );
  checkDialect(config.dialect);
  return { ...config, directory: resolve(dirname(path), config.directory) };
}

export async function runCli(args: string[]): Promise<string[]> {
  const { values, positionals, tokens } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    options: {
      config: { type: "string" },
      steps: { type: "string" },
      yes: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || !args.length) return [help];
  const seen = new Set<string>();
  for (const token of tokens)
    if (token.kind === "option") {
      if (seen.has(token.name))
        throw new Error("Repeated option --" + token.name);
      seen.add(token.name);
    }
  const [command, name] = positionals;
  const generate = command === "migration:generate";
  const up = command === "migration:up";
  const down = command === "migration:down";
  if (
    (!generate && !up && !down && command !== "migration:status") ||
    positionals.length !== (generate ? 2 : 1)
  )
    throw new Error(help);
  if (values.yes && !down)
    throw new Error("--yes is only valid for migration:down");
  if (down && !values.yes)
    throw new Error(
      "Reverting can delete data. Pass --yes to confirm migration:down.",
    );
  const steps = values.steps === undefined ? undefined : Number(values.steps);
  if (
    values.steps !== undefined &&
    (!(up || down) ||
      !/^[1-9][0-9]*$/.test(values.steps) ||
      !Number.isSafeInteger(steps))
  )
    throw new Error(
      "--steps requires a positive integer for migration:up or migration:down",
    );
  const config = await loadConfig(values.config);
  if (generate) {
    const migration = await writeMigration({ ...config, name: name! });
    if (!migration) return ["No changes."];
    return [
      "Generated " + migration.path,
      ...migration.manual.map((message) => "  - " + message),
    ];
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Set DATABASE_URL for " + command);
  return runMigrations(
    config,
    url,
    up ? "up" : down ? "down" : "status",
    steps,
  );
}
