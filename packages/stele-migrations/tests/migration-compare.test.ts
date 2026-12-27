import { expect, it } from "vitest";
import { compareReports } from "../src/migration-compare";
import type { SimulationResult } from "../src/migration-report-data";
import {
  selectBaseline,
  type ComparableReport,
} from "../src/migration-baseline";

function run(
  engine: SimulationResult["engine"] = "postgres",
): SimulationResult {
  return {
    driver: engine === "mongodb" ? "mongodb" : "orm",
    engine,
    version: "000002_rename",
    status: "passed",
    durationMs: 100,
    rows: 100,
    sampled: 100,
    related: 0,
    steps: [],
    cleanup: [{ name: "database", status: "passed", durationMs: 5 }],
    tables: [
      {
        name: "books",
        source: "sample",
        rows: 100,
        candidates: 400,
        sampled: 100,
        related: 0,
        inserted: 100,
        fields: [
          {
            name: "title",
            type: "string",
            rules: { auto: 80 },
            masked: 80,
            nulls: 12,
            missing: 8,
            duplicates: 1,
          },
        ],
      },
    ],
    relationships: [
      {
        from: "books.owner",
        to: "users.id",
        links: 100,
        parents: 75,
        unresolved: 0,
      },
    ],
    masking: { values: 80, rules: { auto: 80 } },
    changes: [],
  };
}
function report(...simulations: SimulationResult[]): ComparableReport {
  return {
    id: "test",
    sampling: { source: "dedicated", limit: 100 },
    simulations,
  };
}
const baseline = (...items: SimulationResult[]) => ({
  source: "explicit" as const,
  report: report(...items),
});

it("matches only the same driver, engine and version, independent of order", () => {
  const direct = { ...run(), driver: "database" as const };
  const reference = baseline(run(), direct, run("mysql"), run("mongodb"));
  const changed = compareReports(
    reference,
    report(
      run("mongodb"),
      { ...direct, durationMs: 120 },
      { ...run(), version: "000003_new" },
    ),
  );
  expect(changed.summary).toMatchObject({
    matched: 2,
    missing: 2,
    added: 1,
    critical: 1,
  });
  expect(changed.blocked).toBe(true);
  expect(changed.findings).toContainEqual(
    expect.objectContaining({
      engine: "mysql",
      rule: "missingEngine",
      severity: "critical",
    }),
  );
  expect(changed.findings).toContainEqual(
    expect.objectContaining({
      driver: "orm",
      engine: "postgres",
      rule: "missingMigration",
    }),
  );
  expect(
    changed.entries.find((e) => e.driver === "database")?.durationChangePercent,
  ).toBe(20);
});

it("selects only the requested baseline entries but still detects missing drivers and dialects", () => {
  const reference = baseline(
    run(),
    { ...run(), version: "000001_create" },
    run("mysql"),
    run("mongodb"),
  );
  const current = report(run());
  const selected = (all: boolean, allDialects: boolean) =>
    compareReports(
      selectBaseline(reference, current, {
        all,
        allDialects,
        version: undefined,
      }),
      current,
    ).summary;
  expect(selected(false, false)).toMatchObject({ matched: 1, missing: 0 });
  expect(selected(true, false)).toMatchObject({
    matched: 1,
    missing: 1,
    critical: 1,
  });
  expect(selected(false, true)).toMatchObject({
    matched: 1,
    missing: 1,
    critical: 1,
  });
  expect(selected(true, true)).toMatchObject({
    matched: 1,
    missing: 2,
    critical: 2,
  });
});

it("applies engine thresholds, excludes nulls and absent fields, and treats exact limits as inclusive", () => {
  const pg = run(),
    mysql = run("mysql");
  pg.durationMs = mysql.durationMs = 125;
  pg.tables[0]!.fields[0]!.masked = 76;
  mysql.tables[0]!.fields[0]!.masked = 72;
  const previous = baseline(run(), run("mysql"));
  const current = report(pg, mysql);
  const config = { engines: { postgres: { durationIncreasePercent: 15 } } };
  const result = compareReports(previous, current, config);
  expect(result.entries[0]).toMatchObject({
    maskingChangePoints: -5,
    current: { maskingCoveragePercent: 95 },
  });
  expect(result.findings.map((f) => [f.engine, f.rule])).toEqual([
    ["postgres", "duration"],
    ["mysql", "masking"],
  ]);
  expect(result.blocked).toBe(false);
  expect(compareReports(previous, current, config, true).blocked).toBe(true);
  expect(
    compareReports(
      previous,
      current,
      { ...config, severity: { masking: "info", duration: "info" } },
      true,
    ).blocked,
  ).toBe(false);
});

it("flags validator, failure, cleanup and unresolved reference regressions independently", () => {
  const mongo = run("mongodb");
  mongo.relationships[0]!.unresolved = 3;
  mongo.status = "failed";
  mongo.cleanup[0]!.status = "failed";
  mongo.changes.push({
    kind: "validator",
    action: "added",
    name: "books.title",
    before: null,
    after: "string required",
  });
  const result = compareReports(baseline(run("mongodb")), report(mongo));
  expect(result.findings.map((f) => f.rule)).toEqual([
    "failure",
    "cleanup",
    "schema",
    "references",
  ]);
  expect(result.entries[0]?.durationChangePercent).toBeNull();
  expect(result.summary.critical).toBe(3);
  const recovered = compareReports(baseline(mongo), report(run("mongodb")));
  expect(recovered.findings.some((f) => f.rule === "recovered")).toBe(true);
  expect(recovered.blocked).toBe(false);
});

it("suppresses timing alerts across changed volumes, sample sources and zero durations", () => {
  const previous = baseline(run());
  const current = report({ ...run(), durationMs: 500, rows: 150 });
  const result = compareReports(previous, current);
  expect(result.entries[0]?.timingSkipped).toBe("Different volumes");
  expect(result.findings.map((f) => f.rule)).toEqual(["volume"]);
  current.sampling = { source: "application", limit: 100 };
  const other = compareReports(previous, current, { volumeChangePercent: 50 });
  expect(other.findings.map((f) => f.rule)).toEqual(["conditions"]);
  expect(other.entries[0]?.durationChangePercent).toBeNull();
  expect(
    compareReports(baseline({ ...run(), durationMs: 0 }), report(run()))
      .entries[0]?.timingSkipped,
  ).toBe("Zero baseline duration");
});
