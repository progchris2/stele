import { posix } from "node:path";
import type { Project } from "./project";
import type { ReportData } from "./migration-report";
import {
  auditFolders,
  decodeAudit,
  type AuditOperation,
  type AuditRecord,
} from "./migration-audit-record";
import { identity } from "./migration-baseline";
import {
  archiveDigest,
  archiveIds,
  archiveInScope,
  baselinePaths,
  journalId,
  maintenanceBlock,
  matchesTrashAge,
  readReceipt,
  stageRecovery,
  trashFileBytes,
  trashOrder,
  trashReceipt,
  TrashProblem,
  type ArchiveScope,
  type MaintenanceScope,
  type TrashSort,
} from "./migration-baseline-history";
import { retentionSettings } from "./migration-baseline-prune";
import { withinDays } from "./migration-baseline-restorations";
import { selectTrashEntries } from "./migration-baseline-restore-trash";

export type AuditFilters = {
  auditOperation: AuditOperation | null;
  sinceDays: number | null;
  trashedSinceDays: number | null;
};
type AuditMutation = AuditFilters & {
  operation: "prune-audits" | "restore-audits" | "empty-audits-trash";
  id: string | null;
  allMatching: boolean;
  keep: number | undefined;
  olderThanDays: number | null;
  forced: boolean;
  reason: string | null;
};
export type AuditOptions = {
  audit: AuditMutation;
  dryRun: boolean;
  yes: boolean;
  json: boolean;
};
export type AuditRequest = AuditOptions &
  MaintenanceScope & {
    purgeExpired?: boolean;
  };
type Listing = AuditFilters & {
  operation: "list-audits";
  trash: boolean;
  sort: TrashSort;
  offset: number;
  limit: number;
};
type Query = Listing | AuditMutation;
type Action = "keep" | "trash" | "purge" | "restore";
type Integrity =
  "verified" | "invalid-audit" | "conflict" | TrashProblem["code"];
type Entry = {
  id: string;
  operation: AuditOperation | null;
  location: string;
  confirmation: AuditRecord["confirmation"] | null;
  simulationId: string | null;
  confirmedAt: string | null;
  forced: boolean | null;
  changed: number | null;
  integrity: Integrity;
  targets: string[];
  bytes: number;
  action: Action;
  reason: string;
  trashedAt: string | null;
  expiresAt: string | null;
  remainingDays: number | null;
  purgeEligible: boolean;
};

function summarize(entries: Entry[]) {
  const summary = {
    total: entries.length,
    protected: 0,
    invalid: 0,
    bytes: 0,
    trash: 0,
    purge: 0,
    restored: 0,
    selected: 0,
    trashBytes: 0,
    purgeBytes: 0,
    purgeEligible: 0,
  };
  for (const entry of entries) {
    summary.bytes += entry.bytes;
    if (entry.integrity !== "verified") summary.invalid++;
    if (entry.purgeEligible) summary.purgeEligible++;
    if (entry.action === "keep") {
      if (entry.reason !== "eligible") summary.protected++;
      continue;
    }
    summary.selected++;
    if (entry.action === "trash") {
      summary.trash++;
      summary.trashBytes += entry.bytes;
    } else if (entry.action === "purge") {
      summary.purge++;
      summary.purgeBytes += entry.bytes;
    }
  }
  return summary;
}

export type AuditReport = AuditFilters & {
  schemaVersion: 1;
  kind: "audits";
  operation: Query["operation"];
  status:
    | "listed"
    | "planned"
    | "dry-run"
    | "unchanged"
    | "completed"
    | "cancelled"
    | "blocked";
  trash: boolean;
  scope: { engines: string[]; version: string | null };
  retention: ReturnType<typeof retentionSettings>;
  total: number;
  summary: ReturnType<typeof summarize>;
  entries: Entry[];
  sort?: TrashSort | "confirmed-at";
  offset?: number;
  limit?: number;
  selection?: "id" | "all-matching" | "interactive";
  forced?: boolean;
  reason?: string | null;
  olderThanDays?: number | null;
  simulationId?: string | null;
  blockedReason?: string;
  journal?: string;
};

const trashFolder = "audit-trash";
const day = 86400000;
type File = {
  location: string;
  record: AuditRecord;
  archive: { path: string; original: string };
  trashed?: ReturnType<typeof readReceipt>;
};
type Problem = {
  id: string;
  location: string;
  integrity: Integrity;
  bytes: number;
};

