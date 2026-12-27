import { posix } from "node:path";
import type { Project } from "./project";
import type { ReportData } from "./migration-report";
import { identity } from "./migration-baseline";
import {
  archiveVerifier,
  withinDays,
  readRestorationJournal,
  type RestoredArchive,
  type RestorationFilters,
} from "./migration-baseline-restorations";
import {
  archiveIds,
  archiveInScope,
  baselinePaths,
  maintenanceBlock,
  matchesTrashAge,
  readReceipt,
  readTrashed,
  stageJournal,
  stageRecovery,
  TrashProblem,
  trashOrder,
  type MaintenanceScope,
  type Ask,
} from "./migration-baseline-history";

type RecoveryPolicy =
  | { operation: "restore-trash"; olderThanDays: number | null }
  | ({
      operation: "restore-restorations";
      trashedSinceDays: number | null;
    } & Omit<RestorationFilters, "includeBaselineRestores">);

export type RestoreTrashOptions = {
  restoreTrash: {
    id: string | null;
    allMatching: boolean;
  } & RecoveryPolicy;
  dryRun: boolean;
  yes: boolean;
  json: boolean;
};
export type RestoreTrashRequest = RestoreTrashOptions & MaintenanceScope;
type Trashed = ReturnType<typeof readCandidate>;
type Entry = {
  id: string;
  action: "restore" | "skip";
  reason:
    | "eligible"
    | "missing"
    | "invalid"
    | "outOfScope"
    | "ageFilter"
    | "archiveFilter"
    | "duplicate"
    | "conflict"
    | "notSelected";
  integrity: "verified" | TrashProblem["code"] | "invalid-journal" | "missing";
  confirmedAt?: string;
  archives?: Pick<RestoredArchive, "id" | "status" | "verification">[];
  sha256?: string;
  targets: string[];
  trashedAt: string | null;
  bytes: number;
};

export type RecoveryReport = RecoveryPolicy & {
  status:
    "unchanged" | "planned" | "dry-run" | "blocked" | "cancelled" | "completed";
  blockedReason?: string;
  simulationId: string | null;
  selection: "id" | "all-matching" | "interactive";
  scope: { engines: string[]; version: string | null };
  entries: Entry[];
  summary: {
    total: number;
    selected: number;
    restored: number;
    skipped: number;
    invalid: number;
    duplicates: number;
    conflicts: number;
    bytes: number;
  };
  journal?: string;
};

export type TrashRestoreReport = Extract<
  RecoveryReport,
  { operation: "restore-trash" }
>;
export type RestorationRecoveryReport = Extract<
  RecoveryReport,
  { operation: "restore-restorations" }
>;

