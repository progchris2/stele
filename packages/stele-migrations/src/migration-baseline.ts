import type { Project } from "./project";
import type { ReportData } from "./migration-report";
import type { SimulationResult } from "./migration-report-data";

export const defaultBaseline = ".stele/baselines/migrations/current.json";
type Table = SimulationResult["tables"][number];
export type ComparableRun = Pick<
  SimulationResult,
  | "driver"
  | "engine"
  | "version"
  | "status"
  | "durationMs"
  | "rows"
  | "sampled"
  | "related"
  | "changes"
> & {
  sampling?: ReportData["sampling"];
  sourceReportId?: string;
  cleanup: Pick<SimulationResult["cleanup"][number], "name" | "status">[];
  tables: (Pick<Table, "name" | "source" | "rows"> & {
    fields: Pick<
      Table["fields"][number],
      "name" | "masked" | "nulls" | "missing"
    >[];
  })[];
  relationships: Pick<
    SimulationResult["relationships"][number],
    "from" | "to" | "unresolved"
  >[];
};
export type ComparableReport = Pick<ReportData, "id" | "sampling"> & {
  simulations: ComparableRun[];
  baselineVersion?: 1;
  decision?: ReturnType<typeof archiveDecision>;
};
export type Baseline = {
  source: "explicit" | "configured" | "active" | "latest" | "history";
  report: ComparableReport;
};

export function identity(
  run: Pick<ComparableRun, "driver" | "engine" | "version">,
) {
  return [run.driver, run.engine, run.version].join("/");
}

export type ComparisonScope = {
  all: boolean;
  allDialects: boolean;
  version: string | undefined;
};

// A consolidated baseline also contains historical versions and engines
// outside the requested scope. Still flag missing drivers on --all and
// missing dialects on --all-dialects.
export function selectBaseline(
  baseline: Baseline,
  current: ComparableReport,
  scope: ComparisonScope,
): Baseline {
  const keys = new Set(current.simulations.map(identity));
  const drivers = new Set(current.simulations.map((r) => r.driver));
  const engines = new Set(
    current.simulations.map((r) => r.driver + "/" + r.engine),
  );
  const simulations = baseline.report.simulations.filter((r) => {
    if (keys.has(identity(r))) return true;
    if (scope.version && r.version !== scope.version) return false;
    if (!keys.size) return true;
    if (!drivers.has(r.driver)) return scope.all;
    return scope.allDialects && !engines.has(r.driver + "/" + r.engine);
  });
  return {
    source: baseline.source,
    report: { ...baseline.report, simulations },
  };
}

const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const status = (value: string) => value === "passed" || value === "failed";
const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[\w.-]{1,128}$/.test(id);
const validSample = (sample: ReportData["sampling"]) =>
  sample === null ||
  (["application", "dedicated"].includes(sample.source) &&
    count(sample.limit) &&
    sample.limit >= 1 &&
    sample.limit <= 10000);

// Check every value consumed by the comparator. Previously rendered findings,
// free-form diagnostics and extra fields never become part of the next report.
function validRun(r: ComparableRun) {
  if (
    !r ||
    !(r.driver === "mongodb"
      ? r.engine === "mongodb"
      : (r.driver === "database" || r.driver === "orm") &&
        ["sqlite", "postgres", "mysql"].includes(r.engine)) ||
    !(
      r.version === null ||
      (typeof r.version === "string" &&
        /^[A-Za-z0-9_][\w-]{0,127}$/.test(r.version))
    ) ||
    !status(r.status) ||
    !Number.isFinite(r.durationMs) ||
    r.durationMs < 0 ||
    ![r.rows, r.sampled, r.related].every(count)
  )
    return false;
  if (
    !Array.isArray(r.cleanup) ||
    !r.cleanup.every(
      (step) => typeof step.name === "string" && status(step.status),
    )
  )
    return false;
  if (
    !Array.isArray(r.changes) ||
    !r.changes.every(
      (c) =>
        typeof c.name === "string" &&
        typeof c.kind === "string" &&
        ["added", "removed", "changed"].includes(c.action) &&
        [c.before, c.after].every((v) => v === null || typeof v === "string"),
    )
  )
    return false;
  if (
    !Array.isArray(r.relationships) ||
    !r.relationships.every(
      (link) =>
        typeof link.from === "string" &&
        typeof link.to === "string" &&
        (link.unresolved === null || count(link.unresolved)),
    )
  )
    return false;
  if (
    !Array.isArray(r.tables) ||
    new Set(r.tables.map((t) => t.name)).size !== r.tables.length
  )
    return false;
  return r.tables.every(
    (t) =>
      typeof t.name === "string" &&
      ["fixture", "sample", "generated", "unused"].includes(t.source) &&
      count(t.rows) &&
      Array.isArray(t.fields) &&
      t.fields.every(
        (f) =>
          typeof f.name === "string" &&
          [f.masked, f.nulls, f.missing].every(count) &&
          f.masked + f.nulls + f.missing <= t.rows,
      ),
  );
}