// Audit IDs share one trash namespace. Check collisions across all live
// directories before counting any record towards a retention minimum.
function scan(project: Project, base: string) {
  const files: File[] = [];
  const problems: Problem[] = [];
  const seen = new Map<string, number>();
  const fingerprint = [];
  for (const location of new Set([
    ...Object.values(auditFolders),
    trashFolder,
  ])) {
    const folder = posix.join(base, location);
    const trash = location === trashFolder;
    for (const id of archiveIds(project, folder, trash)) {
      seen.set(id, (seen.get(id) ?? 0) + 1);
      const path = posix.join(folder, id + ".json");
      try {
        const original = project.read(path);
        if (original === undefined) throw new TrashProblem("orphan-receipt");
        const record = decodeAudit(original, id);
        if (!trash && auditFolders[record.operation] !== location)
          throw new Error("Wrong audit source");
        if (!record.complete) throw new TrashProblem("unknown-target");
        const archive = { path, original };
        const trashed = trash
          ? readReceipt(
              project,
              folder,
              id,
              "stele-audit-trash",
              archive,
              record.confirmedAt,
            )
          : undefined;
        files.push({
          location,
          record,
          archive,
          ...(trashed ? { trashed } : {}),
        });
        fingerprint.push([
          path,
          archiveDigest(archive),
          trashed && archiveDigest(trashed.receipt),
        ]);
      } catch (error) {
        const integrity =
          error instanceof TrashProblem ? error.code : "invalid-audit";
        problems.push({
          id,
          location,
          integrity,
          bytes: trashFileBytes(project, folder, id),
        });
        fingerprint.push([path, integrity]);
      }
    }
  }
  const verified: File[] = [];
  for (const file of files) {
    const { record, location, archive, trashed } = file;
    if (seen.get(record.id) === 1) {
      verified.push(file);
      continue;
    }
    const conflicts =
      trashed &&
      !files.some(
        (other) =>
          !other.trashed &&
          other.record.id === record.id &&
          other.archive.original === archive.original,
      );
    problems.push({
      id: record.id,
      location,
      integrity: conflicts ? "conflict" : "duplicate",
      bytes:
        Buffer.byteLength(archive.original) +
        (trashed ? Buffer.byteLength(trashed.receipt.original) : 0),
    });
  }
  verified.sort(
    (a, b) =>
      b.record.confirmedAt.localeCompare(a.record.confirmedAt) ||
      b.record.id.localeCompare(a.record.id),
  );
  return { verified, problems, fingerprint: JSON.stringify(fingerprint) };
}

function invalidEntry({ id, location, integrity, bytes }: Problem): Entry {
  return {
    id,
    location,
    integrity,
    bytes,
    operation: null,
    confirmedAt: null,
    confirmation: null,
    simulationId: null,
    forced: null,
    changed: null,
    targets: [],
    action: "keep",
    reason: "invalid",
    trashedAt: null,
    expiresAt: null,
    remainingDays: null,
    purgeEligible: false,
  };
}

