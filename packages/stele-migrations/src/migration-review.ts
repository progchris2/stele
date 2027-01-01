import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { mongoSchema } from "./fields";
import {
  catalog,
  type Migration,
  type ResourcePlan,
} from "./migration-catalog";
import { planChange, previousFields } from "./migration-generate";
import {
  checkTransition,
  ormShape,
  resourceShape,
} from "./migration-review-sql";
import { validateSql } from "./migration-sql";
import {
  databaseDialects,
  readOrmConfig,
  schemaChanges,
  type Dialect,
  type Snapshot,
} from "./migrations";
import type { Project } from "./project";
import {
  scheduleCoordinator,
  type CleanupStore,
} from "./migration-schedule-coordinator";
import {
  CleanupJournal,
  pendingCleanup,
  guardCleanup,
} from "./migration-cleanup-journal";
import { conflict } from "./migration-cleanup-files";
import { cleanupLines } from "./migration-cleanup";
import { simulateMigration, type SimulationTarget } from "./migration-simulate";
import type { SampleOptions } from "./migration-sample";
import { MigrationReport } from "./migration-report";
import type { CompareOptions } from "./migration-compare";
import {
  BaselineUpdate,
  type UpdateOptions,
} from "./migration-baseline-update";
import type { Ask } from "./migration-baseline-history";
import { identity } from "./migration-baseline";
import {
  runMaintenance,
  maintenanceLines,
  type MaintenanceOptions,
  type MaintenanceRequest,
} from "./migration-baseline-maintenance";
import {
  baselineTable,
  listBaselines,
  type ListOptions,
} from "./migration-baseline-list";

type Options = {
  idempotencyKey: string | undefined;
  version: string | undefined;
  approve: boolean;
  simulate: boolean;
  sample: SampleOptions | undefined;
  reportDir: string | undefined;
  compare: CompareOptions | undefined;
  update: UpdateOptions | undefined;
  list: ListOptions | undefined;
  maintenance: MaintenanceOptions | undefined;
  all: boolean;
  interactive: boolean;
  item: number | undefined;
  dryRun: boolean;
  allDialects: boolean;
};
type Progress = NonNullable<ResourcePlan["reviewState"]>;
type Review = {
  label: string;
  path: string;
  summary: string[];
  progress: Progress;
  simulation: SimulationTarget;
  validate: () => void;
  save: (partial: Progress | undefined) => void;
};

function progress(tasks: string[], data: unknown, state?: Progress): Progress {
  if (!tasks.length || tasks.some((t) => typeof t !== "string" || !t.trim()))
    throw new Error("Missing migration review items");
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([tasks, data]))
    .digest("hex");
  const approved = state?.fingerprint === fingerprint ? state.approved : [];
  if (
    !Array.isArray(approved) ||
    new Set(approved).size !== approved.length ||
    approved.length >= tasks.length ||
    approved.some((n) => !Number.isInteger(n) || n < 1 || n > tasks.length)
  )
    throw new Error("Invalid migration review progress");
  return { tasks, approved, fingerprint };
}

function remaining(state: Progress) {
  return state.tasks.filter((_, i) => !state.approved.includes(i + 1));
}

