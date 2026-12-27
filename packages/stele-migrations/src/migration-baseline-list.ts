import type { Project } from "./project";
import {
  auditLines,
  listAudits,
  type AuditFilters,
  type AuditReport,
} from "./migration-audit";
import { planPruning } from "./migration-baseline-prune";
import {
  listRestorations,
  listRestorationTrash,
  restorationTable,
  type RestorationFilters,
  type RestorationPage,
} from "./migration-baseline-restorations";
import {
  decodeBaseline,
  identity,
  type ComparableReport,
} from "./migration-baseline";
import {
  archiveIds,
  baselinePaths,
  readArchive,
  trashFileBytes,
  trashOrder,
  type TrashSort,
  type TrashProblem,
} from "./migration-baseline-history";

export type ListOptions = {
  audits: AuditFilters | undefined;
  restorations: RestorationFilters | undefined;
  limit: number;
  offset: number;
  json: boolean;
  verbose: boolean;
  trash:
    | { sort: TrashSort; selectors: string[]; trashedSinceDays: number | null }
    | undefined;
};

type Scope = {
  comparisonId: string | undefined;
  engines: Set<string>;
  version: string | undefined;
  expected: string[];
  incomplete: boolean;
};

type Entry = {
  id: string;
  status: "active" | "available" | "invalid";
  compatibility: "compatible" | "partial" | "incompatible" | "unknown";
  missing: string[];
  targets: (Pick<
    ComparableReport["simulations"][number],
    "driver" | "engine" | "version"
  > & { sourceReportId: string; changed: boolean | null })[];
  operation: "update" | "restore" | null;
  updatedAt: string | null;
  previousId: string | null;
  restoredFromId: string | null;
  forced: boolean | null;
  reason: string | null;
};

export type BaselinePage =
  ReturnType<typeof listTrash> | ReturnType<typeof listHistory>;
export type ListingPage = BaselinePage | RestorationPage | AuditReport;

export function listBaselines(
  project: Project,
  scope: Scope,
  options: ListOptions,
) {
  if (options.audits)
    return listAudits(project, scope, options.audits, options);
  if (options.restorations && options.trash)
    return listRestorationTrash(
      project,
      scope,
      options.restorations,
      options,
      options.trash,
      planPruning(project, { ...scope, journals: true }),
    );
  if (options.restorations)
    return listRestorations(project, scope, options.restorations, options);
  return options.trash
    ? listTrash(project, scope, options, options.trash)
    : listHistory(project, scope, options);
}

function invalidEntry(id: string): Entry {
  return {
    id,
    status: "invalid",
    compatibility: "unknown",
    missing: [],
    targets: [],
    operation: null,
    updatedAt: null,
    previousId: null,
    restoredFromId: null,
    forced: null,
    reason: null,
  };
}

function describe(
  report: ComparableReport,
  scope: Scope,
  activeId: string | null,
): Entry | undefined {
  const selected = report.simulations.filter(
    (run) =>
      scope.engines.has(run.driver + "/" + run.engine) &&
      (!scope.version || run.version === scope.version),
  );
  if (!selected.length) return;
  const keys = new Set(selected.map(identity));
  const missing = scope.expected.filter((key) => !keys.has(key));
  const compatibility = scope.incomplete
    ? "unknown"
    : missing.length === scope.expected.length
      ? "incompatible"
      : !missing.length
        ? "compatible"
        : "partial";
  const d = report.decision;
  return {
    id: report.id,
    status: activeId === report.id ? "active" : "available",
    compatibility,
    missing,
    targets: selected.map(({ driver, engine, version, sourceReportId }) => ({
      driver,
      engine,
      version,
      sourceReportId: sourceReportId!,
      changed: d?.changed.has(identity({ driver, engine, version })) ?? null,
    })),
    operation: d?.operation ?? null,
    updatedAt: d?.updatedAt ?? null,
    previousId: d?.previousId ?? null,
    restoredFromId: d?.restoredFromId ?? null,
    forced: d?.forced ?? null,
    reason: d?.reason ?? null,
  };
}