function plan(
  project: Project,
  scope: ArchiveScope & Pick<AuditRequest, "purgeExpired">,
  query: Query,
  simulation?: ReportData,
) {
  const base = posix.dirname(baselinePaths(project).history);
  const { verified, problems, fingerprint } = scan(project, base);
  const listing = query.operation === "list-audits";
  const restore = query.operation === "restore-audits";
  const empty = query.operation === "empty-audits-trash";
  const prune = query.operation === "prune-audits";
  const trash = listing ? query.trash : restore || empty;
  const retention = retentionSettings(
    project.settings.simulation.comparison?.auditRetention,
    prune
      ? { keep: query.keep, olderThanDays: query.olderThanDays ?? undefined }
      : {},
  );
  const now = scope.now ?? Date.now();
  const blockedReason = maintenanceBlock(scope, simulation);
  const newer = new Map<string, number>();
  const entries: Entry[] = [];
  const candidates = new Map<string, File>();
  const wanted = (id: string, inTrash: boolean) =>
    scope.engines.size > 0 &&
    (prune || inTrash === trash) &&
    (!restore || !query.id || query.id === id);
  for (const file of verified) {
    const { record, archive, trashed, location } = file;
    const { id, operation, targets, confirmedAt } = record;
    if (query.auditOperation && operation !== query.auditOperation) continue;
    const key = (target: string) => operation + "/" + target;
    const retained = targets.some((target) => {
      const policy = retention.engines[target.engine];
      return (
        (newer.get(key(identity(target))) ?? 0) < policy.keep ||
        now - Date.parse(confirmedAt) <= policy.olderThanDays * day
      );
    });
    // A skipped target still constrains the file's scope, but it cannot
    // replace a record of an actual change for that target.
    if (!trashed)
      for (const target of record.changedTargets) {
        const k = key(target);
        newer.set(k, (newer.get(k) ?? 0) + 1);
      }
    if (!wanted(id, !!trashed)) continue;
    const matches = targets.filter((t) => archiveInScope([t], scope));
    const timeMatches =
      withinDays(confirmedAt, query.sinceDays, now) &&
      (!trashed || withinDays(trashed.movedAt, query.trashedSinceDays, now));
    if (listing && (!matches.length || !timeMatches)) continue;
    const expiry = trashed
      ? Date.parse(trashed.movedAt) + retention.trashRetentionDays * day
      : null;
    let reason = "eligible";
    if (matches.length !== targets.length) reason = "outOfScope";
    else if (!timeMatches) reason = "ageFilter";
    else if (!restore && retained) reason = "retention";
    else if (
      empty &&
      trashed &&
      !matchesTrashAge(trashed.movedAt, query.olderThanDays, now)
    )
      reason = "ageFilter";
    else if (
      !restore &&
      expiry !== null &&
      expiry > now &&
      !(empty && query.forced)
    )
      reason = "gracePeriod";
    else if (blockedReason) reason = "blocked";
    else if (trashed && !restore && scope.purgeExpired === false)
      reason = "purgeDisabled";
    const eligible = reason === "eligible";
    const action: Action =
      listing || !eligible
        ? "keep"
        : restore
          ? "restore"
          : trashed
            ? "purge"
            : "trash";
    const entry: Entry = {
      id,
      operation,
      location,
      confirmedAt,
      confirmation: record.confirmation,
      simulationId: record.simulationId,
      forced: record.forced,
      changed: record.changed,
      integrity: "verified",
      reason,
      action,
      targets: (listing ? matches : targets).map(identity),
      bytes:
        Buffer.byteLength(archive.original) +
        (trashed ? Buffer.byteLength(trashed.receipt.original) : 0),
      trashedAt: trashed?.movedAt ?? null,
      expiresAt:
        expiry !== null && Number.isFinite(new Date(expiry).getTime())
          ? new Date(expiry).toISOString()
          : null,
      remainingDays:
        expiry === null ? null : Math.max(0, Math.ceil((expiry - now) / day)),
      purgeEligible: !!trashed && !restore && eligible,
    };
    entries.push(entry);
    if (action !== "keep") candidates.set(id, file);
  }
  if (trash) entries.sort(trashOrder(listing ? query.sort : "trashed-at"));
  // An untrusted file has no reliable scope. Give a diagnostic only.
  for (const problem of problems) {
    if (wanted(problem.id, problem.location === trashFolder))
      entries.push(invalidEntry(problem));
  }
  const result: AuditReport = {
    schemaVersion: 1,
    kind: "audits",
    operation: query.operation,
    trash,
    status: listing ? "listed" : "unchanged",
    scope: { engines: [...scope.engines], version: scope.version ?? null },
    auditOperation: query.auditOperation,
    sinceDays: query.sinceDays,
    trashedSinceDays: query.trashedSinceDays,
    retention,
    total: entries.length,
    summary: summarize(entries),
    entries: listing
      ? entries.slice(query.offset, query.offset + query.limit)
      : entries,
    ...(blockedReason ? { blockedReason } : {}),
  };
  if (listing) {
    result.sort = trash ? query.sort : "confirmed-at";
    result.limit = query.limit;
    result.offset = query.offset;
  } else {
    result.simulationId = simulation?.id ?? null;
    result.forced = query.forced;
    result.reason = query.reason;
    result.olderThanDays = query.olderThanDays;
    if (restore)
      result.selection = query.id
        ? "id"
        : query.allMatching
          ? "all-matching"
          : "interactive";
  }
  return { base, fingerprint, result, candidates };
}