// History is project input. Expose only the fields needed for inspection,
// never a nested comparison, diagnostics or unchecked terminal text.
function archiveDecision(value: unknown, id: string, runs: ComparableRun[]) {
  const d = value as Record<string, unknown>;
  // Snapshots from before the restore command had no operation field.
  const operation = d.operation ?? "update";
  const restoredFromId = operation === "restore" ? d.restoredFromId : null;
  if (
    (operation !== "update" && operation !== "restore") ||
    d.simulationId !== id ||
    typeof d.updatedAt !== "string" ||
    new Date(d.updatedAt).toISOString() !== d.updatedAt ||
    (d.previousId !== null && !validId(d.previousId)) ||
    (restoredFromId !== null && !validId(restoredFromId)) ||
    (operation === "restore" && restoredFromId === null) ||
    !Array.isArray(d.targets) ||
    typeof d.forced !== "boolean" ||
    (d.reason !== null &&
      (typeof d.reason !== "string" ||
        d.reason.length > 500 ||
        /[\p{Cc}\p{Zl}\p{Zp}]|:\/\//u.test(d.reason)))
  )
    throw new Error("Invalid baseline decision");
  const changed = new Set(d.targets.map(identity));
  if (
    !changed.size ||
    changed.size !== d.targets.length ||
    runs.filter((run) => changed.has(identity(run))).length !== changed.size
  )
    throw new Error("Invalid baseline targets");
  return {
    operation,
    changed,
    updatedAt: d.updatedAt,
    previousId: d.previousId,
    restoredFromId,
    recoveredFromTrash:
      operation === "restore" && d.recoveredFromTrash === true,
    confirmation:
      d.confirmation === "yes" || d.confirmation === "interactive"
        ? d.confirmation
        : null,
    recoveredBytes:
      typeof d.recoveredBytes === "number" && count(d.recoveredBytes)
        ? d.recoveredBytes
        : null,
    recoveredSha256:
      typeof d.recoveredSha256 === "string" &&
      /^[0-9a-f]{64}$/.test(d.recoveredSha256)
        ? d.recoveredSha256
        : null,
    reason: d.reason,
    forced: d.forced,
  } as const;
}

function parseBaseline(text: string, history: boolean): ComparableReport {
  const data = JSON.parse(text) as ComparableReport &
    Pick<ReportData, "status" | "schemaVersion">;
  const { id, sampling, simulations } = data;
  if (
    data.schemaVersion !== 1 ||
    !validId(id) ||
    !status(data.status) ||
    !validSample(sampling) ||
    !Array.isArray(simulations) ||
    !simulations.length ||
    !simulations.every(validRun) ||
    (data.baselineVersion !== undefined &&
      (data.baselineVersion !== 1 ||
        data.status !== "passed" ||
        !simulations.every(
          (r) =>
            r.status === "passed" &&
            r.version !== null &&
            r.cleanup.every((step) => step.status === "passed") &&
            validId(r.sourceReportId) &&
            r.sampling !== undefined &&
            validSample(r.sampling),
        ))) ||
    new Set(simulations.map(identity)).size !== simulations.length
  )
    throw new Error("Invalid report");
  return {
    id,
    sampling,
    simulations,
    ...(history && data.decision !== undefined
      ? { decision: archiveDecision(data.decision, id, simulations) }
      : {}),
    ...(data.baselineVersion === 1 ? { baselineVersion: 1 } : {}),
  };
}

export function decodeBaseline(
  text: string,
  source: Baseline["source"],
): Baseline {
  try {
    return { source, report: parseBaseline(text, source === "history") };
  } catch {
    // A JSON parser can echo portions of its input.
    throw new Error(
      "Invalid comparison baseline. Expected a version 1 simulation report with unique runs.",
    );
  }
}

export function readBaseline(
  project: Project,
  dir: string,
  explicit: string | undefined,
): Baseline {
  const pinned = project.settings.simulation.comparison?.baseline;
  const latest = dir + "/latest/report.json";
  if (!explicit && !pinned) {
    const active = project.read(defaultBaseline);
    if (active !== undefined) return decodeBaseline(active, "active");
  }
  const path = explicit ?? pinned ?? latest;
  const source = explicit ? "explicit" : pinned ? "configured" : "latest";
  if (source === "configured" && project.path(path) === project.path(latest))
    throw new Error(
      "Use an archive or a separate JSON file for the pinned baseline.",
    );
  const text = project.read(path);
  if (text === undefined)
    throw new Error(
      source === "latest"
        ? "No comparison baseline. Run migration:review --simulate --report once without --compare."
        : "Missing comparison baseline. Check the selected project JSON file.",
    );
  return decodeBaseline(text, source);
}