function listHistory(
  project: Project,
  scope: Scope,
  { offset, limit }: ListOptions,
) {
  const { path, history, configured } = baselinePaths(project);
  const current = project.read(path);
  let activeId: string | null = null;
  if (current !== undefined) {
    try {
      activeId = decodeBaseline(current, configured ? "configured" : "active")
        .report.id;
    } catch {
      // Keep older snapshots available for inspection when current is broken.
    }
  }
  const activeStatus =
    current === undefined ? "missing" : activeId ? "active" : "invalid";
  const entries: Entry[] = [];
  let total = 0;
  function include() {
    return total++ >= offset && entries.length < limit;
  }
  for (const id of scope.engines.size ? archiveIds(project, history) : []) {
    let report: ComparableReport;
    try {
      report = readArchive(project, history, id).baseline.report;
    } catch {
      // An unreadable archive has no trustworthy scope. Identify it by ID
      // without copying file contents or parser errors into the output.
      if (include()) entries.push(invalidEntry(id));
      continue;
    }
    const entry = describe(report, scope, activeId);
    if (entry && include()) entries.push(entry);
  }
  return {
    schemaVersion: 1,
    activeId,
    activeStatus,
    total,
    offset,
    limit,
    entries,
  };
}

type TrashEntry = Omit<Entry, "status"> & {
  status: "recoverable" | "purge-eligible" | "invalid";
  integrity: "verified" | TrashProblem["code"];
  trashedAt: string | null;
  expiresAt: string | null;
  remainingDays: number | null;
  bytes: number;
  purgeEligible: boolean;
  purgeReason: string;
  restoreCommand: string | null;
};

function listTrash(
  project: Project,
  scope: Scope,
  { limit, offset }: ListOptions,
  { sort, selectors }: NonNullable<ListOptions["trash"]>,
) {
  const { result, trashEntries, trash, original, pinned } = planPruning(
    project,
    scope,
  );
  const {
    activeId,
    retention: { trashRetentionDays },
    blockedReason,
  } = result;
  const activeStatus =
    original === undefined ? "missing" : activeId ? "active" : "invalid";
  const entries: TrashEntry[] = [];
  const summary = { recoverable: 0, purgeEligible: 0, invalid: 0, bytes: 0 };
  for (const item of scope.engines.size ? trashEntries : []) {
    const { id, integrity } = item;
    if (item.integrity !== "verified") {
      // With no trusted scope, show the ID and diagnostic only.
      const bytes = trashFileBytes(project, trash, id);
      entries.push({
        ...invalidEntry(id),
        status: "invalid",
        integrity,
        trashedAt: null,
        expiresAt: null,
        remainingDays: null,
        bytes,
        purgeEligible: false,
        purgeReason: "invalid",
        restoreCommand: null,
      });
      summary.invalid++;
      summary.bytes += bytes;
      continue;
    }
    const entry = describe(item.record, scope, activeId);
    if (!entry) continue;
    const { movedAt, expiresAt, remainingDays, bytes } = item;
    const expiry = new Date(expiresAt);
    const purgeEligible = !blockedReason && item.reason === "eligible";
    const restoreCommand =
      entry.compatibility === "compatible" &&
      activeStatus !== "invalid" &&
      !pinned
        ? [
            "stele",
            "migration:review",
            ...(scope.version ? [scope.version] : []),
            "--simulate",
            "--report",
            "--restore-baseline",
            id,
            ...selectors,
          ].join(" ")
        : null;
    entries.push({
      ...entry,
      status: purgeEligible ? "purge-eligible" : "recoverable",
      integrity: "verified",
      trashedAt: movedAt,
      expiresAt: Number.isFinite(expiry.getTime())
        ? expiry.toISOString()
        : null,
      remainingDays,
      bytes,
      purgeEligible,
      purgeReason: blockedReason ? "blocked" : item.reason,
      restoreCommand,
    });
    summary.bytes += bytes;
    summary.recoverable++;
    if (purgeEligible) summary.purgeEligible++;
  }
  entries.sort(trashOrder(sort));
  return {
    schemaVersion: 1,
    trash: true as const,
    sort,
    trashRetentionDays,
    activeId,
    activeStatus,
    blockedReason,
    total: entries.length,
    offset,
    limit,
    summary,
    entries: entries.slice(offset, offset + limit),
  };
}