export function listAudits(
  project: Project,
  scope: ArchiveScope,
  filters: AuditFilters,
  options: {
    limit: number;
    offset: number;
    trash: { sort: TrashSort } | undefined;
  },
) {
  return plan(project, scope, {
    ...filters,
    operation: "list-audits",
    trash: !!options.trash,
    sort: options.trash?.sort ?? "trashed-at",
    limit: options.limit,
    offset: options.offset,
  }).result;
}

export function auditLines(report: AuditReport, verbose = true) {
  const { summary: s, scope } = report;
  const lines = [
    "Migration audits · " +
      report.operation +
      " · " +
      report.status +
      " · " +
      report.total +
      " records · " +
      s.bytes +
      " bytes",
    "Scope · " +
      scope.engines.join(", ") +
      (scope.version ? " · " + scope.version : ""),
    s.protected +
      " protected · " +
      s.invalid +
      " invalid · " +
      s.purgeEligible +
      " purge-eligible",
  ];
  if (report.auditOperation) lines.push("Operation · " + report.auditOperation);
  if (report.sinceDays)
    lines.push("Confirmed in the last " + report.sinceDays + " days");
  if (report.trashedSinceDays)
    lines.push("Trashed in the last " + report.trashedSinceDays + " days");
  if (report.operation === "list-audits") {
    lines.push(
      (report.trash ? "Trash" : "History") +
        " · " +
        report.sort +
        " · " +
        report.entries.length +
        " shown · offset " +
        report.offset,
    );
  } else if (report.operation === "restore-audits") {
    lines.push(s.selected + " selected · " + s.restored + " restored");
  } else {
    const done = report.status === "completed";
    lines.push(
      s.trash +
        (done ? " moved to trash · " : " to trash · ") +
        s.purge +
        (done ? " permanently deleted · " : " to permanently delete · ") +
        s.purgeBytes +
        " purge bytes",
    );
    if (report.forced) lines.push("Grace period overridden · " + report.reason);
  }
  for (const entry of report.entries) {
    lines.push(
      [
        entry.id,
        entry.operation,
        entry.confirmedAt,
        entry.integrity,
        entry.action,
        entry.reason,
        entry.bytes + " bytes",
      ]
        .filter(Boolean)
        .join(" · "),
    );
    if (entry.trashedAt)
      lines.push(
        "  Trashed at " +
          entry.trashedAt +
          " · Expires at " +
          (entry.expiresAt ?? "—") +
          " · " +
          entry.remainingDays +
          " days left",
      );
    if (verbose && entry.operation)
      lines.push(
        "  " +
          [
            entry.location,
            entry.confirmation,
            entry.forced ? "forced" : null,
            entry.simulationId,
            entry.changed + " changes",
            entry.targets.join(", "),
          ]
            .filter(Boolean)
            .join(" · "),
      );
  }
  if (report.journal) lines.push("Audit record · " + report.journal);
  if (report.blockedReason) lines.push(report.blockedReason);
  if (report.status === "cancelled" || report.status === "blocked")
    lines.push("No audits changed.");
  return lines;
}

// Only the affected IDs and validated targets enter the new audit. Never
// embed the source documents or recursively copy earlier audit trails.
function stageChanges(
  project: Project,
  base: string,
  result: AuditReport,
  candidates: Map<string, File>,
  yes: boolean,
  now = Date.now(),
) {
  const confirmedAt = new Date(now).toISOString();
  const id = journalId(confirmedAt);
  const changes = [];
  for (const entry of result.entries) {
    if (entry.action === "keep") continue;
    const { archive, record, trashed } = candidates.get(entry.id)!;
    const bytes = Buffer.byteLength(archive.original);
    changes.push({
      id: entry.id,
      action: entry.action,
      targets: entry.targets,
      bytes,
      sha256: archiveDigest(archive),
    });
    if (entry.action === "restore" && trashed) {
      stageRecovery(project, posix.join(base, auditFolders[record.operation]), {
        id: entry.id,
        archive,
        receipt: trashed.receipt,
      });
      result.summary.restored++;
    } else if (entry.action === "purge" && trashed) {
      project.remove(archive.path, archive.original);
      project.remove(trashed.receipt.path, trashed.receipt.original);
    } else if (entry.action === "trash" && !trashed) {
      const path = posix.join(base, trashFolder, entry.id);
      project.create(path + ".json", archive.original);
      const receipt = trashReceipt(
        "stele-audit-trash",
        entry.id,
        archive,
        confirmedAt,
      );
      project.create(
        path + ".receipt.json",
        JSON.stringify(receipt, null, 2) + "\n",
      );
      project.remove(archive.path, archive.original);
    } else throw new Error("Invalid audit action");
  }
  const journal = {
    schemaVersion: 1,
    id,
    confirmedAt,
    confirmation: yes ? "yes" : "interactive",
    operation: result.operation,
    status: "completed",
    scope: result.scope,
    simulationId: result.simulationId,
    forced: result.forced,
    reason: result.reason,
    entries: changes,
  };
  result.journal = posix.join(base, auditFolders["prune-audits"], id + ".json");
  project.create(result.journal, JSON.stringify(journal, null, 2) + "\n");
  result.status = "completed";
}

