import { posix } from "node:path";
import type { Project } from "./project";
import { decodeBaseline, identity } from "./migration-baseline";
import {
  archiveDigest,
  archiveId,
  archiveIds,
  baselinePaths,
  readArchive,
  readTrashed,
  trashOrder,
  trashFileBytes,
  type TrashSort,
  TrashProblem,
  type ArchiveScope,
  type ArchiveTarget,
} from "./migration-baseline-history";
import type { TrashRestoreReport } from "./migration-baseline-restore-trash";
import type { planPruning } from "./migration-baseline-prune";

export type RestorationFilters = {
  verify: boolean;
  includeBaselineRestores: boolean;
  sinceDays: number | null;
  archiveId: string | null;
};

type Status = "available" | "active" | "trashed" | "missing" | "invalid";
export type RestoredArchive = {
  id: string;
  action: "restore" | "skip";
  reason: TrashRestoreReport["entries"][number]["reason"];
  targets: string[];
  bytes: number | null;
  sha256: string | null;
  status?: Status;
  verification?: "structural" | "sha256";
};
type Operation = {
  id: string;
  source: "restore-trash" | "restore-baseline";
  confirmedAt: string;
  confirmation: "interactive" | "yes" | null;
  simulationId: string | null;
  archives: RestoredArchive[];
};
type Journal = TrashRestoreReport & {
  id: string;
  schemaVersion: number;
  confirmedAt: string;
  confirmation: "interactive" | "yes";
};
const validId = (id: unknown): id is string =>
  typeof id === "string" && archiveId.test(id);
const validEngine = (key: unknown) =>
  typeof key === "string" &&
  /^(?:(?:orm|database)\/(?:sqlite|postgres|mysql)|mongodb\/mongodb)$/.test(
    key,
  );
const validVersion = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z0-9_][\w-]{0,127}$/.test(value);
function validTarget(key: unknown) {
  if (typeof key !== "string") return false;
  const index = key.lastIndexOf("/");
  return (
    index > 0 &&
    validEngine(key.slice(0, index)) &&
    validVersion(key.slice(index + 1))
  );
}

// Only copy validated fields from project files. Totals are recomputed
// after filtering, independently of the original journal's counters.
function decodeJournal(raw: string, id: string): Journal {
  const log = JSON.parse(raw) as Journal;
  if (
    log.schemaVersion !== 1 ||
    log.operation !== "restore-trash" ||
    log.status !== "completed" ||
    log.id !== id ||
    typeof log.confirmedAt !== "string" ||
    new Date(log.confirmedAt).toISOString() !== log.confirmedAt ||
    (log.confirmation !== "yes" && log.confirmation !== "interactive") ||
    (log.simulationId !== null && !validId(log.simulationId)) ||
    !Array.isArray(log.entries)
  )
    throw new Error("Invalid restoration journal");
  const ids = new Set<string>();
  let restored = 0;
  let bytes = 0;
  for (const entry of log.entries) {
    const { id, action, reason, targets, sha256 } = entry;
    if (
      !validId(id) ||
      ids.has(id) ||
      !Array.isArray(targets) ||
      !targets.every(validTarget) ||
      new Set(targets).size !== targets.length ||
      !Number.isSafeInteger(entry.bytes) ||
      entry.bytes < 0 ||
      (sha256 !== undefined &&
        (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)))
    )
      throw new Error("Invalid restoration entry");
    ids.add(id);
    if (action === "restore") {
      if (
        reason !== "eligible" ||
        entry.integrity !== "verified" ||
        !targets.length ||
        !entry.bytes
      )
        throw new Error("Invalid restored archive");
      restored++;
      bytes += entry.bytes;
    } else if (
      action !== "skip" ||
      ![
        "duplicate",
        "conflict",
        "invalid",
        "notSelected",
        "ageFilter",
        "outOfScope",
      ].includes(reason)
    ) {
      throw new Error("Invalid restoration outcome");
    }
  }
  if (
    !restored ||
    log.summary.restored !== restored ||
    log.summary.bytes !== bytes ||
    log.summary.total !== ids.size
  )
    throw new Error("Inconsistent restoration totals");
  return log;
}

