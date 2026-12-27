import { posix } from "node:path";
import type { Project } from "./project";
import type { BaselineRetention } from "./config";
import type { ReportData } from "./migration-report";
import { readRestorationJournal } from "./migration-baseline-restorations";
import {
  decodeBaseline,
  identity,
  type ComparableReport,
  type ComparableRun,
} from "./migration-baseline";
import {
  archiveIds,
  archiveInScope,
  baselinePaths,
  maintenanceBlock,
  matchesTrashAge,
  stageJournal,
  readArchive,
  readReceipt,
  readTrashed,
  TrashProblem,
  trashReceipt,
  trashFileBytes,
  type Archive,
  type ArchiveScope,
  type ArchiveTarget,
  type MaintenanceScope,
} from "./migration-baseline-history";

type EmptyTrash = {
  forced: boolean;
  reason: string | null;
  olderThanDays: number | null;
};

// Emptying either trash measures age from the receipt, independently of
// the retention policy for the original archive or restoration journal.
type CleanupPolicy = { journals?: boolean } & (
  | {
      emptyTrash: EmptyTrash;
      keep?: never;
      olderThanDays?: never;
    }
  | {
      emptyTrash?: never;
      keep?: number | undefined;
      olderThanDays?: number | undefined;
    }
);
export type PruneOptions = CleanupPolicy & {
  dryRun: boolean;
  yes: boolean;
  json: boolean;
};
export type PruneRequest = PruneOptions &
  MaintenanceScope & {
    purgeExpired?: boolean;
  };
type Item = {
  id: string;
  archive: Pick<Archive, "path" | "original">;
  simulations: ArchiveTarget[];
  restoredKeys?: Set<string>;
  report?: ComparableReport;
  operation?: ReturnType<typeof readRestorationJournal>["operation"];
  updatedAt: string;
  trashed?: ReturnType<typeof readReceipt>;
};
type Reason =
  | "active"
  | "restored"
  | "invalid"
  | "outOfScope"
  | "retention"
  | "ageFilter"
  | "gracePeriod"
  | "purgeDisabled"
  | "eligible";
type Entry = {
  id: string;
  location: "history" | "trash" | "restorations" | "restoration-trash";
  action: "keep" | "trash" | "purge";
  reason: Reason;
  targets: string[];
  bytes: number;
  integrity?: "verified" | "invalid-journal" | TrashProblem["code"];
  confirmedAt?: string;
  trashedAt?: string;
};
const day = 86400000;
type PruningScope = ArchiveScope &
  CleanupPolicy &
  Pick<PruneRequest, "purgeExpired"> & {
    comparisonId?: string | undefined;
  };

type TrashInspection<T, Invalid extends string = never> =
  | { id: string; integrity: TrashProblem["code"] | Invalid }
  | {
      id: string;
      integrity: "verified";
      record: T;
      reason: Reason;
      bytes: number;
      movedAt: string;
      expiresAt: number;
      remainingDays: number;
    };

export function retentionSettings(
  retention: BaselineRetention | undefined,
  request: { keep?: number | undefined; olderThanDays?: number | undefined },
) {
  const policy = (engine: ComparableRun["engine"]) => ({
    keep:
      request.keep ??
      retention?.engines?.[engine]?.keep ??
      retention?.keep ??
      10,
    olderThanDays:
      request.olderThanDays ??
      retention?.engines?.[engine]?.olderThanDays ??
      retention?.olderThanDays ??
      90,
  });
  return {
    trashRetentionDays: retention?.trashRetentionDays ?? 30,
    engines: {
      sqlite: policy("sqlite"),
      postgres: policy("postgres"),
      mysql: policy("mysql"),
      mongodb: policy("mongodb"),
    },
  };
}

