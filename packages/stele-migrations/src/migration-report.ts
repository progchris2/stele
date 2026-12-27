import { relative } from "node:path";
import { Project } from "./project";
import type { PersistenceDriver } from "./config";
import type { SampleOptions } from "./migration-sample";
import type { SimulationTarget } from "./migration-simulate";
import {
  elapsed,
  SimulationTrace,
  type SimulationResult,
  type Status,
} from "./migration-report-data";
import { renderReport } from "./migration-report-html";
import {
  identity,
  readBaseline,
  selectBaseline,
  type Baseline,
  type ComparisonScope,
} from "./migration-baseline";
import type { BaselineUpdate } from "./migration-baseline-update";
import type { PruningReport } from "./migration-baseline-prune";
import type { AuditReport } from "./migration-audit";
import type { CleanupReport } from "./migration-cleanup";
import type { CleanupJournal } from "./migration-cleanup-journal";
import type {
  TrashRestoreReport,
  RestorationRecoveryReport,
} from "./migration-baseline-restore-trash";
import {
  runMaintenance,
  maintenanceLines,
  type MaintenanceOptions,
  type MaintenanceRequest,
} from "./migration-baseline-maintenance";
import {
  baselineTable,
  type BaselinePage,
  type ListingPage,
  type ListOptions,
} from "./migration-baseline-list";
import type { RestorationPage } from "./migration-baseline-restorations";
import {
  compareReports,
  comparisonLines,
  type CompareOptions,
  type Comparison,
} from "./migration-compare";

function summarize(runs: SimulationResult[]) {
  const passed = runs.filter((r) => r.status === "passed").length;
  return {
    total: runs.length,
    passed,
    failed: runs.length - passed,
    rows: runs.reduce((sum, r) => sum + r.rows, 0),
    masked: runs.reduce((sum, r) => sum + r.masking.values, 0),
    sampled: runs.reduce((sum, r) => sum + r.sampled, 0),
    related: runs.reduce((sum, r) => sum + r.related, 0),
  };
}

export type ReportData = {
  schemaVersion: 1;
  id: string;
  startedAt: string;
  durationMs: number;
  status: Status;
  sampling: { source: "application" | "dedicated"; limit: number } | null;
  summary: ReturnType<typeof summarize>;
  engines: (ReturnType<typeof summarize> & {
    engine: SimulationTarget["engine"];
  })[];
  simulations: SimulationResult[];
  pruning?: PruningReport;
  trashRestore?: TrashRestoreReport;
  restorationRecovery?: RestorationRecoveryReport;
  baselines?: BaselinePage;
  restorations?: RestorationPage;
  audits?: AuditReport;
  cleanup?: CleanupReport;
  comparison?: Comparison;
  baselineComparison?: Comparison;
  requestedComparison?: Comparison;
  restore?: {
    archiveId: string;
    previousId: string | null;
    missing: string[];
    advisoryPrevious: boolean;
  };
  overrideRequested?: boolean;
};

type ReportOptions = ComparisonScope & {
  list: ListOptions | undefined;
  maintenance: MaintenanceOptions | undefined;
  sample: SampleOptions | undefined;
  compare: CompareOptions | undefined;
};

export class MigrationReport {
  listing?: ListingPage;
  private readonly start = performance.now();
  private readonly startedAt = new Date().toISOString();
  private readonly runs: SimulationResult[] = [];
  private readonly files: Project;
  private readonly dir: string;
  private readonly baseline?: Baseline;
  constructor(
    project: Project,
    dir: string,
    private readonly options: ReportOptions,
    update: BaselineUpdate | undefined,
    private readonly assertHeld?: () => Promise<void>,
  ) {
    // Reports are independent of migration edits. Publish them even if the
    // review transaction must be discarded or the user requested a dry run.
    this.files = new Project(project.root, project.settings);
    this.dir = relative(project.root, project.path(dir)).replaceAll("\\", "/");
    if (
      this.dir.toLowerCase().split("/").includes(".git") ||
      [...this.dir].some((ch) => ch.charCodeAt(0) < 32)
    )
      throw new Error("Invalid --report-dir");
    for (const name of ["report.html", "report.json", ".gitignore"])
      project.path(this.dir + "/latest/" + name);
    const active = project.settings.simulation.comparison?.baseline;
    if (
      active &&
      project.path(active).toLowerCase() ===
        project.path(this.dir + "/latest/report.json").toLowerCase()
    )
      throw new Error(
        "Choose a --report-dir that will not overwrite the active baseline.",
      );
    const { compare } = options;
    if (compare && (compare.path || (!update?.previous && !update?.candidate)))
      this.baseline = readBaseline(project, this.dir, compare.path);
  }