function resourceReview(
  project: Project,
  driver: Dialect | "mongodb",
  item: Migration,
  previous: Migration,
  history: Migration[],
): Review {
  const path = "migrations/" + driver + "/versions/" + item.label + ".json";
  const source = project.read(path)!;
  const { review, reviewState, ...content } = item.plan!;
  const tasks = reviewState?.tasks ?? review;
  if (
    !Array.isArray(tasks) ||
    (reviewState &&
      (!Array.isArray(reviewState.approved) ||
        !isDeepStrictEqual(review, remaining(reviewState))))
  )
    throw new Error("Inconsistent review items in " + path);
  const expected = planChange(driver, item.table, content.schema, previous);
  if (!expected || !isDeepStrictEqual(expected.plan.review, tasks))
    throw new Error("Review items do not match the proposed schema in " + path);
  return {
    path,
    label: item.label,
    summary: [
      (driver === "mongodb" ? "mongodb" : "database · " + driver) +
        " · " +
        item.table +
        "  " +
        expected.changes.join(", "),
    ],
    progress: progress(tasks, [previous.checksum, content], reviewState),
    simulation: { engine: driver, items: history },
    validate() {
      if (
        content.schema.some(
          (field) =>
            Object.keys(field).some(
              (k) => !["type", "key", "optional", "nullable"].includes(k),
            ) ||
            (field.nullable !== undefined &&
              typeof field.nullable !== "boolean") ||
            (field.optional !== undefined &&
              (driver !== "mongodb" || typeof field.optional !== "boolean")),
        )
      )
        throw new Error("Invalid schema in " + path);
      if (driver === "mongodb") {
        if (
          !isDeepStrictEqual(content.up.validator, {
            $jsonSchema: mongoSchema(content.schema),
          }) ||
          !isDeepStrictEqual(content.down.validator, previous.validator)
        )
          throw new Error(
            "Check the proposed and previous MongoDB validators in " + path,
          );
      } else {
        const before = resourceShape(
          item.table,
          previousFields(previous, driver),
        );
        const after = resourceShape(item.table, content.schema);
        for (const direction of ["up", "down"] as const) {
          validateSql(item, direction, driver);
          const up = direction === "up";
          checkTransition(
            up ? before : after,
            up ? after : before,
            driver,
            content[direction]
              .sql!.map((statement) => statement.replace(/;$/, ""))
              .join(";\n"),
            path + " " + direction + ".sql",
          );
        }
      }
    },
    save(partial) {
      const updated = {
        ...content,
        review: partial ? remaining(partial) : [],
        ...(partial ? { reviewState: partial } : {}),
      };
      project.edit(path, source, JSON.stringify(updated, null, 2) + "\n");
    },
  };
}

// The native generator can reconstruct the exact tasks even after a developer
// has replaced all SQL comments. The pending snapshot must still match.
function ormReview(
  project: Project,
  dir: string,
  dialect: Dialect,
  entities: unknown[],
  versions: string[],
): Review {
  const label = versions.at(-1)!;
  const previousLabel = versions.at(-2);
  const path = dir + "/" + label;
  const pending = path + "/schema.pending.json";
  const statePath = path + "/review.pending.json";
  const source = project.read(pending)!;
  const state = project.read(statePath);
  const old = previousLabel
    ? project.read(dir + "/" + previousLabel + "/schema.json")
    : undefined;
  if (previousLabel && !old)
    throw new Error("Missing previous schema in " + dir);
  if (project.read(path + "/schema.json") !== undefined)
    throw new Error("Conflicting schema files in " + path);
  const previous = old ? JSON.parse(old) : undefined;
  const { generateMigration } = createRequire(project.path("package.json"))(
    "stele-orm",
  );
  const plan: { schema: Snapshot; manual: string[] } = generateMigration({
    entities,
    dialect,
    previous,
  });
  const up = project.read(path + "/up.sql");
  const down = project.read(path + "/down.sql");
  if (up === undefined || down === undefined)
    throw new Error("Missing up.sql or down.sql in " + path);
  const tasks = plan.manual;
  if (!tasks.length)
    throw new Error(
      "Pending schema no longer matches the ORM review in " + path,
    );
  const markers = new Set([
    "-- INCOMPLETE. Supply the manual steps before using either direction.",
    ...tasks.map((task) => "-- TODO " + task),
  ]);
  function clean(sql: string) {
    // Only strip the generator's header. Never rewrite a line inside SQL.
    let header = true;
    return sql
      .split("\n")
      .filter((line) => {
        if (line.trim() && !line.trimStart().startsWith("--")) header = false;
        return !header || !markers.has(line.trim());
      })
      .join("\n");
  }
  return {
    path,
    label,
    summary: schemaChanges(previous, plan.schema).summary.map(
      (line) => "orm · " + dialect + " · " + line,
    ),
    progress: progress(
      tasks,
      [source, old, up, down],
      state ? JSON.parse(state) : undefined,
    ),
    simulation: {
      engine: dialect,
      dir,
      versions,
      reviewed: { up: clean(up), down: clean(down) },
    },
    validate() {
      if (!isDeepStrictEqual(JSON.parse(source), plan.schema))
        throw new Error(
          "Pending schema does not match the ORM entities in " + path,
        );
      if (
        project.read(pending) !== source ||
        project.read(path + "/up.sql") !== up ||
        project.read(path + "/down.sql") !== down
      )
        throw new Error("Files changed during review in " + path);
      const before = ormShape(previous ?? { tables: [] }, dialect);
      const after = ormShape(plan.schema, dialect);
      checkTransition(before, after, dialect, clean(up), path + "/up.sql");
      checkTransition(after, before, dialect, clean(down), path + "/down.sql");
    },
    save(partial) {
      if (partial) {
        const json = JSON.stringify(partial, null, 2) + "\n";
        if (state !== undefined) project.edit(statePath, state, json);
        else project.create(statePath, json);
        return;
      }
      project.edit(path + "/up.sql", up, clean(up));
      project.edit(path + "/down.sql", down, clean(down));
      if (state !== undefined) project.remove(statePath, state);
      project.create(path + "/schema.json", source);
      project.remove(pending, source);
    },
  };
}