export type PruningReport = (
  | ({ operation: "empty-trash" | "empty-restorations-trash" } & EmptyTrash)
  | { operation?: "prune-restorations" }
) & {
  status:
    "planned" | "blocked" | "dry-run" | "cancelled" | "completed" | "unchanged";
  blockedReason?: string;
  simulationId: string | null;
  activeId: string | null;
  scope: { engines: string[]; version: string | null };
  retention: ReturnType<typeof retentionSettings>;
  entries: Entry[];
  summary: {
    total: number;
    protected: number;
    protectedBy: Record<
      Exclude<Reason, "eligible" | "purgeDisabled">,
      number
    > & {
      purgeDisabled?: number;
    };
    trash: number;
    purge: number;
    trashBytes: number;
    purgeBytes: number;
  };
  journal?: string;
};

export function pruningDisplay(result: PruningReport) {
  const title = {
    "empty-trash": "Empty baseline trash",
    "empty-restorations-trash": "Empty restoration trash",
    "prune-restorations": "Restoration journal pruning",
    "prune-baselines": "Baseline pruning",
  }[result.operation ?? "prune-baselines"];
  return {
    title,
    journals:
      result.operation === "prune-restorations" ||
      result.operation === "empty-restorations-trash",
    empty: "forced" in result ? result : undefined,
  };
}