  get size() {
    return this.runs.length;
  }

  get comparisonId() {
    return this.baseline?.report.id;
  }

  async capture(
    driver: PersistenceDriver,
    engine: SimulationTarget["engine"],
    version: string | null,
    work: (trace: SimulationTrace) => Promise<string>,
  ) {
    const trace = new SimulationTrace(driver, engine, version);
    this.runs.push(trace.result);
    try {
      const result = await work(trace);
      trace.finish("passed");
      return result;
    } catch (error) {
      trace.finish("failed", error);
      if (error instanceof Error && error.message.includes(" · cancelled"))
        throw error;
      return undefined;
    }
  }

  invalidHistory(
    driver: PersistenceDriver,
    engine: SimulationTarget["engine"],
    version?: string,
  ) {
    const trace = new SimulationTrace(driver, engine, version ?? null);
    trace.finish("failed");
    trace.result.failure = {
      stage: "discovery",
      message:
        "Check migration history, project configuration and pending review files.",
    };
    this.runs.push(trace.result);
  }

  async publish(
    update?: BaselineUpdate,
    approving = false,
    maintenance?: MaintenanceRequest,
    journal?: CleanupJournal,
  ) {
    const summary = summarize(this.runs);
    const { sample } = this.options;
    const id =
      this.startedAt.replaceAll(":", "-") +
      "-" +
      crypto.randomUUID().slice(0, 8);
    const report: ReportData = {
      schemaVersion: 1,
      id,
      startedAt: this.startedAt,
      durationMs: elapsed(this.start),
      status: summary.failed ? "failed" : "passed",
      sampling: sample
        ? {
            source: sample.application ? "application" : "dedicated",
            limit: sample.limit,
          }
        : null,
      summary,
      engines: [...new Set(this.runs.map((r) => r.engine))].map((engine) => ({
        engine,
        ...summarize(this.runs.filter((r) => r.engine === engine)),
      })),
      simulations: this.runs,
    };
    if (this.listing) {
      if (!("kind" in this.listing)) report.baselines = this.listing;
      else if (this.listing.kind === "audits") report.audits = this.listing;
      else report.restorations = this.listing;
    }
    const compare = (baseline: Baseline, strict: boolean, selected: boolean) =>
      compareReports(
        selected ? selectBaseline(baseline, report, this.options) : baseline,
        report,
        this.files.settings.simulation.comparison,
        strict,
      );
    if (this.baseline) {
      const requested = compare(
        this.baseline,
        !!this.options.compare?.strict,
        !!this.baseline.report.baselineVersion,
      );
      if (update?.candidate) report.requestedComparison = requested;
      else report.comparison = requested;
    }
    if (update?.candidate) {
      const candidate = compare(update.candidate, update.options.strict, true);
      report.comparison = candidate;
      // A new run is normally informational. During a restore its absence
      // means we have no archived measurements for the requested target.
      const missing = candidate.entries
        .filter((e) => !e.previous)
        .map(identity);
      report.restore = {
        archiveId: update.candidate.report.id,
        previousId: update.previous?.report.id ?? null,
        missing,
        advisoryPrevious: !approving,
      };
      if (missing.length) {
        candidate.blocked = true;
        report.status = "failed";
      }
    }
    if (update?.previous) {
      const delta = compare(update.previous, update.options.strict, true);
      if (report.comparison) report.baselineComparison = delta;
      else report.comparison = delta;
    }
    if (
      report.comparison?.blocked ||
      report.requestedComparison?.blocked ||
      (report.baselineComparison?.blocked && !report.restore?.advisoryPrevious)
    ) {
      if (
        update?.options.force &&
        !approving &&
        report.status === "passed" &&
        summary.total
      )
        report.overrideRequested = true;
      else report.status = "failed";
    }
    const maintenanceResult =
      maintenance && (await runMaintenance(this.files, maintenance, report));
    if (maintenanceResult) {
      if ("kind" in maintenanceResult) {
        if (maintenanceResult.kind === "cleanup")
          report.cleanup = maintenanceResult;
        else report.audits = maintenanceResult;
      } else if (maintenanceResult.operation === "restore-trash")
        report.trashRestore = maintenanceResult;
      else if (maintenanceResult.operation === "restore-restorations")
        report.restorationRecovery = maintenanceResult;
      else report.pruning = maintenanceResult;
      if (
        maintenanceResult.status === "blocked" ||
        maintenanceResult.status === "cancelled"
      )
        report.status = "failed";
    }
    const documents = {
      "report.json": JSON.stringify(report, null, 2) + "\n",
      "report.html": renderReport(report),
    };
    const marker =
      "# Generated by stele migration:review\n/.gitignore\n/report.json\n/report.html\n";
    for (const folder of [id, "latest"]) {
      const base = this.dir + "/" + folder + "/";
      const owned =
        folder === "latest" && this.files.read(base + ".gitignore") === marker;
      if (!owned) this.files.create(base + ".gitignore", marker);
      for (const [name, content] of Object.entries(documents)) {
        const path = base + name;
        const old = owned ? this.files.read(path) : undefined;
        if (old === undefined) this.files.create(path, content);
        else this.files.edit(path, old, content);
      }
    }
    if (
      journal &&
      report.cleanup &&
      !maintenance?.dryRun &&
      report.status === "passed"
    ) {
      await journal.publish(this.files, report.cleanup);
    } else {
      await this.assertHeld?.();
      this.files.finish(false);
    }
    const lines = [
      "Simulation report · " +
        summary.passed +
        " passed · " +
        summary.failed +
        " failed",
      ...this.runs
        .filter((r) => r.failure)
        .map((r) =>
          [r.driver, r.engine, r.version, r.failure!.stage, r.failure!.message]
            .filter(Boolean)
            .join(" · "),
        ),
      ...(report.restore
        ? [
            "Restore candidate · " + report.restore.archiveId,
            ...report.restore.missing.map(
              (key) => "Missing baseline archive entry for " + key,
            ),
          ]
        : []),
      ...(report.comparison ? comparisonLines(report.comparison) : []),
      ...(report.baselineComparison
        ? [
            report.restore?.advisoryPrevious
              ? "Active baseline · informational only"
              : "Active baseline",
            ...comparisonLines(report.baselineComparison),
          ]
        : []),
      ...(report.requestedComparison
        ? [
            "Explicit comparison",
            ...comparisonLines(report.requestedComparison),
          ]
        : []),
      ...(report.overrideRequested
        ? ["Comparison override requested for the baseline only."]
        : []),
      this.dir + "/latest/report.html",
      this.dir + "/latest/report.json",
      "Archive · " + this.dir + "/" + id,
      ...(maintenanceResult ? maintenanceLines(maintenanceResult) : []),
      ...(this.listing && !this.options.list?.json
        ? [baselineTable(this.listing, !!this.options.list?.verbose)]
        : []),
    ];
    if (report.status === "failed") {
      if (maintenance?.json && maintenanceResult)
        process.stdout.write(JSON.stringify(maintenanceResult, null, 2) + "\n");
      if (this.listing && this.options.list?.json)
        process.stdout.write(JSON.stringify(this.listing, null, 2) + "\n");
      throw new Error(
        lines.join("\n") +
          (maintenanceResult ? "" : "\nNo approvals recorded."),
      );
    }
    return { report, maintenanceResult, message: lines.join("\n") };
  }
}
