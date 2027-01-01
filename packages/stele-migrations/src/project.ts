import {
  lstatSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  realpathSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig, type SteleConfig } from "./config";

type Change = { before: string | undefined; after: string | undefined };
export type Settings = Required<Omit<SteleConfig, "orm">> &
  Pick<SteleConfig, "orm">;

// Text transactions must round-trip every byte, including an initial BOM.
// Never silently replace malformed UTF-8 before hashing or moving a file.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Normalize every input and output relative to the application, including template
// directories. Do not follow links even if the final file does not exist yet.
export class Project {
  private readonly changes = new Map<string, Change>();

  constructor(
    readonly root: string,
    readonly settings: Settings,
  ) {}

  get ormConfigFile() {
    return this.settings.orm ? "stele.config.ts" : "stele-orm.config.ts";
  }

  static async open(cwd: string) {
    const root = realpathSync(cwd);
    const defaults: Settings = {
      architecture: "base",
      persistence: "memory",
      drivers: [],
      mappings: [],
      simulation: {},
      templates: ".stele/templates",
    };
    const project = new Project(root, defaults);
    const file = project.path("stele.config.ts");
    if (lstatSync(file, { throwIfNoEntry: false })) {
      const config = defineConfig(
        (await import(pathToFileURL(file).href)).default,
      );
      if (config.orm) defaults.orm = config.orm;
      defaults.architecture = config.architecture ?? defaults.architecture;
      defaults.persistence =
        config.persistence ??
        config.drivers?.[0] ??
        (config.orm ? "orm" : defaults.persistence);
      defaults.drivers = config.drivers ?? [];
      defaults.templates = config.templates ?? defaults.templates;
      defaults.mappings = config.mappings ?? [];
      defaults.simulation = config.simulation ?? {};
      if (defaults.simulation.fixtures)
        project.path(defaults.simulation.fixtures);
    } else {
      if (
        !lstatSync(project.path("src/Application.ts"), {
          throwIfNoEntry: false,
        })
      )
        throw new Error(
          "Run stele from a project containing stele.config.ts or src/Application.ts",
        );
      if (
        lstatSync(project.path("src/bootstrap/providers.ts"), {
          throwIfNoEntry: false,
        })
      )
        defaults.architecture = "hexagonal";
      else if (
        lstatSync(project.path("src/modules"), { throwIfNoEntry: false })
      )
        defaults.architecture = "module";
    }
    if (!defaults.drivers.length && defaults.persistence !== "memory") {
      // Older hexagonal templates published the explicit selection in this file.
      const source =
        defaults.architecture === "hexagonal"
          ? project.read("src/bootstrap/persistence.ts")
          : undefined;
      const declared = source?.match(
        /export const drivers[^=]*=\s*(\[[^\]]*\])/,
      );
      defaults.drivers = declared
        ? defineConfig({
            drivers: JSON.parse(declared[1]!),
            persistence: defaults.persistence,
          }).drivers!
        : [defaults.persistence];
      if (!declared) {
        const { dependencies = {} } = JSON.parse(
          project.read("package.json") ?? "{}",
        );
        const selected = new Set(defaults.drivers);
        if (dependencies["stele-mongodb"]) selected.add("mongodb");
        if (dependencies["stele-orm"]) selected.add("orm");
        else if (dependencies["stele-database"]) selected.add("database");
        defaults.drivers = [...selected];
      }
    }
    for (const mapping of defaults.mappings) {
      project.path(mapping.source);
      for (const driver of mapping.drivers)
        if (!defaults.drivers.includes(driver))
          throw new Error(
            "Mapping driver not configured in stele.config.ts: " + driver,
          );
    }
    defaults.templates = relative(root, project.path(defaults.templates))
      .split(sep)
      .join("/");
    return project;
  }

  path(file: string) {
    if (
      !file ||
      file.includes("\0") ||
      file.startsWith("/") ||
      file.includes("\\") ||
      file.split("/").includes("..")
    )
      throw new Error("Invalid project path " + file);
    const dest = resolve(this.root, file);
    if (!dest.startsWith(this.root + sep))
      throw new Error("Invalid project path " + file);
    let next = this.root;
    for (const segment of relative(this.root, dest).split(sep)) {
      next = join(next, segment);
      const stat = lstatSync(next, { throwIfNoEntry: false });
      if (!stat) break;
      if (
        stat.isSymbolicLink() ||
        (!stat.isDirectory() && (!stat.isFile() || stat.nlink > 1))
      )
        throw new Error("Unsafe project path " + next);
    }
    return dest;
  }

  private original(file: string) {
    const path = this.path(file);
    return lstatSync(path, { throwIfNoEntry: false })
      ? utf8.decode(readFileSync(path))
      : undefined;
  }

  read(file: string) {
    const change = this.changes.get(file);
    return change ? change.after : this.original(file);
  }

  remove(file: string, before: string) {
    this.changes.set(file, { before, after: undefined });
  }

  create(file: string, content: string, reuse = false) {
    const existing = this.read(file);
    if (reuse && existing === content) return;
    if (existing !== undefined) throw new Error("File already exists: " + file);
    this.changes.set(file, { before: undefined, after: content });
  }

  edit(file: string, before: string, after: string) {
    if (before === after) return;
    const pending = this.changes.get(file);
    if (pending) pending.after = after;
    else this.changes.set(file, { before, after });
  }

  // The cleanup journal uses the same publication order as normal changes.
  publication() {
    return [...this.changes].sort(
      ([, a], [, b]) =>
        Number(a.after === undefined) - Number(b.after === undefined),
    );
  }

  // Plan the entire operation before writing. Publish edited sources by rename
  // and restore previous files if a later operation fails.
  finish(dryRun: boolean) {
    const summary: string[] = [];
    const applied: string[] = [];
    try {
      // Write the destinations, receipts and reports before removing any
      // originals. A failed write must not require recreating deleted data.
      for (const [file, { before, after }] of this.publication()) {
        summary.push(
          (after === undefined
            ? "remove "
            : before === undefined
              ? "create "
              : "update ") + file,
        );
        if (dryRun) {
          // Show additions without printing unrelated application settings.
          const previous = new Set(before?.split(/\r?\n/));
          for (const line of after?.split(/\r?\n/) ?? [])
            if (line.trim() && !previous.has(line)) summary.push("+ " + line);
          continue;
        }
        const path = this.path(file);
        if (this.original(file) !== before)
          throw new Error("File changed during generation: " + file);
        if (after === undefined) unlinkSync(path);
        else if (before === undefined) {
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, after, { flag: "wx" });
        } else {
          const temp = path + "." + crypto.randomUUID() + ".tmp";
          writeFileSync(temp, after, {
            flag: "wx",
            mode: lstatSync(path).mode,
          });
          try {
            renameSync(temp, path);
          } catch (error) {
            unlinkSync(temp);
            throw error;
          }
        }
        applied.push(file);
      }
    } catch (error) {
      for (const file of applied.reverse()) {
        const { before, after } = this.changes.get(file)!;
        if (this.original(file) !== after) continue;
        if (before === undefined) unlinkSync(this.path(file));
        else writeFileSync(this.path(file), before);
      }
      throw error;
    }
    return (dryRun ? "Dry run\n" : "") + (summary.join("\n") || "No changes");
  }
}