export function baselineTable(page: ListingPage, verbose: boolean) {
  if ("kind" in page)
    return page.kind === "audits"
      ? auditLines(page, verbose).join("\n")
      : restorationTable(page, verbose);
  const { activeId, activeStatus, offset, total, entries } = page;
  const trash = "trash" in page;
  const lines = [
    (trash ? "Baseline trash · " : "Baseline history · ") +
      total +
      (total === 1 ? " reference · " : " references · ") +
      entries.length +
      " shown · offset " +
      offset,
    "Active baseline · " + (activeId ?? activeStatus),
  ];
  if (trash) {
    const { summary: s, trashRetentionDays, blockedReason } = page;
    lines.push(
      `${s.recoverable} recoverable · ${s.purgeEligible} purge-eligible · ${s.invalid} invalid · ${s.bytes} bytes · ${trashRetentionDays} days retention`,
    );
    if (blockedReason) lines.push("Purge blocked · " + blockedReason);
  }
  if (!entries.length)
    return [
      ...lines,
      total
        ? "No entries on this page."
        : trash
          ? "No trash in this scope."
          : "No baseline history in this scope.",
    ].join("\n");
  const rows = trash
    ? [
        [
          "ID",
          "Status",
          "Integrity",
          "Trashed at",
          "Expires at",
          "Days left",
          "Driver/engine/version",
        ],
        ...page.entries.map((e) => [
          e.id,
          e.status,
          e.integrity,
          e.trashedAt ?? "—",
          e.expiresAt ?? "—",
          String(e.remainingDays ?? "—"),
          e.targets.map(identity).join(", ") || "—",
        ]),
      ]
    : [
        ["ID", "Operation", "Status", "Compatibility", "Driver/engine/version"],
        ...entries.map((e) => [
          e.id,
          e.operation ?? "—",
          e.status,
          e.compatibility,
          e.targets.map(identity).join(", ") || "—",
        ]),
      ];
  const widths = rows[0]!.map((_, i) =>
    rows.reduce((max, row) => Math.max(max, row[i]!.length), 0),
  );
  for (const [index, row] of rows.entries()) {
    lines.push(
      row
        .map((s, i) => (i === row.length - 1 ? s : s.padEnd(widths[i]!)))
        .join("  "),
    );
    const e = entries[index - 1];
    if (!verbose || !e) continue;
    if ("purgeReason" in e) {
      lines.push(
        `  Purge · ${e.purgeReason} · ${e.bytes} bytes · ${e.compatibility}`,
      );
      if (e.restoreCommand) lines.push("  " + e.restoreCommand);
    }
    if (e.status === "invalid") continue;
    lines.push(
      "  Updated · " +
        (e.updatedAt ?? "—") +
        " · Previous · " +
        (e.previousId ?? "—"),
    );
    if (e.restoredFromId) lines.push("  Restored from · " + e.restoredFromId);
    if (e.missing.length) lines.push("  Missing · " + e.missing.join(", "));
    lines.push(
      "  Forced · " +
        (e.forced === null ? "—" : e.forced ? "yes" : "no") +
        " · Reason · " +
        (e.reason ?? "—"),
    );
    for (const target of e.targets)
      lines.push(
        "  " +
          identity(target) +
          (target.changed === null
            ? ""
            : target.changed
              ? " · changed"
              : " · retained") +
          " · Source report · " +
          target.sourceReportId,
      );
  }
  return lines.join("\n");
}
