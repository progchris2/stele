import { strict as assert } from "node:assert";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  Distribution,
  RedisFixture,
  image,
  names,
  output,
} from "./pilot-runtime";
import { type Point, round, stability, tickMs, buffer } from "./pilot-measure";
import { Reservations, Stations, quota } from "./pilot-scenarios";

const phases = [
  { name: "warmup", seconds: 5, rate: 150 },
  { name: "steady", seconds: 10, rate: 400 },
  { name: "high", seconds: 10, rate: 1200 },
  { name: "burst", seconds: 5, rate: 2400 },
  { name: "recovery", seconds: 5, rate: 200 },
];
const queued = process.argv.includes("--queue");
const soak = process.argv.includes("--soak");
const requested = process.argv
  .slice(2)
  .find((arg) => arg.startsWith("--seconds="));
const seconds = requested ? Number(requested.slice(10)) : 600;
assert.ok(!requested || soak, "--seconds requires --soak");
assert.ok(
  Number.isInteger(seconds) && seconds >= 60 && seconds <= 3600,
  "Duration must be between 60 and 3600 seconds",
);
if (soak) phases.push({ name: "soak", seconds, rate: 150 });
const limits = { p95Ms: 50, p99Ms: 100, rssDriftMiB: 32 };
const control = new AbortController();
const cancel = () => control.abort(new Error("Qualification interrupted"));
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);

class Campaign {
  private readonly atelier: Reservations;
  private readonly vigie: Stations;
  constructor(
    stage: string,
    redisUrl: string,
    private readonly redis: RedisFixture,
  ) {
    this.atelier = new Reservations(stage);
    this.vigie = new Stations(stage, redisUrl);
  }
  private async sample(start: number) {
    const [atelier, vigie] = await Promise.all([
      this.atelier.gauges(),
      this.vigie.gauges(),
    ]);
    return {
      second: round((performance.now() - start) / 1000),
      atelier,
      vigie,
    };
  }
  private async monitor(start: number, phase: (typeof phases)[number]) {
    const points: Point[] = [];
    for (let i = 0; i < phase.seconds; i += 2) {
      control.signal.throwIfAborted();
      await Bun.sleep(Math.max(0, start + i * 1000 - performance.now()));
      const point = await this.sample(start);
      points.push(point);
      await Promise.all([
        this.atelier.probe(),
        this.vigie.probe(),
        this.vigie.reconnect(),
      ]);
      if (i && i % 60 === 0) console.log("progress", JSON.stringify(point));
    }
    return points;
  }
  private async runPhase(phase: (typeof phases)[number]) {
    const { name, rate, seconds } = phase;
    const before = this.redis.rangeCalls();
    const start = performance.now();
    const work = [
      this.atelier.run(start, seconds, rate, control.signal, queued),
      this.vigie.run(start, seconds, rate, control.signal, queued),
      this.monitor(start, phase),
    ] as const;
    const [atelier, vigie, points] = await Promise.all(work).catch(
      async (error) => {
        control.abort(error);
        await Promise.allSettled(work);
        throw error;
      },
    );
    points.push(await this.sample(start));
    const xrangeCalls = this.redis.rangeCalls() - before;
    const memory = {
      atelier: stability(points, "atelier"),
      vigie: stability(points, "vigie"),
    };
    const failures: string[] = [];
    for (const pilot of names) {
      const metric = pilot === "atelier" ? atelier : vigie;
      if (metric.failed || metric.dropped) failures.push(pilot + " requests");
      if (
        metric.p95 === null ||
        metric.p95 > limits.p95Ms ||
        metric.p99 === null ||
        metric.p99 > limits.p99Ms
      )
        failures.push(pilot + " latency");
      if (name === "soak" && memory[pilot].rssDriftMiB > limits.rssDriftMiB)
        failures.push(pilot + " RSS growth");
    }
    const result = {
      ...phase,
      tickMs: tickMs(phase.rate),
      atelier,
      vigie,
      memory,
      xrangeCalls,
      failures,
    };
    console.log(name, JSON.stringify(result));
    return { ...result, points };
  }
  async run() {
    try {
      await this.atelier.start();
      await this.vigie.start();
      const series = [];
      for (const phase of phases) series.push(await this.runPhase(phase));
      // Leave the same processes running so the idle gauges expose abandoned work.
      const idleStart = performance.now();
      await Bun.sleep(3000);
      const idle = await this.sample(idleStart);
      const failures = series.flatMap((result) =>
        result.failures.map((f) => result.name + " " + f),
      );
      if (idle.atelier.active !== 0 || idle.vigie.active !== 8)
        failures.push("active requests at idle");
      if (idle.atelier.quotaRejected || idle.vigie.quotaRejected)
        failures.push("rejected by quota");
      const vigie = await this.vigie.finish();
      await this.atelier.server.stop();
      const atelier = this.atelier.integrity();
      if (!atelier.consistent || !vigie.consistent)
        failures.push("data mismatch");
      control.signal.throwIfAborted();
      return { series, idle, integrity: { atelier, vigie }, failures };
    } finally {
      this.vigie.abort();
      const results = await Promise.allSettled([
        this.atelier.server.stop(),
        this.vigie.server.stop(),
      ]);
      for (const result of results)
        if (result.status === "rejected") throw result.reason;
    }
  }
}

const stage = await mkdtemp(join(tmpdir(), "stele-traffic-"));
const distribution = new Distribution(stage);
const redis = new RedisFixture();
try {
  const checksums = await distribution.create();
  const started = new Date().toISOString();
  let report;
  try {
    const url = await redis.start();
    for (const name of names) await distribution.install(name, url);
    report = await new Campaign(stage, url, redis).run();
  } finally {
    await redis.stop();
  }
  const evidence = {
    started,
    finished: new Date().toISOString(),
    bun: Bun.version,
    platform: process.platform,
    arch: process.arch,
    redisImage: image,
    quota,
    limits,
    maxInFlight: 64,
    queue: queued ? buffer : null,
    checksums,
    ...report,
    redisRemoved: true,
  };
  const file = join(
    output,
    (soak ? "soak" : "load") + (queued ? "-queue" : "") + ".json",
  );
  await writeFile(file, JSON.stringify(evidence, null, 2) + "\n");
  console.log(
    file,
    JSON.stringify({
      idle: report.idle,
      ...report.integrity,
      failures: report.failures,
    }),
  );
  if (report.failures.length) process.exitCode = 1;
} finally {
  await rm(stage, { recursive: true, force: true });
  process.off("SIGTERM", cancel);
  process.off("SIGINT", cancel);
}