function simulationKey(target: SimulationTarget) {
  const driver =
    target.engine === "mongodb"
      ? "mongodb"
      : "items" in target
        ? "database"
        : "orm";
  const version =
    "items" in target ? target.items.at(-1)!.label : target.versions.at(-1)!;
  return { driver, engine: target.engine, version } as const;
}

export async function collectMigrationScope(
  project: Project,
  targets: string[],
  options: Pick<
    Options,
    "version" | "list" | "maintenance" | "simulate" | "allDialects"
  >,
  report?: MigrationReport,
) {
  const found: Review[] = [];
  const ready: SimulationTarget[] = [];
  const engines = new Set<string>();
  const inspection = !!(options.list || options.maintenance);
  const listingOnly = inspection && !options.simulate;
  const projectConfig = options.maintenance
    ? project.read("stele.config.ts")
    : undefined;
  let incomplete = false;
  const ormRequested = targets.includes("orm");
  const sharedDialects: Dialect[] = [];
  const matches = (label: string) =>
    !options.version || label === options.version;
  for (const driver of targets) {
    if (driver === "orm") continue;
    const destinations: readonly (Dialect | "mongodb")[] =
      driver === "mongodb"
        ? ["mongodb"]
        : databaseDialects(options.allDialects);
    for (const target of destinations) {
      engines.add(driver + "/" + target);
      const start = [found.length, ready.length] as const;
      try {
        const items = catalog(project, target);
        if (
          driver === "database" &&
          target !== "mongodb" &&
          !items.length &&
          project.settings.drivers.includes("orm")
        )
          sharedDialects.push(target);
        const previous = new Map<string, Migration>();
        for (const [index, item] of items.entries()) {
          if (!listingOnly && item.plan?.review.length && matches(item.label)) {
            const before = previous.get(item.table);
            if (!before || item.plan.kind !== "alter")
              throw new Error("Missing previous schema for " + item.label);
            found.push(
              resourceReview(
                project,
                target,
                item,
                before,
                items.slice(0, index + 1),
              ),
            );
          } else if (
            (options.simulate || listingOnly) &&
            matches(item.label) &&
            (options.version ||
              item.plan?.review.length ||
              index === items.length - 1)
          ) {
            ready.push({ engine: target, items: items.slice(0, index + 1) });
          }
          previous.set(item.table, item);
        }
      } catch (error) {
        if (!report && !listingOnly) throw error;
        incomplete = true;
        [found.length, ready.length] = start;
        report?.invalidHistory(
          target === "mongodb" ? "mongodb" : "database",
          target,
          options.version,
        );
      }
    }
  }
  const orm = ormRequested || sharedDialects.length > 0;
  // An empty direct catalog only delegates that specific dialect to the
  // shared ORM schema. Other dialects can have independent SQL resources.
  const sharedOnly = inspection && !ormRequested ? sharedDialects : undefined;
  const ormConfig = orm ? project.read(project.ormConfigFile) : undefined;
  const configUnchanged = () =>
    project.read("stele.config.ts") === projectConfig &&
    (!orm || project.read(project.ormConfigFile) === ormConfig) &&
    // The first direct migration ends delegation for its dialect.
    (!sharedOnly ||
      sharedOnly.every((dialect) => !catalog(project, dialect).length));
  if (orm && ormConfig === undefined) {
    if (targets.length === 1 && !inspection)
      throw new Error(
        "Missing stele-orm.config.ts. Register an ORM entity first.",
      );
    if (inspection) {
      incomplete = true;
      for (const engine of sharedOnly ??
        databaseDialects(options.allDialects)) {
        engines.add("orm/" + engine);
        if (targets.length === 1)
          report?.invalidHistory("orm", engine, options.version);
      }
    }
  } else if (orm) {
    const config = await readOrmConfig(project).catch((error) => {
      if (!report && !listingOnly) throw error;
      incomplete = true;
      for (const engine of sharedOnly ??
        databaseDialects(options.allDialects)) {
        engines.add("orm/" + engine);
        report?.invalidHistory("orm", engine, options.version);
      }
    });
    if (!config) return { found, ready, engines, incomplete, configUnchanged };
    for (const dialect of sharedOnly ??
      (options.allDialects ? databaseDialects(true) : [config.dialect])) {
      engines.add("orm/" + dialect);
      const dir = config.directory + "/" + dialect;
      const start = [found.length, ready.length] as const;
      try {
        if (!existsSync(project.path(dir))) continue;
        if (existsSync(project.path(dir + "/.generating")))
          throw new Error("Migration generation in progress in " + dir);
        const versions = readdirSync(project.path(dir))
          .filter((name) => /^\d/.test(name))
          .sort();
        for (const [index, label] of versions.entries()) {
          if (
            !/^\d{6}_[A-Za-z0-9][A-Za-z0-9_-]*$/.test(label) ||
            Number(label.slice(0, 6)) !== index + 1
          )
            throw new Error("Invalid ORM migration history in " + dir);
          if (
            listingOnly ||
            project.read(dir + "/" + label + "/schema.pending.json") ===
              undefined
          ) {
            if (
              (options.simulate || listingOnly) &&
              matches(label) &&
              (options.version || index === versions.length - 1)
            )
              ready.push({
                engine: dialect,
                dir,
                versions: versions.slice(0, index + 1),
              });
            continue;
          }
          if (index !== versions.length - 1)
            throw new Error(
              "Unexpected pending schema before the last version in " + dir,
            );
          if (matches(label))
            found.push(
              ormReview(project, dir, dialect, config.entities, versions),
            );
        }
      } catch (error) {
        if (!report && !listingOnly) throw error;
        incomplete = true;
        [found.length, ready.length] = start;
        report?.invalidHistory("orm", dialect, options.version);
      }
    }
  }
  return { found, ready, engines, incomplete, configUnchanged };
}