export function pruningLines(result: PruningReport) {
  const s = result.summary;
  const completed = result.status === "completed";
  const { title, empty, journals } = pruningDisplay(result);
  return [
    title +
      " · " +
      result.status +
      " · " +
      s.total +
      " files · " +
      s.protected +
      " protected",
    ...(journals || empty
      ? [
          "Scope · " +
            result.scope.engines.join(", ") +
            (result.scope.version ? " · " + result.scope.version : ""),
        ]
      : []),
    ...(empty
      ? [
          "Grace period · " +
            (empty.forced
              ? "overridden"
              : result.retention.trashRetentionDays + " days") +
            (empty.olderThanDays === null
              ? ""
              : " · In trash longer than " + empty.olderThanDays + " days"),
          ...(empty.reason ? ["Reason · " + empty.reason] : []),
        ]
      : journals
        ? ["Trash retention · " + result.retention.trashRetentionDays + " days"]
        : []),
    ...Object.entries(s.protectedBy)
      .filter(([, count]) => count)
      .map(([reason, count]) => reason + " · " + count + " protected"),
    (empty
      ? ""
      : s.trash +
        (completed ? " moved to trash (" : " to trash (") +
        s.trashBytes +
        " bytes) · ") +
      s.purge +
      (completed ? " permanently purged (" : " to purge permanently (") +
      s.purgeBytes +
      " bytes)",
    ...result.entries.map((e) =>
      [
        e.action,
        e.id,
        e.reason,
        e.targets.join(", "),
        ...(empty || journals
          ? [e.integrity, e.confirmedAt, e.trashedAt, e.bytes + " bytes"]
          : []),
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    ...(result.journal ? ["Pruning journal · " + result.journal] : []),
    ...(result.blockedReason ? [result.blockedReason] : []),
  ];
}

// Both inspection and pruning must apply protection to the entire archive,
// even when the listing only displays a subset of its targets.
export function planPruning(
  project: Project,
  request: PruningScope,
  simulation?: ReportData,
) {
  const { path, history: baselineHistory, dir } = baselinePaths(project);
  const base = posix.dirname(baselineHistory);
  const journals = request.journals;
  const liveLocation = journals ? "restorations" : "history";
  const trashLocation = journals ? "restoration-trash" : "trash";
  const history = journals ? posix.join(base, liveLocation) : baselineHistory;
  const trash = posix.join(base, trashLocation);
  const original = journals ? undefined : project.read(path);
  let active;
  try {
    if (original !== undefined)
      active = decodeBaseline(original, "history").report;
  } catch {
    // Without a trustworthy active ID and its sources, do not remove anything.
  }
  const comparison = project.settings.simulation.comparison;
  const retention = retentionSettings(
    journals ? comparison?.restorationRetention : comparison?.retention,
    request,
  );
  const empty = request.emptyTrash;
  const now = request.now ?? Date.now();
  const entries: Entry[] = [];
  const snapshots: Item[] = [];
  const activeSources = new Set(
    active?.simulations.map((run) => run.sourceReportId),
  );
  const restored = new Set<string>();
  if (active?.decision?.restoredFromId)
    restored.add(active.decision.restoredFromId);
  const ids = {
    history: archiveIds(project, history),
    trash: archiveIds(project, trash, true),
  };
  const liveIds = new Set(ids.history);
  const trashIds = new Set(ids.trash);
  const trashEntries: TrashInspection<ComparableReport>[] = [];
  const journalTrash: TrashInspection<
    NonNullable<Item["operation"]>,
    "invalid-journal"
  >[] = [];
  for (const location of ["history", "trash"] as const) {
    for (const id of ids[location]) {
      try {
        if (journals) {
          const item = readRestorationJournal(
            project,
            location === "trash" ? trash : history,
            id,
          );
          if (liveIds.has(id) && trashIds.has(id))
            throw new TrashProblem("duplicate");
          if (location === "trash") {
            const trashed = readReceipt(
              project,
              trash,
              id,
              "stele-restoration-trash",
              item.archive,
              item.updatedAt,
            );
            snapshots.push({ ...item, trashed });
          } else snapshots.push(item);
          continue;
        }
        const trashed =
          location === "trash" ? readTrashed(project, trash, id) : undefined;
        if (trashed && liveIds.has(id)) throw new TrashProblem("duplicate");
        const archive = trashed?.archive ?? readArchive(project, history, id);
        const decision = archive.baseline.report.decision;
        if (!decision) throw new Error("Missing archive decision");
        if (decision.restoredFromId) {
          restored.add(id);
          restored.add(decision.restoredFromId);
        }
        snapshots.push({
          id,
          archive,
          report: archive.baseline.report,
          simulations: archive.baseline.report.simulations,
          updatedAt: decision.updatedAt,
          ...(trashed ? { trashed } : {}),
        });
      } catch (error) {
        const integrity =
          error instanceof TrashProblem ? error.code : "invalid-archive";
        const issue =
          journals && integrity === "invalid-archive"
            ? "invalid-journal"
            : integrity;
        if (location === "trash") {
          if (journals) journalTrash.push({ id, integrity: issue });
          else trashEntries.push({ id, integrity });
        }
        if (empty && location === "history") continue;
        entries.push({
          id,
          location: location === "trash" ? trashLocation : liveLocation,
          reason: "invalid",
          action: "keep",
          targets: [],
          bytes:
            journals && location === "trash"
              ? trashFileBytes(project, trash, id)
              : 0,
          ...(journals || empty ? { integrity: issue } : {}),
        });
      }
    }
  }

  // Count every valid live snapshot for each exact key, including protected
  // snapshots. A trash copy never counts towards the live retention floor.
  snapshots.sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id),
  );
  const newer = new Map<string, number>();
  const moves: Item[] = [];
  const purges: Item[] = [];
  const summary: PruningReport["summary"] = {
    total: 0,
    protected: 0,
    protectedBy: {
      active: 0,
      restored: 0,
      invalid: 0,
      outOfScope: 0,
      retention: 0,
      ageFilter: 0,
      gracePeriod: 0,
    },
    trash: 0,
    purge: 0,
    trashBytes: 0,
    purgeBytes: 0,
  };
  for (const item of snapshots) {
    const { archive, updatedAt, trashed, id, simulations } = item;
    const keys = simulations.map(identity);
    const inScope = archiveInScope(simulations, request);
    const retained = simulations.some((run, index) => {
      const policy = retention.engines[run.engine];
      return (
        (newer.get(keys[index]!) ?? 0) < policy.keep ||
        now - Date.parse(updatedAt) <= policy.olderThanDays * day
      );
    });
    if (!trashed) {
      for (const key of item.restoredKeys ?? keys)
        newer.set(key, (newer.get(key) ?? 0) + 1);
      // History contributes to per-target retention and restore protection,
      // but never appears in an empty-trash plan or its write set.
      if (empty) continue;
    }
    const expiresAt = trashed
      ? Date.parse(trashed.movedAt) + retention.trashRetentionDays * day
      : 0;
    let reason: Reason = "eligible";
    if (
      !journals &&
      (id === active?.id ||
        activeSources.has(id) ||
        id === (simulation?.comparison?.baseline.id ?? request.comparisonId))
    )
      reason = "active";
    else if (!trashed && trashIds.has(id)) reason = "invalid";
    else if (restored.has(id)) reason = "restored";
    else if (!inScope) reason = "outOfScope";
    else if (retained) reason = "retention";
    else if (
      trashed &&
      empty &&
      !matchesTrashAge(trashed.movedAt, empty.olderThanDays, now)
    )
      reason = "ageFilter";
    else if (trashed && now < expiresAt && !empty?.forced)
      reason = "gracePeriod";
    else if (trashed && request.purgeExpired === false)
      reason = "purgeDisabled";
    const action = reason !== "eligible" ? "keep" : trashed ? "purge" : "trash";
    const archiveBytes = Buffer.byteLength(archive.original);
    const totalBytes =
      archiveBytes +
      (trashed ? Buffer.byteLength(trashed.receipt.original) : 0);
    const bytes = empty || journals ? totalBytes : archiveBytes;
    if (trashed) {
      const inspection = {
        id,
        integrity: "verified" as const,
        reason,
        bytes: totalBytes,
        movedAt: trashed.movedAt,
        expiresAt,
        remainingDays: Math.max(0, Math.ceil((expiresAt - now) / day)),
      };
      if (item.report)
        trashEntries.push({ ...inspection, record: item.report });
      if (item.operation)
        journalTrash.push({ ...inspection, record: item.operation });
    }
    entries.push({
      id,
      location: trashed ? trashLocation : liveLocation,
      action,
      reason,
      bytes,
      targets: keys,
      ...(journals ? { confirmedAt: updatedAt } : {}),
      ...(journals || empty ? { integrity: "verified" as const } : {}),
      ...((journals || empty) && trashed ? { trashedAt: trashed.movedAt } : {}),
    });
    if (action === "trash") {
      moves.push(item);
      summary.trashBytes += bytes;
    } else if (action === "purge") {
      purges.push(item);
      summary.purgeBytes += bytes;
    }
  }
  summary.total = entries.length;
  summary.trash = moves.length;
  summary.purge = purges.length;
  summary.protected = summary.total - summary.trash - summary.purge;
  for (const { reason } of entries)
    if (reason !== "eligible")
      summary.protectedBy[reason] = (summary.protectedBy[reason] ?? 0) + 1;
  const plan = {
    status: "unchanged" as const,
    simulationId: simulation?.id ?? null,
    activeId: active?.id ?? null,
    scope: { engines: [...request.engines], version: request.version ?? null },
    retention,
    summary,
    entries,
  };
  const result: PruningReport = empty
    ? {
        ...plan,
        operation: journals ? "empty-restorations-trash" : "empty-trash",
        ...empty,
      }
    : journals
      ? { ...plan, operation: "prune-restorations" }
      : plan;
  const blocked = maintenanceBlock(request, simulation);
  if (!journals && !active && (original !== undefined || summary.total))
    result.blockedReason = "The active baseline is missing or invalid.";
  else if (blocked) result.blockedReason = blocked;
  return {
    result,
    snapshots,
    trashEntries,
    journalTrash,
    moves,
    purges,
    ids,
    path,
    history,
    base,
    trash,
    original,
    pinned: dir === history,
  };
}

