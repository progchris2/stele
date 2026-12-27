import {
  comparisonSeverity,
  type MigrationComparison,
  type ComparisonRule,
  type Severity,
} from "./config";
import {
  identity,
  type Baseline,
  type ComparableReport,
  type ComparableRun,
} from "./migration-baseline";

export type CompareOptions = { path: string | undefined; strict: boolean };
type Target = Pick<ComparableRun, "driver" | "engine" | "version">;
type Finding = Target & {
  rule: ComparisonRule | "added" | "recovered";
  severity: Severity;
  message: string;
};
type Metrics = ReturnType<typeof metrics>;
type Entry = Target & {
  previous: Metrics | null;
  current: Metrics | null;
  durationChangePercent: number | null;
  maskingChangePoints: number | null;
  timingSkipped: string | null;
};
export type Comparison = {
  baseline: { source: Baseline["source"]; id: string };
  strict: boolean;
  blocked: boolean;
  summary: Record<Severity | "matched" | "added" | "missing", number>;
  entries: Entry[];
  findings: Finding[];
};

const round = (value: number) => Math.round(value * 100) / 100;

function metrics(run: ComparableRun) {
  let eligible = 0,
    masked = 0;
  for (const table of run.tables) {
    if (table.source !== "sample") continue;
    for (const field of table.fields) {
      eligible += table.rows - field.nulls - field.missing;
      masked += field.masked;
    }
  }
  const checked = run.relationships.filter((r) => r.unresolved !== null);
  return {
    status: run.status,
    durationMs: run.durationMs,
    rows: run.rows,
    sampled: run.sampled,
    related: run.related,
    maskingCoveragePercent: eligible ? (100 * masked) / eligible : null,
    unresolved: checked.length
      ? checked.reduce((sum, r) => sum + r.unresolved!, 0)
      : null,
    cleanup: run.cleanup.length
      ? run.cleanup.every((s) => s.status === "passed")
        ? "passed"
        : "failed"
      : null,
  };
}

function schema(run: ComparableRun) {
  // Compare the contents independently of traversal order and never copy
  // descriptions from an external report into the new HTML or terminal.
  return run.changes
    .map((c) => JSON.stringify([c.kind, c.name, c.action, c.before, c.after]))
    .sort()
    .join("\n");
}
function fixtureProfile(run: ComparableRun) {
  return run.tables
    .map((t) => JSON.stringify([t.name, t.source]))
    .sort()
    .join("\n");
}
function differentVolume(
  before: ComparableRun,
  after: ComparableRun,
  threshold: number,
) {
  const differs = (a: number, b: number) =>
    Math.abs(a - b) * 100 > a * threshold;
  if (
    differs(before.rows, after.rows) ||
    differs(before.sampled, after.sampled) ||
    differs(before.related, after.related)
  )
    return true;
  const previous = new Map(before.tables.map((t) => [t.name, t.rows]));
  return after.tables.some(
    (t) => previous.has(t.name) && differs(previous.get(t.name)!, t.rows),
  );
}