function journalOperation(log: Journal): Operation {
  const archives: RestoredArchive[] = [];
  for (const { id, action, reason, targets, bytes, sha256 } of log.entries) {
    // A snapshot merely seen during selection was not part of this batch.
    if (
      action === "skip" &&
      reason !== "duplicate" &&
      reason !== "conflict" &&
      reason !== "invalid"
    )
      continue;
    archives.push({
      id,
      action,
      reason,
      targets,
      bytes,
      sha256: sha256 ?? null,
    });
  }
  return {
    id: log.id,
    source: "restore-trash",
    confirmedAt: log.confirmedAt,
    confirmation: log.confirmation,
    simulationId: log.simulationId,
    archives,
  };
}

// Never prune from the filtered listing. Even skipped targets are part of
// the journal, but only completed restores count towards a retention floor.
export function readRestorationJournal(
  project: Project,
  dir: string,
  id: string,
) {
  const path = dir + "/" + id + ".json";
  const original = project.read(path);
  if (original === undefined) throw new TrashProblem("orphan-receipt");
  const log = decodeJournal(original, id);
  const { scope, summary } = log;
  const restored = new Set<string>();
  const targets = new Map<string, ArchiveTarget>();
  if (
    !["id", "all-matching", "interactive"].includes(log.selection) ||
    (log.selection === "id" && summary.total !== 1) ||
    (log.olderThanDays !== null &&
      (!Number.isSafeInteger(log.olderThanDays) || log.olderThanDays <= 0)) ||
    !Array.isArray(scope.engines) ||
    !scope.engines.length ||
    !scope.engines.every(validEngine) ||
    (scope.version !== null && !validVersion(scope.version)) ||
    summary.restored !== summary.selected ||
    summary.skipped !== summary.total - summary.restored ||
    summary.invalid !==
      log.entries.filter((e) => e.reason === "invalid").length ||
    summary.duplicates !==
      log.entries.filter((e) => e.reason === "duplicate").length ||
    summary.conflicts !==
      log.entries.filter((e) => e.reason === "conflict").length
  )
    throw new Error("Inconsistent restoration journal");
  for (const entry of log.entries) {
    // A successful batch may have skipped an unreadable archive. Keep
    // that journal intact because the full scope cannot be established.
    if (entry.reason === "invalid" && !entry.targets.length)
      throw new TrashProblem("unknown-target");
    if (
      !entry.targets.length ||
      entry.integrity !== "verified" ||
      typeof entry.trashedAt !== "string" ||
      new Date(entry.trashedAt).toISOString() !== entry.trashedAt ||
      entry.reason === "invalid"
    )
      throw new Error("Unknown restoration target");
    for (const key of entry.targets) {
      // decodeJournal has validated each exact driver/engine/version key.
      const [driver, engine, version] = key.split("/") as [
        ArchiveTarget["driver"],
        ArchiveTarget["engine"],
        string,
      ];
      targets.set(key, { driver, engine, version });
      if (entry.action === "restore") {
        if (
          !scope.engines.includes(driver + "/" + engine) ||
          (scope.version !== null && scope.version !== version)
        )
          throw new Error("Restored target outside the recorded scope");
        restored.add(key);
      }
    }
  }
  return {
    id,
    archive: { path, original },
    updatedAt: log.confirmedAt,
    operation: journalOperation(log),
    simulations: [...targets.values()],
    restoredKeys: restored,
  };
}

function baselineOperations(project: Project, history: string) {
  const operations: Operation[] = [];
  for (const id of archiveIds(project, history)) {
    try {
      const d = readArchive(project, history, id).baseline.report.decision;
      if (!d?.recoveredFromTrash || !validId(d.restoredFromId)) continue;
      // Only the changed targets were restored. Other targets in the
      // resulting active snapshot were retained from an earlier baseline.
      operations.push({
        id,
        source: "restore-baseline",
        confirmedAt: d.updatedAt,
        confirmation: d.confirmation,
        simulationId: id,
        archives: [
          {
            id: d.restoredFromId,
            action: "restore",
            reason: "eligible",
            targets: [...d.changed],
            bytes: d.recoveredBytes,
            sha256: d.recoveredSha256,
          },
        ],
      });
    } catch {
      // An unreadable history file is not evidence of a trash restoration.
    }
  }
  return operations;
}

