import { parseArgs } from "node:util";
import { nextSlot } from "stele-scheduler";
import { Project } from "./project";
import { migrationTargets } from "./migrations";
import { collectMigrationScope } from "./migration-review";
import { baselinePaths } from "./migration-baseline-history";
import {
  runCleanup,
  cleanupLines,
  type CleanupOptions,
  type CleanupReport,
} from "./migration-cleanup";
import {
  ScheduleBusy,
  type ScheduleCheckpoint,
} from "stele-scheduler/store";
import {
  scheduleCoordinator,
  type Coordination,
} from "./migration-schedule-coordinator";
import { runForeground } from "./scheduler-loop";
import {
  CleanupJournal,
  pendingCleanup,
  retire,
} from "./migration-cleanup-journal";
import { conflict } from "./migration-cleanup-files";

const iso = (ms: number) => new Date(ms).toISOString();
type Mode = "status" | "dry-run" | "once";

function describeLast(last?: ScheduleCheckpoint) {
  return last
    ? {
        ...last,
        scheduledAt: iso(last.scheduledAt),
        completedAt: iso(last.completedAt),
      }
    : null;
}

export type ScheduleResult = {
  kind: "schedule";
  status:
    | "disabled"
    | "busy"
    | "waiting"
    | "due"
    | "dry-run"
    | "completed"
    | "unchanged"
    | "blocked";
  due: boolean;
  nextRunAt: string | null;
  lastRun: ReturnType<typeof describeLast>;
  scope?: CleanupReport["scope"];
  purgeExpired?: boolean;
  coordination?: Coordination;
  recovery?: "pending" | "resumed";
  cleanup?: CleanupReport;
};