// Keep planning and revalidation separate from staging so callers can check
// several inventories against the same project before changing any of them.
export function preparePruning(
  project: Project,
  request: PruneRequest,
  simulation?: ReportData,
) {
  const { result, snapshots, moves, purges, ids, base, trash, original } =
    planPruning(project, request, simulation);
  function unchanged() {
    try {
      // Reinspect rejected files too. A repaired archive can introduce a
      // restoration link that protects another archive in the original plan.
      const current = planPruning(project, request, simulation);
      return (
        current.original === original &&
        current.ids.history.join() === ids.history.join() &&
        current.ids.trash.join() === ids.trash.join() &&
        current.snapshots.length === snapshots.length &&
        snapshots.every(({ archive, trashed }, index) => {
          const item = current.snapshots[index]!;
          return (
            item.archive.path === archive.path &&
            item.archive.original === archive.original &&
            item.trashed?.receipt.original === trashed?.receipt.original
          );
        })
      );
    } catch {
      return false;
    }
  }
  function stage(confirmedAt = Date.now()) {
    if (
      request.dryRun ||
      result.blockedReason ||
      (result.status !== "unchanged" && result.status !== "planned") ||
      (!moves.length && !purges.length)
    )
      return;
    const movedAt = new Date(confirmedAt).toISOString();
    for (const { archive, id } of moves) {
      const target = trash + "/" + id;
      project.create(target + ".json", archive.original);
      project.create(
        target + ".receipt.json",
        JSON.stringify(
          trashReceipt(
            request.journals
              ? "stele-restoration-trash"
              : "stele-baseline-trash",
            id,
            archive,
            movedAt,
          ),
          null,
          2,
        ) + "\n",
      );
      project.remove(archive.path, archive.original);
    }
    for (const { archive, trashed } of purges) {
      project.remove(archive.path, archive.original);
      project.remove(trashed!.receipt.path, trashed!.receipt.original);
    }
    result.status = "completed";
    stageJournal(project, base, result, request.yes, movedAt);
  }
  // Only legacy baseline pruning omits receipts from its published byte count.
  const purgeReceiptBytes =
    request.journals || request.emptyTrash
      ? 0
      : purges.reduce(
          (sum, item) =>
            sum + Buffer.byteLength(item.trashed!.receipt.original),
          0,
        );
  return { result, unchanged, stage, purgeReceiptBytes };
}

