import type { Project } from "./project";
import {
  cleanupLines,
  runCleanup,
  type CleanupOptions,
  type CleanupRequest,
  type CleanupReport,
} from "./migration-cleanup";
import {
  auditLines,
  maintainAudits,
  type AuditOptions,
  type AuditRequest,
  type AuditReport,
} from "./migration-audit";
import type { ReportData } from "./migration-report";
import {
  pruneBaselines,
  pruningLines,
  type PruneOptions,
  type PruneRequest,
  type PruningReport,
} from "./migration-baseline-prune";
import {
  restoreTrash,
  trashRestoreLines,
  type RestoreTrashOptions,
  type RestoreTrashRequest,
  type RecoveryReport,
} from "./migration-baseline-restore-trash";

export type MaintenanceOptions =
  PruneOptions | RestoreTrashOptions | AuditOptions | CleanupOptions;
export type MaintenanceRequest =
  PruneRequest | RestoreTrashRequest | AuditRequest | CleanupRequest;
export type MaintenanceResult =
  PruningReport | RecoveryReport | AuditReport | CleanupReport;

export async function runMaintenance(
  project: Project,
  request: MaintenanceRequest,
  simulation?: ReportData,
): Promise<MaintenanceResult> {
  if (request.clock) request = { ...request, now: await request.clock() };
  if ("cleanup" in request) return runCleanup(project, request, simulation);
  if ("audit" in request) return maintainAudits(project, request, simulation);
  return "restoreTrash" in request
    ? restoreTrash(project, request, simulation)
    : pruneBaselines(project, request, simulation);
}

export function maintenanceLines(result: MaintenanceResult) {
  if ("kind" in result)
    return result.kind === "cleanup"
      ? cleanupLines(result)
      : auditLines(result);
  const lines =
    result.operation === "restore-trash" ||
    result.operation === "restore-restorations"
      ? trashRestoreLines(result)
      : pruningLines(result);
  if (result.status === "blocked" || result.status === "cancelled") {
    const journals =
      result.operation === "restore-restorations" ||
      result.operation === "prune-restorations" ||
      result.operation === "empty-restorations-trash";
    lines.push(
      journals ? "No restoration journals changed." : "No baselines changed.",
    );
  }
  return lines;
}
