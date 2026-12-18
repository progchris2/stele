import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import original from "./results-1.1.0.json";
import pilots from "./pilots-1.1.0.json";
import before from "./results-1.1.0-before.json";
import after from "./results-1.1.0-after.json";

type Series = typeof original;

// Check retained measurements only. CI never benchmarks its runners.
class Report {
  private static checkTrials(result: Series) {
    const names = Object.keys(result.versions).sort();
    assert.equal(result.runs.length, 9);
    assert.deepEqual(result.summary.map((item) => item.name).sort(), names);
    for (const entry of result.summary) {
      const trials = result.runs.filter((run) => run.name === entry.name);
      assert.deepEqual(
        trials.map((run) => run.round),
        [1, 2, 3],
      );
      for (const run of trials) {
        assert.equal(run.requests, result.clients * result.measuredPerClient);
        assert.ok(run.rps > 0 && run.p50 <= run.p95 && run.p95 <= run.p99);
      }
      for (const key of ["rps", "p95"] as const) {
        assert.equal(
          entry[key],
          trials.map((run) => run[key]).sort((a, b) => a - b)[1],
        );
      }
    }
  }

  private static async checkTable(path: string, series: Series[], fr = false) {
    const text = await readFile(new URL(path, import.meta.url), "utf8");
    for (const [name, version] of Object.entries(series[0].versions)) {
      const entries = series.map((result) => {
        const match = result.summary.find((entry) => entry.name === name);
        assert.ok(match);
        return match;
      });
      const rates = entries.map((entry) =>
        entry.rps.toLocaleString("en-US").replaceAll(",", fr ? " " : ","),
      );
      const latencies = entries.map((entry) =>
        entry.p95.toFixed(3).replace(".", fr ? "," : "."),
      );
      const row = text
        .split("\n")
        .find((line) => line.startsWith("| ") && line.includes(version));
      assert.ok(
        row?.endsWith(
          "| " + rates.join(" → ") + " | " + latencies.join(" → ") + " ms |",
        ),
        path + " benchmark table for " + name,
      );
    }
  }

  private static async checkPilots() {
    const report = await readFile(
      new URL("./pipeline-1.1.0.md", import.meta.url),
      "utf8",
    );
    assert.deepEqual(pilots.failures, []);
    assert.ok(report.includes(pilots.checksums[0].split(" ")[0]));
    assert.equal(pilots.integrity.atelier.consistent, true);
    assert.equal(pilots.integrity.vigie.consistent, true);
    for (const phase of pilots.series) {
      const cells = [phase.atelier, phase.vigie].map((pilot) => {
        assert.equal(pilot.offered, phase.rate * phase.seconds);
        assert.equal(pilot.completed, pilot.offered);
        assert.equal(pilot.failed + pilot.dropped + pilot.queued, 0);
        return pilot.p95.toFixed(1) + " / " + pilot.p99.toFixed(1) + " ms";
      });
      const prefix = "| " + phase.rate.toLocaleString("en-US") + "/s";
      const row = report.split("\n").find((line) => line.startsWith(prefix));
      assert.ok(
        row?.endsWith(
          "| " + phase.seconds + " s | " + cells.join(" | ") + " |",
        ),
        phase.name,
      );
    }
  }

  static async verify() {
    for (const series of [original, before, after]) this.checkTrials(series);
    for (const key of [
      "bun",
      "platform",
      "arch",
      "cpu",
      "versions",
      "clients",
      "warmupPerClient",
      "measuredPerClient",
    ] as const) {
      assert.deepEqual(before[key], after[key], key);
    }
    const order = (series: Series) => series.runs.map((run) => run.name);
    assert.deepEqual(order(before), order(after), "trial order");
    await this.checkPilots();
    await this.checkTable("./README.md", [original]);
    await this.checkTable("./pipeline-1.1.0.md", [before, after]);
    for (const locale of ["", "fr/"]) {
      await this.checkTable(
        "../../apps/website/src/content/docs/" + locale + "benchmarks.md",
        [before, after],
        locale === "fr/",
      );
    }
  }
}

await Report.verify();