function describe(review: Review) {
  const { tasks, approved } = review.progress;
  return [
    "review  " + review.label + "  " + review.path,
    ...review.summary.map((line) => "  " + line),
    ...tasks.map(
      (task, i) =>
        "  " +
        (approved.includes(i + 1) ? "[x]" : "[ ]") +
        " " +
        (i + 1) +
        ". " +
        task,
    ),
  ].join("\n");
}

export async function reviewMigrations(
  project: Project,
  targets: string[],
  options: Options,
) {
  // Scheduled runs, manual maintenance and baseline changes on the same
  // project must not commit overlapping inventories. Only the scheduler
  // consumes a time slot, even when another caller uses the same lock.
  const schedule = project.settings.simulation.comparison?.cleanupSchedule;
  const grouped = options.maintenance && "cleanup" in options.maintenance;
  if (
    grouped ||
    (schedule &&
      (options.maintenance || options.update) &&
      (!options.dryRun || (options.maintenance && schedule.distributedLock)))
  )
    return scheduleCoordinator(project).run(options.dryRun, (store) =>
      executeReview(project, targets, options, store),
    );
  return executeReview(project, targets, options);
}

async function executeReview(
  project: Project,
  targets: string[],
  options: Options,
  store?: CleanupStore,
) {
  const assertHeld =
    options.dryRun || !store?.assertHeld
      ? async () => guardCleanup(project)
      : store.assertHeld;
  const now = store?.now;
  const pending = store
    ? await pendingCleanup(project, store, options.dryRun)
    : undefined;
  if (pending && !(options.maintenance && "cleanup" in options.maintenance))
    conflict("Resume the pending cleanup before changing its histories.");
  if (
    !store &&
    (options.reportDir ||
      options.update ||
      (options.maintenance && !options.dryRun))
  )
    guardCleanup(project);

  // Resolve a retry before opening the previous report, collecting simulation
  // failures or writing latest. Even the comparison baseline may now differ.
  let journal: CleanupJournal | undefined;
  let inspected: Awaited<ReturnType<typeof collectMigrationScope>> | undefined;
  if (options.maintenance && "cleanup" in options.maintenance && store) {
    inspected = await collectMigrationScope(project, targets, {
      ...options,
      simulate: false,
    });
    if (pending && (inspected.incomplete || !inspected.configUnchanged()))
      conflict("The migration scope changed.");
    journal = new CleanupJournal(
      project,
      store,
      pending,
      [
        options.maintenance.cleanup,
        [...targets].sort(),
        [...inspected.engines].sort(),
        options.version,
        options.allDialects,
        options.all,
        options.compare,
        options.sample,
      ],
      options.idempotencyKey,
      options.reportDir,
    );
    const previous = await journal.recover(options.dryRun);
    if (previous) {
      if (options.maintenance.json) return JSON.stringify(previous, null, 2);
      return [
        ...cleanupLines(previous),
        ...(options.reportDir && previous.simulationId
          ? ["Archive · " + options.reportDir + "/" + previous.simulationId]
          : []),
      ].join("\n");
    }
  }
  let input: ReturnType<typeof createInterface> | undefined;
  let answers: AsyncIterator<string> | undefined;
  const ask: Ask = async (question) => {
    input ??= createInterface({ input: process.stdin, terminal: false });
    answers ??= input[Symbol.asyncIterator]();
    // Machine-readable output must remain a single JSON document even
    // when the user confirms a change interactively.
    (options.maintenance?.json ? process.stderr : process.stdout).write(
      question,
    );
    const line = await answers.next();
    return line.done ? undefined : line.value;
  };
  try {
    const update =
      options.update && options.reportDir
        ? await BaselineUpdate.prepare(
            project,
            options.reportDir,
            options.update,
            ask,
          )
        : undefined;
    const report = options.reportDir
      ? new MigrationReport(
          project,
          options.reportDir,
          options,
          update,
          assertHeld,
        )
      : undefined;
    let output;
    let maintenance: MaintenanceRequest | undefined;
    try {
      const batch =
        inspected && !options.simulate
          ? inspected
          : await collectMigrationScope(project, targets, options, report);
      if (options.maintenance) {
        maintenance = {
          ...options.maintenance,
          ...(now ? { clock: now } : {}),
          ask,
          configUnchanged: batch.configUnchanged,
          engines: batch.engines,
          incomplete: batch.incomplete,
          version: options.version,
        };
        if (!report) {
          const result = await runMaintenance(project, maintenance);
          if (result.status === "blocked" || result.status === "cancelled") {
            if (maintenance.json)
              process.stdout.write(JSON.stringify(result, null, 2) + "\n");
            throw new Error(maintenanceLines(result).join("\n"));
          }
          if (
            journal &&
            "kind" in result &&
            result.kind === "cleanup" &&
            !options.dryRun
          ) {
            await journal.publish(project, result);
          } else if (result.status === "completed") {
            await assertHeld?.();
            project.finish(false);
          }
          return maintenance.json
            ? JSON.stringify(result, null, 2)
            : maintenanceLines(result).join("\n");
        }
      }
      if (options.list) {
        const selected = [
          ...batch.found.map((r) => r.simulation),
          ...batch.ready,
        ];
        const page = listBaselines(
          project,
          {
            comparisonId: report?.comparisonId,
            engines: batch.engines,
            version: options.version,
            expected: selected.map((target) => identity(simulationKey(target))),
            incomplete: batch.incomplete,
          },
          options.list,
        );
        if (!report)
          return options.list.json
            ? JSON.stringify(page, null, 2)
            : baselineTable(page, options.list.verbose);
        report.listing = page;
      }
      output = await reviewBatch(project, batch, options, ask, report);
    } catch (error) {
      if (!report?.size) throw error;
      const { message } = await report.publish();
      throw new Error(
        (error instanceof Error ? error.message : "Review cancelled.") +
          "\n" +
          message,
        { cause: error },
      );
    }
    const published =
      report &&
      (report.size ||
        options.list ||
        maintenance ||
        (options.compare && !output.approving))
        ? await report.publish(update, output.approving, maintenance, journal)
        : undefined;
    if (options.list?.json && report?.listing)
      return JSON.stringify(report.listing, null, 2);
    if (maintenance?.json && published?.maintenanceResult)
      return JSON.stringify(published.maintenanceResult, null, 2);
    let message = published?.message;
    let result;
    if (update) {
      if (!published)
        throw new Error("No migration simulations to use as a baseline.");
      if (!update.options.yes && !options.dryRun) {
        process.stdout.write(message + "\n");
        message = undefined;
      }
      result = await update.stage(published.report, options.dryRun, ask);
    }
    let changes = "";
    if (output.approving || (update && !options.dryRun)) {
      await assertHeld?.();
      changes = project.finish(options.dryRun);
    }
    return [changes, ...output.lines, message, result]
      .filter(Boolean)
      .join("\n");
  } finally {
    input?.close();
  }
}

