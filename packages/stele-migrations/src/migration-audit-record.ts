import type { ArchiveTarget } from "./migration-baseline-history";

export const auditFolders = {
  "prune-baselines": "pruning",
  "empty-trash": "pruning",
  "prune-restorations": "restoration-pruning",
  "empty-restorations-trash": "restoration-pruning",
  "restore-restorations": "restoration-recoveries",
  "prune-audits": "audit-maintenance",
  "restore-audits": "audit-maintenance",
  "empty-audits-trash": "audit-maintenance",
} as const;
export type AuditOperation = keyof typeof auditFolders;
export type AuditRecord = {
  id: string;
  operation: AuditOperation;
  confirmedAt: string;
  confirmation: "interactive" | "yes";
  simulationId: string | null;
  targets: ArchiveTarget[];
  changedTargets: string[];
  changed: number;
  forced: boolean;
  complete: boolean;
};

type Fields = Record<string, unknown>;
function check(value: unknown): asserts value {
  if (!value) throw new Error("Invalid maintenance audit record.");
}
function fields(value: unknown): Fields {
  check(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Fields;
}
const validId = (id: unknown): id is string =>
  typeof id === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{8}$/.test(id);
const validDate = (value: unknown): value is string =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const validEngine = (value: unknown) =>
  typeof value === "string" &&
  /^(?:(?:orm|database)\/(?:sqlite|postgres|mysql)|mongodb\/mongodb)$/.test(
    value,
  );
const validVersion = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_][\w-]{0,127}$/.test(value);
const validDigest = (value: unknown) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const positive = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0;

function operationOf(value: unknown): AuditOperation {
  // Original baseline pruning reports predate the operation discriminator.
  if (value === undefined) return "prune-baselines";
  check(typeof value === "string" && Object.hasOwn(auditFolders, value));
  return value as AuditOperation;
}