export function archiveVerifier(
  project: Project,
  paths: ReturnType<typeof baselinePaths>,
) {
  const trash = posix.join(posix.dirname(paths.history), "trash");
  let live: Set<string>;
  let trashed: Set<string>;
  try {
    live = new Set(archiveIds(project, paths.history));
    trashed = new Set(archiveIds(project, trash, true));
  } catch {
    // Archive verification is informational. An unsafe or unreadable
    // directory must never be followed or hide an independent journal.
    return (_entry: RestoredArchive): Status => "invalid";
  }
  let active:
    | {
        id: string;
        original: string;
        baseline: ReturnType<typeof decodeBaseline>;
      }
    | undefined;
  try {
    const original = project.read(paths.path);
    if (original !== undefined) {
      const baseline = decodeBaseline(original, "history");
      active = { id: baseline.report.id, original, baseline };
    }
  } catch {
    // An invalid active reference does not invalidate independent archives.
  }
  // The same archive can have several restoration events. Read the current
  // file once, then compare it separately with each event's evidence.
  type Current = {
    status: Status;
    digest?: string;
    bytes?: number;
    targets?: Set<string>;
  };
  const cache = new Map<string, Current>();
  function current(id: string): Current {
    try {
      if (trashed.has(id) && (live.has(id) || id === active?.id))
        return { status: "invalid" };
      const file = live.has(id)
        ? readArchive(project, paths.history, id)
        : trashed.has(id)
          ? readTrashed(project, trash, id).archive
          : active?.id === id
            ? active
            : undefined;
      if (!file) return { status: "missing" };
      if (
        file.baseline.report.baselineVersion !== 1 ||
        !file.baseline.report.decision
      )
        return { status: "invalid" };
      return {
        status:
          active?.id === id
            ? "active"
            : trashed.has(id)
              ? "trashed"
              : "available",
        digest: archiveDigest(file),
        bytes: Buffer.byteLength(file.original),
        targets: new Set(file.baseline.report.simulations.map(identity)),
      };
    } catch {
      return { status: "invalid" };
    }
  }
  return (entry: RestoredArchive): Status => {
    const file = cache.get(entry.id) ?? current(entry.id);
    cache.set(entry.id, file);
    const targets = file.targets;
    if (!targets) return file.status;
    entry.verification = entry.sha256 ? "sha256" : "structural";
    if (
      (entry.sha256 && entry.sha256 !== file.digest) ||
      (entry.bytes !== null && entry.bytes !== file.bytes) ||
      entry.targets.some((key) => !targets.has(key))
    )
      return "invalid";
    return file.status;
  };
}

function totals(archives: RestoredArchive[]) {
  const summary = {
    restored: 0,
    bytes: 0,
    unknownBytes: 0,
    conflicts: 0,
    duplicates: 0,
    anomalies: 0,
  };
  for (const archive of archives) {
    if (archive.action === "restore") {
      summary.restored++;
      if (archive.bytes === null) summary.unknownBytes++;
      else summary.bytes += archive.bytes;
      if (archive.status === "invalid" || archive.status === "missing")
        summary.anomalies++;
    } else if (archive.reason === "conflict") summary.conflicts++;
    else if (archive.reason === "duplicate") summary.duplicates++;
    else summary.anomalies++;
  }
  return summary;
}

export function withinDays(date: string, days: number | null, now: number) {
  return days === null || Date.parse(date) >= now - days * 86400000;
}

// Apply display filters only after the full journal has been assessed.
function selectRestoration(
  scope: ArchiveScope,
  filters: RestorationFilters,
  check: ReturnType<typeof archiveVerifier> | undefined,
  now: number,
) {
  return (operation: Operation) => {
    if (!withinDays(operation.confirmedAt, filters.sinceDays, now)) return;
    const archives: RestoredArchive[] = [];
    for (const archive of operation.archives) {
      if (filters.archiveId && archive.id !== filters.archiveId) continue;
      const targets = archive.targets.filter((key) => {
        const [driver, engine, version] = key.split("/");
        return (
          scope.engines.has(driver + "/" + engine) &&
          (!scope.version || scope.version === version)
        );
      });
      if (!targets.length && archive.reason !== "invalid") continue;
      const selected = { ...archive, targets };
      if (check && selected.action === "restore")
        selected.status = check(selected);
      archives.push(selected);
    }
    // Missing target information cannot establish a scope match.
    if (!archives.some((a) => a.targets.length)) return;
    return { ...operation, archives, summary: totals(archives) };
  };
}