// Project.finish commits the journal, trash, removals and any requested reports together.
export async function pruneBaselines(
  project: Project,
  request: PruneRequest,
  simulation?: ReportData,
): Promise<PruningReport> {
  const prepared = preparePruning(project, request, simulation);
  const { result } = prepared;
  if (result.blockedReason) {
    result.status = "blocked";
    return result;
  }
  if (request.dryRun) {
    result.status = "dry-run";
    return result;
  }
  const { trash, purge } = result.summary;
  if (!trash && !purge) return result;
  if (!request.yes) {
    result.status = "planned";
    const answer = await request.ask(
      [
        ...pruningLines(result),
        request.emptyTrash
          ? "Permanently delete " +
            purge +
            (request.journals
              ? " restoration journal(s)"
              : " baseline archive(s)") +
            " and their receipts? This cannot be undone. [y/N] "
          : "Confirm moving " +
            trash +
            " to trash and permanently deleting " +
            purge +
            "? [y/N] ",
      ].join("\n"),
    );
    if (!answer || !["y", "yes"].includes(answer.trim().toLowerCase())) {
      result.status = "cancelled";
      return result;
    }
  }
  // Check all inputs before staging a single removal. A blocked plan can
  // still be reported without copying paths or raw file errors into it.
  const confirmedAt = await request.clock?.();
  let unchanged = false;
  try {
    unchanged = request.configUnchanged() && prepared.unchanged();
  } catch {
    // Missing or unsafe files invalidate the confirmation as well.
  }
  if (!unchanged) {
    result.status = "blocked";
    result.blockedReason =
      (request.journals ? "Restoration journals, receipts" : "Baseline files") +
      " or configuration changed during review. Retry the command.";
    return result;
  }
  prepared.stage(confirmedAt);
  return result;
}