export function compareReports(
  baseline: Baseline,
  current: ComparableReport,
  config: MigrationComparison = {},
  strict = false,
): Comparison {
  const prior = baseline.report;
  const old = new Map(prior.simulations.map((r) => [identity(r), r]));
  const next = new Map(current.simulations.map((r) => [identity(r), r]));
  const summary = {
    matched: 0,
    added: 0,
    missing: 0,
    info: 0,
    warning: 0,
    critical: 0,
  };
  const findings: Finding[] = [];
  const entries: Entry[] = [];
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const before = old.get(key),
      after = next.get(key);
    const { driver, engine, version } = (after ?? before)!;
    const target = { driver, engine, version };
    const override = config.engines?.[engine];
    const policy = { ...config, ...override };
    const levels = {
      ...comparisonSeverity,
      ...config.severity,
      ...override?.severity,
    };
    const add = (rule: Finding["rule"], message: string) => {
      const severity =
        rule === "added" || rule === "recovered" ? "info" : levels[rule];
      findings.push({ ...target, rule, severity, message });
      summary[severity]++;
    };
    const previous = before ? metrics(before) : null;
    const now = after ? metrics(after) : null;
    const entry: Entry = {
      ...target,
      previous,
      current: now,
      durationChangePercent: null,
      maskingChangePoints: null,
      timingSkipped: null,
    };
    entries.push(entry);
    if (!after || !now) {
      summary.missing++;
      if (
        !current.simulations.some(
          (r) => r.engine === engine && r.driver === driver,
        )
      )
        add(
          "missingEngine",
          "The previous driver and engine were not simulated.",
        );
      else
        add(
          "missingMigration",
          "This migration was absent from the current run.",
        );
      continue;
    }
    if (!before || !previous) {
      summary.added++;
      add("added", "This migration has no matching baseline.");
      continue;
    }
    summary.matched++;
    if (previous.status !== now.status) {
      if (now.status === "failed")
        add("failure", "A previously successful simulation failed.");
      else add("recovered", "A previously failing simulation passed.");
    }
    if (previous.cleanup === "passed" && now.cleanup !== "passed")
      add(
        "cleanup",
        now.cleanup === "failed"
          ? "Cleanup failed."
          : "Previous cleanup could not be verified.",
      );
    if (schema(before) !== schema(after))
      add(
        "schema",
        engine === "mongodb"
          ? "The proposed collection or validator changes differ."
          : "The proposed SQL schema changes differ.",
      );
    const maxRefs = policy.maxUnresolvedReferences ?? 0;
    if (
      (now.unresolved ?? 0) > maxRefs &&
      (now.unresolved ?? 0) > (previous.unresolved ?? 0)
    )
      add(
        "references",
        "Unresolved keys increased to " +
          now.unresolved +
          " (limit " +
          maxRefs +
          ").",
      );
    if (previous.maskingCoveragePercent !== null) {
      if (now.maskingCoveragePercent === null)
        add("masking", "Masking coverage can no longer be measured.");
      else {
        const delta =
          now.maskingCoveragePercent - previous.maskingCoveragePercent;
        entry.maskingChangePoints = round(delta);
        const limit = policy.maskingCoverageDecreasePercent ?? 5;
        if (-delta > limit)
          add(
            "masking",
            "Masking coverage fell by " +
              round(-delta) +
              " percentage points (limit " +
              limit +
              ").",
          );
      }
    }
    const volume = policy.volumeChangePercent ?? 20;
    const changedVolume = differentVolume(before, after, volume);
    const sample =
      prior.baselineVersion === 1 ? before.sampling : prior.sampling;
    const differentSample =
      sample?.source !== current.sampling?.source ||
      sample?.limit !== current.sampling?.limit;
    const container = (r: ComparableRun) =>
      r.cleanup.some((step) => step.name === "container");
    const conditions =
      differentSample ||
      fixtureProfile(before) !== fixtureProfile(after) ||
      container(before) !== container(after);
    if (changedVolume)
      add("volume", "Row counts changed by more than " + volume + "%.");
    if (conditions)
      add(
        "conditions",
        "Sampling settings, fixture sources or the database environment changed.",
      );
    if (previous.status === "failed" || now.status === "failed")
      entry.timingSkipped = "Incomplete simulation";
    else if (conditions) entry.timingSkipped = "Different conditions";
    else if (changedVolume) entry.timingSkipped = "Different volumes";
    else if (!previous.durationMs)
      entry.timingSkipped = "Zero baseline duration";
    else {
      const percent =
        (100 * (now.durationMs - previous.durationMs)) / previous.durationMs;
      entry.durationChangePercent = round(percent);
      const limit = policy.durationIncreasePercent ?? 25;
      if (percent > limit)
        add(
          "duration",
          "Duration increased by " +
            round(percent) +
            "% (limit " +
            limit +
            "%).",
        );
    }
    for (const m of [previous, now])
      if (m.maskingCoveragePercent !== null)
        m.maskingCoveragePercent = round(m.maskingCoveragePercent);
  }
  return {
    baseline: { id: prior.id, source: baseline.source },
    strict,
    blocked: summary.critical > 0 || (strict && summary.warning > 0),
    summary,
    entries,
    findings,
  };
}

export function comparisonLines(report: Comparison) {
  const { summary } = report;
  return [
    "Comparison · " +
      report.baseline.id +
      " · " +
      summary.matched +
      " matched · " +
      summary.critical +
      " critical · " +
      summary.warning +
      " warning · " +
      summary.info +
      " info" +
      (report.strict ? " · strict" : ""),
    ...report.findings.map((f) =>
      [f.severity, f.driver, f.engine, f.version, f.message]
        .filter(Boolean)
        .join(" · "),
    ),
  ];
}