export type RestorationPage =
  ReturnType<typeof listRestorations> | ReturnType<typeof listRestorationTrash>;
export function listRestorations(
  project: Project,
  scope: ArchiveScope,
  filters: RestorationFilters,
  { offset, limit }: { offset: number; limit: number },
) {
  const paths = baselinePaths(project);
  const dir = posix.join(posix.dirname(paths.history), "restorations");
  const operations: Operation[] = [];
  let invalidJournals = 0;
  if (scope.engines.size) {
    for (const id of archiveIds(project, dir)) {
      try {
        operations.push(
          journalOperation(
            decodeJournal(project.read(dir + "/" + id + ".json")!, id),
          ),
        );
      } catch {
        invalidJournals++;
      }
    }
    if (filters.includeBaselineRestores)
      operations.push(...baselineOperations(project, paths.history));
  }
  const check =
    filters.verify && operations.length
      ? archiveVerifier(project, paths)
      : undefined;
  const select = selectRestoration(scope, filters, check, Date.now());
  const entries = [];
  for (const operation of operations) {
    const entry = select(operation);
    if (entry) entries.push(entry);
  }
  entries.sort(
    (a, b) =>
      b.confirmedAt.localeCompare(a.confirmedAt) || b.id.localeCompare(a.id),
  );
  const summary = {
    operations: entries.length,
    invalidJournals,
    ...totals(entries.flatMap((e) => e.archives)),
  };
  summary.anomalies += invalidJournals;
  return {
    schemaVersion: 1,
    kind: "restorations" as const,
    ...filters,
    total: entries.length,
    offset,
    limit,
    summary,
    entries: entries.slice(offset, offset + limit),
  };
}

export function listRestorationTrash(
  project: Project,
  scope: ArchiveScope,
  filters: RestorationFilters,
  { offset, limit }: { offset: number; limit: number },
  {
    sort,
    trashedSinceDays,
  }: { sort: TrashSort; trashedSinceDays: number | null },
  {
    journalTrash,
    result,
    trash,
  }: Pick<ReturnType<typeof planPruning>, "journalTrash" | "result" | "trash">,
) {
  const items = scope.engines.size ? journalTrash : [];
  const now = Date.now();
  const check =
    filters.verify && items.length
      ? archiveVerifier(project, baselinePaths(project))
      : undefined;
  const select = selectRestoration(scope, filters, check, now);
  const entries = [];
  let invalid = 0;
  let purgeEligible = 0;
  let bytes = 0;
  for (const item of items) {
    const { id, integrity } = item;
    if (item.integrity !== "verified") {
      // Neither targets nor timestamps can be trusted. Show a diagnostic
      // in every selected scope, without reading any unverified details.
      const size = trashFileBytes(project, trash, id);
      entries.push({
        id,
        integrity,
        bytes: size,
        status: "invalid" as const,
        purgeEligible: false,
        purgeReason: "invalid",
        trashedAt: null,
        expiresAt: null,
        remainingDays: null,
        confirmedAt: null,
        archives: [],
      });
      invalid++;
      bytes += size;
      continue;
    }
    if (!withinDays(item.movedAt, trashedSinceDays, now)) continue;
    const operation = select(item.record);
    if (!operation) continue;
    const eligible = !result.blockedReason && item.reason === "eligible";
    const expiry = new Date(item.expiresAt);
    entries.push({
      ...operation,
      integrity: item.integrity,
      status: eligible ? ("purge-eligible" as const) : ("protected" as const),
      purgeEligible: eligible,
      purgeReason: result.blockedReason ? "blocked" : item.reason,
      trashedAt: item.movedAt,
      expiresAt: Number.isFinite(expiry.getTime())
        ? expiry.toISOString()
        : null,
      remainingDays: item.remainingDays,
      bytes: item.bytes,
    });
    bytes += item.bytes;
    if (eligible) purgeEligible++;
  }
  entries.sort(trashOrder(sort));
  const {
    bytes: archiveBytes,
    anomalies,
    ...counts
  } = totals(entries.flatMap((e) => e.archives));
  const operations = entries.length - invalid;
  return {
    schemaVersion: 1,
    kind: "restorations" as const,
    trash: true as const,
    ...filters,
    sort,
    trashedSinceDays,
    trashRetentionDays: result.retention.trashRetentionDays,
    blockedReason: result.blockedReason,
    total: entries.length,
    offset,
    limit,
    summary: {
      operations,
      protected: operations - purgeEligible,
      purgeEligible,
      invalid,
      bytes,
      archiveBytes,
      ...counts,
      anomalies: anomalies + invalid,
    },
    entries: entries.slice(offset, offset + limit),
  };
}

