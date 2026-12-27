import type { Project } from "./project";
import type { ReportData } from "./migration-report";
import type { MaintenanceScope } from "./migration-baseline-history";
import {
  preparePruning,
  pruningLines,
  type PruningReport,
} from "./migration-baseline-prune";
import {
  prepareAuditMaintenance,
  auditLines,
  type AuditReport,
} from "./migration-audit";

export type CleanupOptions = {
  cleanup: {
    trigger: "command" | "report" | "schedule";
    purgeExpired: boolean;
  };
  dryRun: boolean;
  yes: boolean;
  json: boolean;
};
export type CleanupRequest = CleanupOptions & MaintenanceScope;
export type CleanupReport = CleanupOptions["cleanup"] & {
  recovery?: "pending" | "resumed" | "replayed";
  schemaVersion: 1;
  kind: "cleanup";
  operation: "cleanup";
  status: PruningReport["status"];
  simulationId: string | null;
  scope: PruningReport["scope"];
  blockedReason?: string;
  summary: {
    total: number;
    protected: number;
    invalid: number;
    trash: number;
    purge: number;
    trashBytes: number;
    purgeBytes: number;
  };
  baselines: PruningReport;
  restorations: PruningReport;
  audits: AuditReport;
};

export function cleanupLines(report: CleanupReport) {
  const { summary, status } = report;
  return [
    "Migration cleanup · " + report.trigger + " · " + status,
    ...(report.recovery ? ["Cleanup recovery · " + report.recovery] : []),
    report.purgeExpired
      ? "Expired trash may be permanently deleted."
      : "Permanent deletion disabled.",
    ...pruningLines(report.baselines),
    ...pruningLines(report.restorations),
    ...auditLines(report.audits),
    summary.protected +
      " protected · " +
      summary.invalid +
      " invalid · " +
      summary.trash +
      (status === "completed" ? " moved to trash · " : " to trash · ") +
      summary.purge +
      (status === "completed"
        ? " permanently deleted"
        : " to permanently delete"),
    ...(report.blockedReason ? [report.blockedReason] : []),
    ...(status === "blocked" || status === "cancelled"
      ? ["No cleanup changes written."]
      : []),
  ];
}

// Plan all families against the same initial inventory. Journals written by
// this batch must never count towards its own audit retention minimum.
export async function runCleanup(
  project: Project,
  request: CleanupRequest,
  simulation?: ReportData,
): Promise<CleanupReport> {
  const { cleanup, ...common } = request;
  // A selected driver can have no matching migrations for this version.
  // Never apply a successful simulation of another driver to that history.
  const engines = simulation
    ? new Set(
        simulation.simulations
          .map((run) => run.driver + "/" + run.engine)
          .filter((key) => request.engines.has(key)),
      )
    : request.engines;
  const options = { ...common, engines, purgeExpired: cleanup.purgeExpired };
  const baselines = preparePruning(project, options, simulation);
  const restorations = preparePruning(
    project,
    { ...options, journals: true },
    simulation,
  );
  const audits = prepareAuditMaintenance(
    project,
    {
      ...options,
      audit: {
        operation: "prune-audits",
        id: null,
        allMatching: false,
        auditOperation: null,
        sinceDays: null,
        trashedSinceDays: null,
        keep: undefined,
        olderThanDays: null,
        forced: false,
        reason: null,
      },
    },
    simulation,
  );
  const plans = [baselines, restorations, audits];
  const summary = {
    total: 0,
    protected: 0,
    invalid: 0,
    trash: 0,
    purge: 0,
    trashBytes: 0,
    // Historical baseline summaries only count the archive itself.
    purgeBytes: baselines.purgeReceiptBytes,
  };
  for (const { result } of plans) {
    const s = result.summary;
    summary.total += s.total;
    summary.protected += s.protected;
    summary.invalid += "invalid" in s ? s.invalid : s.protectedBy.invalid;
    summary.trash += s.trash;
    summary.trashBytes += s.trashBytes;
    summary.purge += s.purge;
    summary.purgeBytes += s.purgeBytes;
  }
  const report: CleanupReport = {
    schemaVersion: 1,
    kind: "cleanup",
    operation: "cleanup",
    ...cleanup,
    status: "unchanged",
    simulationId: simulation?.id ?? null,
    scope: baselines.result.scope,
    summary,
    baselines: baselines.result,
    restorations: restorations.result,
    audits: audits.result,
  };

  function mark(
    status: "planned" | "dry-run" | "cancelled" | "blocked",
    message?: string,
  ) {
    report.status = status;
    if (message) report.blockedReason = message;
    for (const { result } of plans)
      if (status !== "planned" || result.summary.trash || result.summary.purge)
        result.status = status;
    return report;
  }
  for (const { result } of plans)
    if (result.blockedReason) return mark("blocked", result.blockedReason);
  if (request.dryRun) return mark("dry-run");
  if (!summary.trash && !summary.purge) return report;
  if (!request.yes) {
    mark("planned");
    const answer = await request.ask(
      [
        ...cleanupLines(report),
        "Confirm cleanup of all three histories?" +
          (summary.purge ? " Permanent deletion cannot be undone." : "") +
          " [y/N] ",
      ].join("\n"),
    );
    if (!answer || !["y", "yes"].includes(answer.trim().toLowerCase()))
      return mark("cancelled");
  }
  // Failed simulations still publish their reports, so even staging an
  // earlier family before the final checks could cause a partial cleanup.
  const confirmedAt = await request.clock?.();
  let unchanged = false;
  try {
    unchanged =
      request.configUnchanged() && plans.every((plan) => plan.unchanged());
  } catch {
    // An unreadable input invalidates confirmation too.
  }
  if (!unchanged)
    return mark(
      "blocked",
      "Cleanup files or configuration changed during review. Retry the command.",
    );
  for (const plan of plans) plan.stage(confirmedAt);
  report.status = "completed";
  return report;
}
