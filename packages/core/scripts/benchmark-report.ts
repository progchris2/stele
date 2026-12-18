import { strict as assert } from "node:assert";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadPilots, output } from "./pilot-runtime";
import { round } from "./pilot-measure";

export const history = join(output, "../benchmarks");
type Metadata = {
  id: string;
  commit: string;
  dirty: boolean;
  runs: number;
  profile: string;
  resources: string[];
  redisResources: string[];
  system: string;
};
type Metric = {
  p95: number | null;
  p99: number | null;
  dropped: number;
  failed: number;
  offered: number;
};
type Trial = {
  bun: string;
  redisImage: string;
  limits: unknown;
  queue: unknown;
  maxInFlight: number;
  failures: string[];
  series: (Record<(typeof loadPilots)[number], Metric> & {
    name: string;
    rate: number;
    seconds: number;
    memory: Record<(typeof loadPilots)[number], { rssDriftMiB: number }>;
  })[];
};

export class BenchmarkReport {
  private static readonly id = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z$/;
  static async open(id: string) {
    assert.match(id, this.id, "Expected a benchmark id");
    const directory = join(history, id);
    const read = async (file: string) =>
      JSON.parse(await readFile(join(directory, file + ".json"), "utf8"));
    const metadata: Metadata = await read("metadata");
    assert.equal(metadata.id, id);
    const trials: Trial[] = [];
    for (let i = 1; i <= metadata.runs; i++)
      trials.push(await read("trial-" + i));
    return new BenchmarkReport(metadata, trials);
  }
  static async show(compare: boolean, ids: string[]) {
    const count = compare ? 2 : 1;
    if (!ids.length)
      ids = (await readdir(history))
        .filter((id) => this.id.test(id))
        .sort()
        .slice(-count);
    assert.equal(ids.length, count, "Expected " + count + " benchmark id(s)");
    const current = await this.open(ids.at(-1)!);
    console.log(
      current.markdown(compare ? await this.open(ids[0]!) : undefined),
    );
  }
  constructor(
    private readonly meta: Metadata,
    private readonly trials: Trial[],
  ) {
    assert.ok(
      trials.length && trials.length === meta.runs,
      "Incomplete benchmark",
    );
    for (const trial of trials)
      assert.deepEqual(this.settings(trial), this.settings(trials[0]!));
  }
  private settings(trial: Trial) {
    const { system, resources, redisResources, profile, runs } = this.meta;
    const { bun, redisImage, queue, limits, maxInFlight, series } = trial;
    return {
      system,
      resources,
      redisResources,
      profile,
      runs,
      bun,
      redisImage,
      queue,
      limits,
      maxInFlight,
      phases: series.map(({ name, seconds, rate }) => [name, seconds, rate]),
    };
  }
  private static median(values: (number | null)[]) {
    if (values.some((v) => v === null)) return null;
    const sorted = (values as number[]).toSorted((a, b) => a - b);
    const half = sorted.length / 2;
    return round(
      (sorted[Math.floor(half)]! + sorted[Math.ceil(half) - 1]!) / 2,
    );
  }
  private rows() {
    return this.trials[0]!.series.flatMap(({ name, rate }, index) =>
      loadPilots.map((pilot) => {
        const samples = this.trials.map((t) => t.series[index]![pilot]);
        const sum = (field: "dropped" | "failed" | "offered") =>
          samples.reduce((n, m) => n + m[field], 0);
        const tails = samples.map((m) => m.p99);
        return {
          phase: name,
          pilot,
          rate,
          offered: sum("offered"),
          dropped: sum("dropped"),
          failed: sum("failed"),
          p95: BenchmarkReport.median(samples.map((m) => m.p95)),
          p99: BenchmarkReport.median(tails),
          maxRssDrift: Math.max(
            ...this.trials.map(
              (t) => t.series[index]!.memory[pilot].rssDriftMiB,
            ),
          ),
          worstP99: tails.includes(null)
            ? null
            : Math.max(...(tails as number[])),
        };
      }),
    );
  }
  private title() {
    const { profile, id, commit, dirty, runs } = this.meta;
    const failures = this.trials.flatMap((trial, i) =>
      trial.failures.map((f) => "nº " + (i + 1) + " " + f),
    );
    return [
      profile,
      id,
      commit.slice(0, 8) + (dirty ? "*" : ""),
      runs + (runs === 1 ? " essai" : " essais"),
      failures.length ? failures.join(", ") : "OK",
    ].join(" · ");
  }
  markdown(before?: BenchmarkReport) {
    if (before)
      assert.deepEqual(
        this.settings(this.trials[0]!),
        before.settings(before.trials[0]!),
        "Incompatible benchmark settings",
      );
    const previous = before?.rows();
    const lines = [
      "# " + this.title(),
      ...(before ? ["Référence — " + before.title()] : []),
      "",
      "Latences en ms, médianes des percentiles par essai. Les compteurs cumulent tous les essais.",
      "",
      "| Palier | Pilote | req/s | Prévues | Perdues | Erreurs | p95 | p99 | Δ RSS max (Mio) | Pire p99 |" +
        (previous ? " Δ p95 | Δ p99 | Δ pertes |" : ""),
      "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|" +
        (previous ? "---:|---:|---:|" : ""),
    ];
    const delta = (a: number | null, b: number | null) =>
      a === null || b === null ? null : round(a - b);
    for (const [index, row] of this.rows().entries()) {
      const old = previous?.[index];
      const values = Object.values(row);
      if (old)
        values.push(
          delta(row.p95, old.p95),
          delta(row.p99, old.p99),
          row.dropped - old.dropped,
        );
      lines.push("| " + values.map((v) => v ?? "n.d.").join(" | ") + " |");
    }
    return lines.join("\n") + "\n";
  }
  async save() {
    const markdown = this.markdown();
    await writeFile(join(history, this.meta.id, "report.md"), markdown);
    if (this.trials.some((t) => t.failures.length)) process.exitCode = 1;
    console.log(markdown);
  }
}