export function restorationTable(page: RestorationPage, verbose: boolean) {
  if ("trash" in page) return journalTrashTable(page, verbose);
  const { summary: s } = page;
  const lines = [
    "Restoration history · " +
      page.total +
      " operations · " +
      page.entries.length +
      " shown · offset " +
      page.offset,
    s.restored +
      " restored · " +
      s.bytes +
      " bytes · " +
      s.unknownBytes +
      " unknown sizes · " +
      s.conflicts +
      " conflicts · " +
      s.duplicates +
      " duplicates · " +
      s.anomalies +
      " anomalies",
  ];
  if (s.invalidJournals) lines.push(s.invalidJournals + " invalid journals");
  if (!page.entries.length) lines.push("No restorations on this page.");
  for (const op of page.entries) {
    lines.push(
      [
        op.confirmedAt,
        op.id,
        op.source,
        op.summary.restored + " restored",
        op.summary.bytes + " bytes",
        ...(page.verify
          ? op.archives.filter((a) => a.status).map((a) => a.status)
          : []),
      ].join(" · "),
    );
    if (!verbose) continue;
    lines.push(...operationDetails(op));
  }
  return lines.join("\n");
}

function operationDetails(op: Operation) {
  const lines: string[] = [];
  lines.push(
    "  Confirmation · " +
      (op.confirmation ?? "—") +
      " · Simulation · " +
      (op.simulationId ?? "—"),
  );
  for (const a of op.archives)
    lines.push(
      "  " +
        [
          a.id,
          a.action === "restore" ? "restored" : a.reason,
          a.targets.join(", "),
          a.status,
          a.verification,
          a.bytes === null ? "unknown size" : a.bytes + " bytes",
        ]
          .filter(Boolean)
          .join(" · "),
    );
  return lines;
}

function journalTrashTable(
  page: ReturnType<typeof listRestorationTrash>,
  verbose: boolean,
) {
  const { summary: s } = page;
  const lines = [
    `Restoration trash · ${page.total} journals · ${page.entries.length} shown · offset ${page.offset}`,
    `${s.protected} protected · ${s.purgeEligible} purge-eligible · ${s.invalid} invalid · ${s.bytes} bytes · ${page.trashRetentionDays} days retention`,
    `${s.restored} restored · ${s.archiveBytes} archive bytes · ${s.anomalies} anomalies`,
  ];
  if (page.blockedReason) lines.push("Purge blocked · " + page.blockedReason);
  if (!page.entries.length)
    lines.push("No trashed restoration journals on this page.");
  for (const entry of page.entries) {
    lines.push(
      [entry.id, entry.status, entry.integrity, entry.bytes + " bytes"].join(
        " · ",
      ),
    );
    if (entry.status === "invalid") continue;
    lines.push(
      `  Restored at ${entry.confirmedAt} · Trashed at ${entry.trashedAt}`,
      `  Expires at ${entry.expiresAt ?? "—"} · ${entry.remainingDays} days left · ${entry.purgeReason}`,
      "  " + [...new Set(entry.archives.flatMap((a) => a.targets))].join(", "),
    );
    if (verbose) lines.push(...operationDetails(entry));
    else if (page.verify)
      for (const a of entry.archives)
        if (a.status) lines.push("  " + a.id + " · " + a.status);
  }
  return lines.join("\n");
}