export async function checkSchedule(
  project: Project,
  mode: Mode,
  clock = Date.now,
): Promise<ScheduleResult> {
  const schedule = project.settings.simulation.comparison?.cleanupSchedule;
  const inactive = {
    kind: "schedule",
    due: false,
    nextRunAt: null,
    lastRun: null,
  } as const;
  if (!schedule) return { ...inactive, status: "disabled" };
  const all = schedule.persistence === "all";
  const { targets } = migrationTargets(project, schedule.persistence, all);
  if (!targets.length) return { ...inactive, status: "disabled" };
  if (
    schedule.allDialects &&
    !targets.some((t) => t === "database" || t === "orm")
  )
    throw new Error("cleanupSchedule.allDialects requires SQL persistence.");
  const purgeExpired = schedule.purgeExpired === true;
  const maintenance: CleanupOptions = {
    cleanup: { trigger: "schedule", purgeExpired },
    dryRun: mode === "dry-run",
    yes: true,
    json: true,
  };
  const batch = await collectMigrationScope(project, targets, {
    version: undefined,
    list: undefined,
    maintenance,
    simulate: false,
    allDialects: schedule.allDialects === true,
  });
  const scope = { engines: [...batch.engines], version: null };
  // Distinct active SQL dialects have independent histories. A change to
  // retention or purge permissions must not reset an already consumed slot.
  const key = JSON.stringify([
    baselinePaths(project).path,
    [...scope.engines].sort(),
    schedule.dailyAtUtc ?? schedule.everyMinutes,
  ]);
  const coordinator = scheduleCoordinator(project);
  const details = coordinator.coordination
    ? { coordination: coordinator.coordination }
    : {};
  let committedPath: string | undefined;
  try {
    const outcome = await coordinator.run<ScheduleResult>(
      mode !== "once",
      async (store) => {
        const last = await store.read(key);
        const now = store.now ? await store.now() : clock();
        const pending = await pendingCleanup(project, store, mode !== "once");
        if (
          pending &&
          (pending.operation.slot?.key !== key ||
            batch.incomplete ||
            !batch.configUnchanged())
        )
          conflict(
            "A different cleanup is pending or the migration scope changed.",
          );
        const journal = new CleanupJournal(project, store, pending, [
          "schedule",
          key,
          purgeExpired,
        ]);
        const saved = await journal.recover(mode !== "once");
        const slot =
          pending?.operation.slot?.scheduledAt ?? nextSlot(schedule, now, last);
        const due = !!pending || slot <= now;
        const event: ScheduleResult = {
          kind: "schedule",
          status: due ? "due" : "waiting",
          ...details,
          scope,
          purgeExpired,
          due,
          nextRunAt: iso(slot),
          lastRun: describeLast(last),
          ...(saved
            ? {
                cleanup: saved,
                recovery: mode === "once" ? "resumed" : "pending",
              }
            : {}),
        };
        if (mode === "status" || (mode === "once" && !due)) return event;
        const cleanup =
          saved ??
          (await runCleanup(project, {
            ...maintenance,
            ...(store.now ? { now, clock: store.now } : {}),
            engines: batch.engines,
            incomplete: batch.incomplete,
            configUnchanged: batch.configUnchanged,
            version: undefined,
            ask: async () => {
              throw new Error("Scheduled cleanup cannot prompt.");
            },
          }));
        event.cleanup = cleanup;
        if (cleanup.status === "blocked" || cleanup.status === "dry-run")
          return { ...event, status: cleanup.status };
        if (cleanup.status !== "completed" && cleanup.status !== "unchanged")
          throw new Error("Unexpected scheduled cleanup status.");
        if (!saved && cleanup.status === "completed")
          await journal.publish(project, cleanup, {
            key,
            scheduledAt: slot,
            previous: last ?? null,
          });
        const completedAt = Math.max(
          now,
          slot,
          store.now ? await store.now() : clock(),
        );
        const checkpoint = await journal.checkpoint({
          scheduledAt: slot,
          completedAt,
          status: cleanup.status,
          trash: cleanup.summary.trash,
          purge: cleanup.summary.purge,
        });
        await store.save(key, checkpoint);
        committedPath = journal.committedPath;
        return {
          ...event,
          status: cleanup.status,
          due: false,
          lastRun: describeLast(checkpoint),
          nextRunAt: iso(
            nextSlot(schedule, checkpoint.completedAt, checkpoint),
          ),
        };
      },
    );
    if (committedPath) retire(project, committedPath);
    return outcome;
  } catch (error) {
    if (error instanceof ScheduleBusy)
      return { ...inactive, ...details, status: "busy", scope, purgeExpired };
    throw error;
  }
}

export async function scheduleCommand(args: string[]) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    allowPositionals: false,
    strict: true,
    options: {
      status: { type: "boolean" },
      once: { type: "boolean" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  if (
    tokens.length !== Object.keys(values).length ||
    [values.status, values.once, values["dry-run"]].filter(Boolean).length > 1
  )
    throw new Error(
      "Use migration:schedule [--status | --once | --dry-run] [--json]",
    );
  const mode = values.status
    ? "status"
    : values["dry-run"]
      ? "dry-run"
      : values.once
        ? "once"
        : undefined;
  if (!mode) return runForeground(!!values.json);
  const event = await checkSchedule(await Project.open(process.cwd()), mode);
  if (event.status === "blocked") process.exitCode = 1;
  if (values.json) return JSON.stringify(event);
  return [
    "Cleanup schedule · " + event.status,
    ...(event.coordination
      ? [
          "Coordination · " +
            event.coordination.backend +
            " · " +
            event.coordination.scope +
            " · " +
            event.coordination.namespace,
        ]
      : []),
    ...(event.scope
      ? [
          "Scope · " + event.scope.engines.join(", "),
          "Permanent deletion · " +
            (event.purgeExpired ? "expired trash only" : "disabled"),
        ]
      : []),
    ...(event.lastRun
      ? [
          "Last run · " +
            event.lastRun.completedAt +
            " · " +
            event.lastRun.status,
        ]
      : []),
    ...(event.nextRunAt ? ["Next run · " + event.nextRunAt] : []),
    ...(event.cleanup ? cleanupLines(event.cleanup) : []),
  ].join("\n");
}
