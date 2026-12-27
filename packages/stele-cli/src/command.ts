import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { dirname, join } from "node:path";
import manifest from "../package.json";
import {
  add,
  aliases,
  component,
  isOfficial,
  list,
  ormEntity,
  render,
} from "./templates";

async function help() {
  const { migrationHelp } = await import("stele-migrations");
  return [
    "stele generate <template> <Name> [--register] [--dry-run]",
    "stele co OrderItem --register --dry-run",
    'stele res Product --fields "name:string,price:number,active:boolean" --register',
    "stele generate resource <Name> [--fields <list> | --schema <file.json>] [--persistence <driver>] [--register [--no-migration | --all-dialects]] [--dry-run]",
    "Registering a resource generates migrations offline. Review and apply them separately.",
    "Use --all-dialects to generate SQL for SQLite, PostgreSQL and MySQL.",
    ...migrationHelp,
    "stele template list",
    "stele template add <official-template> [--dry-run]",
    "",
    ...Object.entries(aliases).map(([key, kind]) => "  " + key + "  " + kind),
    "",
    "Use stele.config.ts to select an architecture, persistence and local templates.",
    "Only --register edits existing registrations. No component is overwritten.",
    "Official guards deny requests until you implement allows().",
  ].join("\n");
}

// Package managers may link either "stele" binary, including the transitive
// CLI when only Core was requested. Read metadata without importing the app.
function commandVersion(coreVersion?: string): string {
  const file = join(process.cwd(), "package.json");
  try {
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    const declares = (name: string) =>
      [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "peerDependencies",
      ].some((key) => typeof pkg[key]?.[name] === "string");
    if (declares(manifest.name)) return manifest.version;
    if (!coreVersion && declares("stele-core")) {
      const entry = createRequire(file).resolve("stele-core");
      const core = JSON.parse(
        readFileSync(join(dirname(entry), "package.json"), "utf8"),
      );
      if (core.name === "stele-core" && typeof core.version === "string")
        return core.version;
    }
  } catch {
    // Outside a project the invoking binary determines the version.
  }
  return coreVersion ?? manifest.version;
}

export async function run(args: string[], coreVersion?: string) {
  if (
    !args.length ||
    (args.length === 1 && ["--help", "-h"].includes(args[0]!))
  )
    return help();
  if (args.length === 1 && ["--version", "-v"].includes(args[0]!))
    return commandVersion(coreVersion);
  if (args[0]?.startsWith("migration:")) {
    const { migrationCommand } = await import("stele-migrations");
    return migrationCommand(args);
  }
  const { values, positionals, tokens } = parseArgs({
    args,
    tokens: true,
    allowPositionals: true,
    options: {
      register: { type: "boolean" },
      "dry-run": { type: "boolean" },
      fields: { type: "string" },
      schema: { type: "string" },
      persistence: { type: "string" },
      "no-migration": { type: "boolean" },
      "all-dialects": { type: "boolean" },
    },
  });
  const [command, first, second] = positionals;
  const dry = !!values["dry-run"];
  const seen = new Set<string>();
  for (const token of tokens)
    if (token.kind === "option") {
      if (seen.has(token.name))
        throw new Error("Repeated option --" + token.name);
      seen.add(token.name);
    }
  const long = command === "generate" || command === "g";
  const resource = command === "res" || (long && first === "resource");
  if (
    (values["all-dialects"] || values["no-migration"]) &&
    (!resource || !values.register)
  )
    throw new Error(
      "--all-dialects and --no-migration require resource --register",
    );
  if (values["all-dialects"] && values["no-migration"])
    throw new Error("Use either --all-dialects or --no-migration");
  if (
    !resource &&
    ["fields", "schema", "persistence"].some((key) => seen.has(key))
  )
    throw new Error("--fields, --schema and --persistence require a resource");
  const { names, Project } = await import("stele-migrations/project");
  const project = await Project.open(process.cwd());
  if (command === "template" && !values.register) {
    if (first === "list" && positionals.length === 2 && !dry)
      return "res  resource\n" + list(project);
    if (first === "add" && second && positionals.length === 3) {
      if (second === "resource") {
        const { addResourceTemplates } = await import("./resource");
        addResourceTemplates(project);
      } else add(project, second);
      return project.finish(dry);
    }
    throw new Error(await help());
  }
  const kind = long
    ? first
    : resource
      ? "resource"
      : command && Object.hasOwn(aliases, command)
        ? aliases[command as keyof typeof aliases]
        : undefined;
  const input = long ? second : first;
  if (!kind || !input || positionals.length !== (long ? 3 : 2))
    throw new Error(await help());
  const n = names(input);
  if (resource) {
    const { generateResource } = await import("./resource");
    return generateResource(project, n, values);
  }
  const item = component(project, kind, n);
  project.create(item.file, item.content, !!values.register);
  if (kind === "repository" && project.settings.persistence === "orm") {
    const file = dirname(item.file) + "/entities/" + n.name + "Entity.ts";
    if (project.read(file) === undefined)
      project.create(file, render(ormEntity, n));
  }
  if (values.register) {
    if (!isOfficial(kind) || kind === "entity")
      throw new Error("No automatic registration for " + kind);
    const { register } = await import("./register");
    register(project, kind, n, item);
  }
  const output = project.finish(dry);
  if (kind === "guard" && values.register)
    return (
      output +
      "\nCheck allows() before serving traffic. The official guard denies requests by default."
    );
  if (kind === "repository" && project.settings.persistence === "orm")
    return (
      output +
      "\nReview the ORM entity and generate a migration before using this table."
    );
  return output;
}