async function reviewBatch(
  project: Project,
  { found: reviews, ready }: { found: Review[]; ready: SimulationTarget[] },
  options: Options,
  ask: Ask,
  report?: MigrationReport,
) {
  async function simulate(target: SimulationTarget, review?: Review) {
    if (!report) return simulateMigration(project, target, options.sample);
    const { driver, version } = simulationKey(target);
    return report.capture(driver, target.engine, version, async (trace) => {
      if (review) await trace.measure("review validation", review.validate);
      const result = await simulateMigration(
        project,
        target,
        options.sample,
        trace,
      );
      if (review) await trace.measure("review consistency", review.validate);
      return result;
    });
  }
  const simulationOnly =
    options.simulate && !options.approve && !options.interactive;
  if (simulationOnly && (reviews.length || ready.length)) {
    const output = reviews.map(describe);
    if (!report) for (const review of reviews) review.validate();
    for (const review of reviews)
      output.push((await simulate(review.simulation, review)) ?? "");
    if (report || !reviews.length || options.version)
      for (const target of ready) output.push((await simulate(target)) ?? "");
    return { lines: output, approving: false };
  }
  if (!reviews.length) {
    if (report?.size) return { lines: [], approving: false };
    if (
      options.version &&
      !(
        simulationOnly &&
        (options.compare || options.list || options.maintenance)
      )
    )
      throw new Error("No pending review for " + options.version);
    return { lines: ["No migrations to review."], approving: false };
  }
  if (options.item && reviews.length !== 1)
    throw new Error("Select a single driver and dialect for --item");
  const interactive =
    options.interactive ||
    (!options.approve &&
      !!options.version &&
      !options.dryRun &&
      process.stdin.isTTY &&
      process.stdout.isTTY);
  if (!options.approve && !interactive)
    return { lines: reviews.map(describe), approving: false };
  const result: string[] = [];
  for (const review of reviews) {
    const { tasks, approved } = review.progress;
    const available = tasks
      .map((_, i) => i + 1)
      .filter((id) => !approved.includes(id));
    let selected = options.item ? [options.item] : available;
    if (interactive) {
      const line = await ask(
        describe(review) +
          "\nApprove [all], enter item numbers separated by commas, or press Enter to skip: ",
      );
      if (line === undefined)
        throw new Error("Review cancelled. No changes written.");
      const answer = line.trim().toLowerCase();
      if (!answer || answer === "n" || answer === "no") continue;
      if (!["all", "y", "yes"].includes(answer))
        selected = answer.split(",").map(Number);
    }
    if (
      new Set(selected).size !== selected.length ||
      selected.some((n) => !available.includes(n))
    )
      throw new Error(
        "Unknown or already approved review item in " + review.path,
      );
    const next = { ...review.progress, approved: [...approved, ...selected] };
    const complete = next.approved.length === tasks.length;
    if (!report) review.validate();
    if (options.simulate || project.settings.simulation.required) {
      const simulation = await simulate(review.simulation, review);
      if (!simulation) continue;
      result.push(simulation);
      if (!report) review.validate();
    }
    review.save(complete ? undefined : next);
    const count = tasks.length - next.approved.length;
    result.push(
      (options.dryRun ? "Would approve " : "Approved ") +
        review.path +
        "  " +
        (complete ? "ready for migration:up" : count + " remaining"),
    );
  }
  return { lines: result, approving: true };
}
