import { describe, expect, it } from "vitest";
import { BenchmarkReport } from "./benchmark-report";

class Samples {
  readonly meta = {
    id: "test",
    profile: "stress",
    runs: 3,
    dirty: false,
    commit: "8317e548",
    resources: ["--cpus=4"],
    redisResources: ["--cpus=1"],
    system: "linux aarch64",
  };
  trial(p99: number | null, dropped = 0) {
    const metric = { p95: 5, p99, offered: 12000, dropped: 0, failed: 0 };
    return {
      bun: "1.4.2",
      redisImage: "redis",
      limits: { p99Ms: 100 },
      queue: { capacity: 256 },
      maxInFlight: 64,
      failures: dropped ? ["burst atelier requests"] : [],
      series: [
        {
          name: "burst",
          rate: 2400,
          seconds: 5,
          memory: { atelier: { rssDriftMiB: 1 }, vigie: { rssDriftMiB: 2 } },
          atelier: { ...metric, dropped },
          vigie: metric,
        },
      ],
    };
  }
  results = [this.trial(10), this.trial(200, 2), this.trial(20)];
}

describe("OrbStack benchmark reports", () => {
  const samples = new Samples();
  const report = new BenchmarkReport(samples.meta, samples.results);
  it("keeps every failure and worst tail alongside the medians", () => {
    expect(report.markdown()).toContain("nº 2 burst atelier requests");
    expect(report.markdown()).toContain(
      "atelier | 2400 | 36000 | 2 | 0 | 5 | 20 | 1 | 200 |",
    );
    expect(report.markdown()).toContain(
      "vigie | 2400 | 36000 | 0 | 0 | 5 | 20 | 2 | 200 |",
    );
  });
  it("reports signed deltas and never treats missing latency as zero", () => {
    const [first, second] = samples.results;
    const updated = new BenchmarkReport(samples.meta, [
      first!,
      second!,
      samples.trial(15),
    ]);
    expect(updated.markdown(report)).toContain("| 15 | 1 | 200 | 0 | -5 | 0 |");
    const unavailable = new BenchmarkReport(samples.meta, [
      first!,
      second!,
      samples.trial(null),
    ]);
    expect(unavailable.markdown(report)).toContain(
      "| n.d. | 1 | n.d. | 0 | n.d. | 0 |",
    );
  });
  it("rejects incomplete or incompatible measurements", () => {
    expect(() => new BenchmarkReport(samples.meta, [])).toThrow();
    const other = new BenchmarkReport(
      { ...samples.meta, resources: ["--cpus=2"] },
      samples.results,
    );
    expect(() => report.markdown(other)).toThrow(/Incompatible/);
    const changed = samples.trial(15);
    changed.series[0]!.seconds = 20;
    expect(
      () =>
        new BenchmarkReport(samples.meta, [
          samples.trial(10),
          samples.trial(12),
          changed,
        ]),
    ).toThrow();
  });
  it("only opens a timestamp inside the report directory", async () => {
    await expect(BenchmarkReport.open("../../private")).rejects.toThrow(
      /benchmark id/,
    );
  });
});