function checkForce(log: Fields) {
  const { forced, reason } = log;
  check(typeof forced === "boolean");
  check(
    (reason === null && !forced) ||
      (typeof reason === "string" &&
        reason.trim() &&
        reason.length <= 500 &&
        !/[\p{Cc}\p{Zl}\p{Zp}]|:\/\//u.test(reason)),
  );
  return forced;
}

function checkRecovery(entry: Fields) {
  if (entry.action === "restore") {
    check(
      entry.reason === "eligible" &&
        entry.integrity === "verified" &&
        validDigest(entry.sha256) &&
        validDate(entry.confirmedAt) &&
        validDate(entry.trashedAt),
    );
  } else {
    check(
      entry.action === "skip" &&
        typeof entry.reason === "string" &&
        [
          "invalid",
          "duplicate",
          "conflict",
          "notSelected",
          "ageFilter",
          "archiveFilter",
          "outOfScope",
        ].includes(entry.reason),
    );
  }
}

const protectionReasons = [
  "active",
  "restored",
  "invalid",
  "outOfScope",
  "retention",
  "ageFilter",
  "gracePeriod",
  "purgeDisabled",
];
function checkPruning(entry: Fields, operation: AuditOperation) {
  const journals =
    operation === "prune-restorations" ||
    operation === "empty-restorations-trash";
  const empty =
    operation === "empty-trash" || operation === "empty-restorations-trash";
  const inTrash = entry.location === (journals ? "restoration-trash" : "trash");
  check(
    inTrash ||
      (!empty && entry.location === (journals ? "restorations" : "history")),
  );
  if (entry.action === "keep") {
    check(
      typeof entry.reason === "string" &&
        protectionReasons.includes(entry.reason),
    );
  } else {
    check(
      entry.action === (inTrash ? "purge" : "trash") &&
        entry.reason === "eligible",
    );
  }
  if (entry.reason !== "invalid" && (journals || empty)) {
    check(
      entry.integrity === "verified" &&
        (!inTrash || validDate(entry.trashedAt)),
    );
    if (journals) check(validDate(entry.confirmedAt));
  }
}

function checkTotals(log: Fields, restored: boolean, entries: Fields[]) {
  const summary = fields(log.summary);
  const count = (reason: string) =>
    entries.filter((e) => e.reason === reason).length;
  const totals = (action: string) => {
    const matches = entries.filter((e) => e.action === action);
    const bytes = matches.reduce((n, e) => n + Number(e.bytes), 0);
    check(Number.isSafeInteger(bytes));
    return { count: matches.length, bytes };
  };
  check(summary.total === entries.length);
  if (restored) {
    const done = totals("restore");
    check(
      typeof log.selection === "string" &&
        ["id", "all-matching", "interactive"].includes(log.selection) &&
        (log.selection !== "id" || entries.length === 1) &&
        summary.selected === done.count &&
        summary.restored === done.count &&
        summary.bytes === done.bytes &&
        summary.skipped === entries.length - done.count &&
        summary.invalid === count("invalid") &&
        summary.duplicates === count("duplicate") &&
        summary.conflicts === count("conflict"),
    );
    return;
  }
  const trash = totals("trash");
  const purge = totals("purge");
  const reasons = fields(summary.protectedBy);
  check(
    summary.trash === trash.count &&
      summary.trashBytes === trash.bytes &&
      summary.purge === purge.count &&
      summary.purgeBytes === purge.bytes &&
      summary.protected === entries.length - trash.count - purge.count &&
      Object.keys(reasons).every((k) => protectionReasons.includes(k)) &&
      protectionReasons.every(
        (k) => (Object.hasOwn(reasons, k) ? reasons[k] : 0) === count(k),
      ),
  );
}

// Keep only the validated metadata used by listing and retention. In particular,
// no path, user-supplied reason, or raw JSON parser diagnostic escapes here.
export function decodeAudit(raw: string, id: string): AuditRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid maintenance audit record.");
  }
  const log = fields(parsed);
  const { confirmedAt, confirmation, simulationId } = log;
  const operation = operationOf(log.operation);
  check(
    log.schemaVersion === 1 &&
      validId(id) &&
      log.id === id &&
      log.status === "completed" &&
      validDate(confirmedAt) &&
      (confirmation === "interactive" || confirmation === "yes") &&
      (simulationId === null || validId(simulationId)) &&
      Array.isArray(log.entries) &&
      log.entries.length,
  );
  const scope = fields(log.scope);
  check(
    Array.isArray(scope.engines) &&
      scope.engines.length &&
      scope.engines.every(validEngine) &&
      (scope.version === null || validVersion(scope.version)),
  );
  const engines = new Set(scope.engines);
  const compact = auditFolders[operation] === "audit-maintenance";
  const recovery = operation === "restore-restorations";
  const empty =
    operation === "empty-trash" || operation === "empty-restorations-trash";
  const forced = compact || empty ? checkForce(log) : false;
  if (empty) check(log.olderThanDays === null || positive(log.olderThanDays));
  const entries = log.entries.map(fields);
  const targets = new Map<string, ArchiveTarget>();
  const changedTargets = new Set<string>();
  const seen = new Set<string>();
  let changed = 0;
  let complete = true;
  for (const entry of entries) {
    const { action, bytes } = entry;
    check(
      validId(entry.id) &&
        Array.isArray(entry.targets) &&
        (bytes === 0 || positive(bytes)),
    );
    if (compact) {
      check(validDigest(entry.sha256));
      check(
        operation === "restore-audits"
          ? action === "restore"
          : action === "purge" ||
              (operation === "prune-audits" && action === "trash"),
      );
    } else if (recovery) checkRecovery(entry);
    else checkPruning(entry, operation);
    // A duplicate may be reported once in history and once in trash.
    const key =
      compact || recovery ? entry.id : entry.location + "/" + entry.id;
    check(!seen.has(key));
    seen.add(key);
    const effective = action !== "keep" && action !== "skip";
    if (effective) {
      check(bytes !== 0 && entry.targets.length);
      changed++;
    } else if (entry.reason === "invalid") {
      complete = false;
    } else check(entry.targets.length);
    for (const target of entry.targets) {
      check(typeof target === "string");
      const index = target.lastIndexOf("/");
      const pair = target.slice(0, index);
      const version = target.slice(index + 1);
      check(index > 0 && validEngine(pair) && validVersion(version));
      if (effective) {
        check(
          engines.has(pair) &&
            (scope.version === null || scope.version === version),
        );
        changedTargets.add(target);
      }
      const [driver, engine] = pair.split("/") as [
        ArchiveTarget["driver"],
        ArchiveTarget["engine"],
      ];
      targets.set(target, { driver, engine, version });
    }
  }
  check(changed);
  if (!compact) checkTotals(log, recovery, entries);
  return {
    id,
    operation,
    confirmedAt,
    confirmation,
    simulationId,
    targets: [...targets.values()],
    changedTargets: [...changedTargets],
    changed,
    forced,
    complete,
  };
}