export function trashRestoreLines(result: RecoveryReport) {
  const s = result.summary;
  const journals = result.operation === "restore-restorations";
  return [
    (journals
      ? "Restore restoration journals · "
      : "Restore baseline trash · ") +
      result.status +
      " · " +
      s.total +
      " entries",
    "Scope · " +
      result.scope.engines.join(", ") +
      (result.scope.version ? " · " + result.scope.version : "") +
      (journals || result.olderThanDays === null
        ? ""
        : " · In trash longer than " + result.olderThanDays + " days"),
    ...(journals
      ? [
          result.sinceDays && "Restored within " + result.sinceDays + " days",
          result.trashedSinceDays &&
            "Trashed within " + result.trashedSinceDays + " days",
          result.archiveId && "Archive · " + result.archiveId,
        ].filter(Boolean)
      : []),
    s.selected +
      " selected · " +
      s.restored +
      " restored · " +
      s.bytes +
      (journals ? " journal bytes · " : " archive bytes · ") +
      s.skipped +
      " skipped",
    s.invalid +
      " invalid · " +
      s.duplicates +
      " duplicates · " +
      s.conflicts +
      " conflicts",
    ...result.entries.map((e) =>
      [
        e.action,
        e.id,
        e.reason,
        e.integrity,
        e.targets.join(", "),
        ...(e.confirmedAt ? ["Restored at " + e.confirmedAt] : []),
        e.trashedAt,
        e.bytes + " bytes",
        ...(e.archives ?? []).map((a) =>
          [a.id, a.status, a.verification].filter(Boolean).join(" "),
        ),
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    ...(result.blockedReason ? [result.blockedReason] : []),
    ...(result.journal
      ? [
          (journals ? "Recovery audit · " : "Restoration journal · ") +
            result.journal,
        ]
      : []),
  ];
}

function destinationIssue(
  project: Project,
  destination: string,
  active: string,
  archive: Pick<Trashed["archive"], "original">,
) {
  try {
    // A configured history file can itself be the active reference, even
    // when it is currently missing. Never recreate it through this command.
    if (project.path(destination).toLowerCase() === active.toLowerCase())
      return "conflict";
    const current = project.read(destination);
    if (current !== undefined)
      return current === archive.original ? "duplicate" : "conflict";
  } catch {
    return "conflict";
  }
}

// Keep the verified bytes for the final recheck. A journal is recovered
// independently of the current location of the archives it describes.
function readCandidate(
  project: Project,
  trash: string,
  id: string,
  journals: boolean,
) {
  if (!journals) {
    const item = readTrashed(project, trash, id);
    return { ...item, simulations: item.archive.baseline.report.simulations };
  }
  const item = readRestorationJournal(project, trash, id);
  return {
    ...item,
    ...readReceipt(
      project,
      trash,
      id,
      "stele-restoration-trash",
      item.archive,
      item.updatedAt,
    ),
  };
}

function inspect(
  project: Project,
  request: RestoreTrashRequest,
  paths: ReturnType<typeof baselinePaths>,
  history: string,
  trash: string,
  now: number,
) {
  const filters = request.restoreTrash;
  const { id } = filters;
  const journals = filters.operation === "restore-restorations";
  const ids = archiveIds(project, trash, true);
  const verify =
    journals && filters.verify && ids.length
      ? archiveVerifier(project, paths)
      : undefined;
  const candidates = new Map<string, Trashed>();
  const entries: Entry[] = [];
  for (const key of id ? [id] : ids) {
    const entry: Entry = {
      id: key,
      action: "skip",
      reason: "missing",
      integrity: "missing",
      targets: [],
      trashedAt: null,
      bytes: 0,
    };
    entries.push(entry);
    if (id && !ids.includes(id)) continue;
    let item: Trashed;
    try {
      item = readCandidate(project, trash, key, journals);
    } catch (error) {
      entry.reason = "invalid";
      entry.integrity =
        error instanceof TrashProblem
          ? error.code
          : journals
            ? "invalid-journal"
            : "invalid-archive";
      continue;
    }
    const { archive, movedAt, simulations: runs } = item;
    entry.integrity = "verified";
    entry.trashedAt = movedAt;
    entry.bytes = Buffer.byteLength(archive.original);
    entry.targets = runs.map(identity);
    if ("operation" in item) entry.confirmedAt = item.updatedAt;
    if (!archiveInScope(runs, request)) {
      entry.reason = "outOfScope";
      continue;
    }
    if (journals && "operation" in item) {
      if (
        !withinDays(item.updatedAt, filters.sinceDays, now) ||
        !withinDays(movedAt, filters.trashedSinceDays, now)
      ) {
        entry.reason = "ageFilter";
        continue;
      }
      const { archives } = item.operation;
      if (
        filters.archiveId &&
        !archives.some((a) => a.id === filters.archiveId)
      ) {
        entry.reason = "archiveFilter";
        continue;
      }
      entry.archives = archives
        .filter((a) => a.action === "restore")
        .map((a) => {
          const status = verify?.(a);
          return {
            id: a.id,
            ...(status ? { status } : {}),
            ...(a.verification ? { verification: a.verification } : {}),
          };
        });
    } else if (
      !journals &&
      !matchesTrashAge(movedAt, filters.olderThanDays, now)
    ) {
      entry.reason = "ageFilter";
      continue;
    }
    const issue = destinationIssue(
      project,
      history + "/" + key + ".json",
      paths.dest,
      archive,
    );
    if (issue) entry.reason = issue;
    else {
      entry.action = "restore";
      entry.reason = "eligible";
      candidates.set(key, item);
    }
  }
  entries.sort(trashOrder("trashed-at"));
  return { entries, candidates };
}

export async function selectTrashEntries(
  choices: Pick<Entry, "id" | "targets" | "trashedAt">[],
  ask: Ask,
  noun: "archive" | "journal" | "audit",
) {
  const title = {
    archive: "Baseline trash",
    journal: "Restoration trash",
    audit: "Audit trash",
  }[noun];
  const answer = (
    await ask(
      [
        title + " · newest first",
        ...choices.map(
          (e, i) =>
            i +
            1 +
            ". " +
            e.id +
            " · " +
            e.trashedAt +
            " · " +
            e.targets.join(", "),
        ),
        "Select " +
          noun +
          " numbers or IDs separated by commas (Enter to cancel): ",
      ].join("\n"),
    )
  )?.trim();
  if (!answer) return;
  const ids = new Set<string>();
  const available = new Set(choices.map((e) => e.id));
  for (const value of answer.split(",")) {
    const input = value.trim();
    const id = /^[1-9]\d*$/.test(input)
      ? choices[Number(input) - 1]?.id
      : input;
    if (!id || !available.has(id) || ids.has(id)) return new Set<string>();
    ids.add(id);
  }
  return ids;
}

export async function restoreTrash(
  project: Project,
  request: RestoreTrashRequest,
  simulation?: ReportData,
): Promise<RecoveryReport> {
  const paths = baselinePaths(project);
  const base = posix.dirname(paths.history);
  const { id, allMatching, ...policy } = request.restoreTrash;
  const journals = policy.operation === "restore-restorations";
  const history = journals ? posix.join(base, "restorations") : paths.history;
  const noun = journals ? "journal" : "archive";
  const active = journals ? undefined : project.read(paths.path);
  const { entries, candidates } = inspect(
    project,
    request,
    paths,
    history,
    posix.join(base, journals ? "restoration-trash" : "trash"),
    request.now ?? Date.now(),
  );
  let blocked = maintenanceBlock(request, simulation);
  const selection = id ? "id" : allMatching ? "all-matching" : "interactive";
  const choices = entries.filter((e) => e.action === "restore");
  let cancelled = false;
  if (id && !choices.length)
    blocked ??= "Cannot restore this " + noun + " · " + entries[0]!.reason;
  if (selection === "interactive" && choices.length && !blocked) {
    const chosen = await selectTrashEntries(choices, request.ask, noun);
    if (!chosen) cancelled = true;
    else if (!chosen.size)
      blocked = "Unknown or repeated " + noun + " selection.";
    for (const entry of choices)
      if (!chosen?.has(entry.id)) {
        entry.action = "skip";
        entry.reason = "notSelected";
      }
  }
  const selected = choices.filter((e) => e.action === "restore");
  const summary = {
    total: entries.length,
    selected: selected.length,
    restored: 0,
    skipped: entries.length - selected.length,
    invalid: entries.filter((e) => e.reason === "invalid").length,
    duplicates: entries.filter((e) => e.reason === "duplicate").length,
    conflicts: entries.filter((e) => e.reason === "conflict").length,
    bytes: selected.reduce((sum, e) => sum + e.bytes, 0),
  };
  const result: RecoveryReport = {
    ...policy,
    status: blocked
      ? "blocked"
      : cancelled
        ? "cancelled"
        : request.dryRun
          ? "dry-run"
          : "unchanged",
    ...(blocked ? { blockedReason: blocked } : {}),
    simulationId: simulation?.id ?? null,
    selection,
    scope: { engines: [...request.engines], version: request.version ?? null },
    entries,
    summary,
  };
  if (blocked || cancelled || request.dryRun || !selected.length) return result;
  if (!request.yes) {
    result.status = "planned";
    const answer = await request.ask(
      [
        ...trashRestoreLines(result),
        "Restore " +
          selected.length +
          (journals
            ? " journal(s) to restoration history and leave baselines and archives unchanged? [y/N] "
            : " archive(s) to history and leave the active baseline unchanged? [y/N] "),
      ].join("\n"),
    );
    if (!answer || !["y", "yes"].includes(answer.trim().toLowerCase())) {
      result.status = "cancelled";
      return result;
    }
  }
  // Existing conflicts can be skipped during planning. A change after
  // selection invalidates the entire confirmed batch before staging.
  const confirmedAt = await request.clock?.();
  const items = selected.map((e) => candidates.get(e.id)!);
  let unchanged = false;
  try {
    unchanged =
      request.configUnchanged() &&
      (journals || active === project.read(paths.path)) &&
      items.every(
        ({ id, archive, receipt }) =>
          project.read(archive.path) === archive.original &&
          project.read(receipt.path) === receipt.original &&
          project.read(history + "/" + id + ".json") === undefined,
      );
  } catch {
    // Unsafe paths or unreadable files also invalidate the confirmation.
  }
  if (!unchanged) {
    result.status = "blocked";
    result.blockedReason =
      (journals ? "Restoration journals, receipts" : "Baseline files") +
      " or configuration changed during review. Retry the command.";
    return result;
  }
  for (const item of items) stageRecovery(project, history, item);
  for (const entry of selected) entry.sha256 = candidates.get(entry.id)!.sha256;
  result.status = "completed";
  summary.restored = items.length;
  stageJournal(
    project,
    base,
    result,
    request.yes,
    confirmedAt === undefined ? undefined : new Date(confirmedAt).toISOString(),
  );
  return result;
}
