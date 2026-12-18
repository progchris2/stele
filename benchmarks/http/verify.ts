import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import result from "./results-1.1.0.json";

// Compare the published figures to the retained trials, never to live machine speed.
class Report {
  static async verify() {
    const docs = await Promise.all(
      ["", "fr/"].map((locale) =>
        readFile(
          new URL(
            "../../apps/website/src/content/docs/" + locale + "benchmarks.md",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    );
    assert.equal(result.runs.length, 9);
    const names = Object.keys(result.versions).sort();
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
      const version =
        result.versions[entry.name as keyof typeof result.versions];
      for (const [index, doc] of docs.entries()) {
        const rate = entry.rps
          .toLocaleString("en-US")
          .replaceAll(",", index ? " " : ",");
        const latency = entry.p95.toFixed(3).replace(".", index ? "," : ".");
        const row = doc
          .split("\n")
          .find((line) => line.startsWith("| ") && line.includes(version));
        assert.ok(
          row?.endsWith("| " + rate + " | " + latency + " ms |"),
          entry.name + " benchmark table",
        );
      }
    }
  }
}

await Report.verify();