export function prepareAuditMaintenance(
  project: Project,
  request: AuditRequest,
  simulation?: ReportData,
) {
  const { base, fingerprint, result, candidates } = plan(
    project,
    request,
    request.audit,
    simulation,
  );
  // Protected records count towards retention, so check the entire inventory.
  function unchanged() {
    try {
      return scan(project, base).fingerprint === fingerprint;
    } catch {
      return false;
    }
  }
  function stage(confirmedAt?: number) {
    if (
      request.dryRun ||
      result.blockedReason ||
      (result.status !== "unchanged" && result.status !== "planned") ||
      !result.summary.selected
    )
      return;
    stageChanges(project, base, result, candidates, request.yes, confirmedAt);
  }
  return { result, unchanged, stage };
}

export async function maintainAudits(
  project: Project,
  request: AuditRequest,
  simulation?: ReportData,
): Promise<AuditReport> {
  const { audit, ask } = request;
  const prepared = prepareAuditMaintenance(project, request, simulation);
  const { result } = prepared;
  function block(reason: string) {
    result.status = "blocked";
    result.blockedReason = reason;
    return result;
  }
  if (result.blockedReason) return block(result.blockedReason);
  if (audit.id && !result.summary.selected) {
    const entry = result.entries[0];
    const reason =
      entry?.reason === "invalid" ? entry.integrity : entry?.reason;
    return block(
      "Cannot recover this audit · " + (reason ?? "missing or filtered"),
    );
  }
  if (!result.summary.selected) {
    if (request.dryRun) result.status = "dry-run";
    return result;
  }
  if (result.selection === "interactive") {
    const choices = result.entries.filter((e) => e.action === "restore");
    const chosen = await selectTrashEntries(choices, ask, "audit");
    for (const entry of choices)
      if (!chosen?.has(entry.id)) {
        entry.action = "keep";
        entry.reason = "notSelected";
      }
    result.summary = summarize(result.entries);
    if (!chosen) {
      result.status = "cancelled";
      return result;
    }
    if (!chosen.size) return block("Unknown or repeated audit selection.");
  }
  if (request.dryRun) {
    result.status = "dry-run";
    return result;
  }
  if (!request.yes) {
    result.status = "planned";
    const prompt = result.selection
      ? "Recover the selected audit records?"
      : audit.operation === "empty-audits-trash"
        ? "Permanently delete " +
          result.summary.purge +
          " audit record(s) and their receipts? This cannot be undone."
        : "Move " +
          result.summary.trash +
          " audit(s) to trash and permanently delete " +
          result.summary.purge +
          " audit(s) and their receipts?";
    const answer = await ask(
      [...auditLines(result), prompt + " [y/N] "].join("\n"),
    );
    if (!answer || !["y", "yes"].includes(answer.trim().toLowerCase())) {
      result.status = "cancelled";
      return result;
    }
  }
  const confirmedAt = await request.clock?.();
  let unchanged = false;
  try {
    unchanged = request.configUnchanged() && prepared.unchanged();
  } catch {
    // A missing or unreadable directory also invalidates confirmation.
  }
  if (!unchanged)
    return block(
      "Audit files or configuration changed during review. Retry the command.",
    );
  prepared.stage(confirmedAt);
  return result;
}
