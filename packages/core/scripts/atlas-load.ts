import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import coreManifest from "../package.json";
import { Server } from "./pilot-runtime";
import { Measurements, round } from "./pilot-measure";
import { AtlasProfile, type Scenario } from "./atlas-profile";

const directory = "/work/atlas";
const count = 5000;

class Expected {
  private readonly pages = new Map<number, string[]>();
  readonly prefix: string;
  readonly headers: Record<string, string>;
  private readonly details: string[];
  private readonly list: string;

  constructor(hotel: string, token: string) {
    this.prefix = "/hotels/" + hotel + "/reports";
    this.headers = { authorization: "Bearer " + token };
    const root = join(directory, "data", hotel);
    const manifest = JSON.parse(
      readFileSync(join(root, "manifest.json"), "utf8"),
    );
    assert.equal(manifest.hotel, hotel);
    assert.equal(manifest.details.length, count);
    this.details = manifest.details;
    const index = readFileSync(join(root, "index.json"), "utf8");
    this.list = Expected.sha(index);
    assert.equal(this.list, manifest.index);
    const summaries = JSON.parse(index);
    assert.equal(summaries.length, count);
    for (const limit of [25, 50, 100]) {
      const checks = [];
      for (let offset = 0; offset < count; offset += limit)
        checks.push(
          Expected.sha(
            JSON.stringify({
              page: offset / limit + 1,
              limit,
              total: count,
              items: summaries.slice(offset, offset + limit),
            }),
          ),
        );
      this.pages.set(limit, checks);
    }
  }

  static sha(data: Uint8Array | string) {
    return createHash("sha256").update(data).digest("hex");
  }

  request(detail: boolean, limit: number | undefined, random: number) {
    if (detail) {
      const id = Math.floor(random * count);
      return { path: this.prefix + "/" + (id + 1), sha: this.details[id] };
    }
    if (!limit) return { path: this.prefix + "/all", sha: this.list };
    const pages = this.pages.get(limit)!;
    const page = Math.floor(random * pages.length);
    return {
      path: this.prefix + "?page=" + (page + 1) + "&limit=" + limit,
      sha: pages[page],
    };
  }
}

class Resources {
  private static readonly ticks = Number(
    execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }),
  );
  private readonly samples: number[] = [];
  private readonly root: string;
  private readonly startCpu: number;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(pid: number) {
    this.root = "/proc/" + pid;
    this.startCpu = this.cpu();
    this.sample();
    this.timer = setInterval(this.sample.bind(this), 40);
  }

  private cpu() {
    // Drop pid and the parenthesized comm. utime and stime are fields 14 and 15.
    const stat = readFileSync(this.root + "/stat", "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return ((Number(fields[11]) + Number(fields[12])) * 1000) / Resources.ticks;
  }
  private sample() {
    const status = readFileSync(this.root + "/status", "utf8");
    const rss = Number(status.match(/^VmRSS:\s+(\d+) kB/m)?.[1]);
    assert.ok(rss > 0);
    this.samples.push(rss / 1024);
  }
  private mean(values: number[]) {
    return values.reduce((total, x) => total + x, 0) / values.length;
  }
  finish(elapsed: number, completed: number) {
    clearInterval(this.timer);
    const cpuMs = this.cpu() - this.startCpu;
    this.sample();
    const window = Math.max(1, Math.floor(this.samples.length / 5));
    const early = this.mean(this.samples.slice(window, 2 * window));
    const late = this.mean(this.samples.slice(-window));
    return {
      cpuPercent: round((cpuMs * 100) / elapsed),
      cpuMsPerRequest: round(cpuMs / completed),
      rssSamples: this.samples.length,
      rssMeanMiB: round(this.mean(this.samples)),
      rssPeakMiB: round(this.samples.reduce((a, b) => Math.max(a, b))),
      earlyMiB: round(early),
      lateMiB: round(late),
      rssDriftPercent: round(100 * (late / early - 1)),
    };
  }
}

class Phase {
  private readonly metrics = new Measurements();
  private issued = 0;
  private bytes = 0;
  private details = 0;
  private random = 4729;
  private deadline = 0;

  constructor(
    private readonly server: Server,
    private readonly hotels: Expected[],
    private readonly scenario: Scenario,
  ) {}

  private async client() {
    const { mode, limit } = this.scenario;
    while (performance.now() < this.deadline) {
      const index = this.issued++;
      const hotel = this.hotels[index % 2]!;
      this.random = (Math.imul(this.random, 1664525) + 1013904223) >>> 0;
      const detail = mode === "detail" || (mode === "mixed" && index % 5 !== 4);
      if (detail) this.details++;
      const expected = hotel.request(detail, limit, this.random / 2 ** 32);
      const sent = performance.now();
      try {
        const response = await this.server.get(expected.path, hotel.headers);
        const body = await response.bytes();
        const latency = performance.now() - sent;
        this.bytes += body.byteLength;
        const valid =
          response.status === 200 && Expected.sha(body) === expected.sha;
        this.metrics.finish(
          response.status,
          latency,
          valid ? undefined : "Mismatch on " + expected.path,
        );
      } catch (error) {
        this.metrics.finish(0, performance.now() - sent, String(error));
      }
    }
  }

  async measure(duration: number) {
    const resources = new Resources(this.server.pid);
    const start = performance.now();
    this.deadline = start + duration;
    await Promise.all(
      Array.from({ length: this.scenario.clients }, this.client.bind(this)),
    );
    const { issued, details, bytes, metrics, scenario } = this;
    const elapsed = performance.now() - start;
    assert.ok(issued > 0);
    const usage = resources.finish(elapsed, issued);
    const {
      completed,
      failed,
      errors,
      statuses,
      goodput,
      elapsedMs,
      p50,
      p95,
      p99,
      maxMs,
    } = metrics.summary(issued, elapsed);
    return {
      ...scenario,
      completed,
      details,
      bytes,
      failed,
      errors,
      statuses,
      goodput,
      elapsedMs,
      p50,
      p95,
      p99,
      maxMs,
      ...usage,
    };
  }
}

class Load {
  private readonly alba = randomUUID();
  private readonly luna = randomUUID();
  private readonly server = new Server(directory, {
    ALBA_TOKEN: this.alba,
    LUNA_TOKEN: this.luna,
  });
  private readonly hotels = [
    new Expected("alba", this.alba),
    new Expected("luna", this.luna),
  ];
  private readonly failures: string[] = [];

  constructor(private readonly profile: AtlasProfile) {}

  async run() {
    const trials = [];
    for (let run = 1; run <= this.profile.runs; run++) {
      try {
        await this.server.start();
        const warmup = await new Phase(this.server, this.hotels, {
          name: "warmup",
          mode: "mixed",
          clients: 8,
        }).measure(this.profile.warmupMs);
        assert.equal(
          warmup.failed,
          0,
          "Atlas warmup failed: " + warmup.errors.join(", "),
        );
        const series = [];
        for (const scenario of this.profile.scenarios) {
          const result = await new Phase(
            this.server,
            this.hotels,
            scenario,
          ).measure(this.profile.durationMs);
          series.push(result);
          if (result.failed)
            this.failures.push(run + " " + scenario.name + " HTTP or SHA-256");
          if (this.profile.soak && result.rssDriftPercent >= 10)
            this.failures.push(run + " RSS growth >= 10%");
          console.error(run, scenario.name, JSON.stringify(result));
        }
        assert.equal((await this.server.get("/health/ready")).status, 200);
        trials.push(series);
      } finally {
        await this.server.stop();
      }
    }
    return { trials, failures: this.failures };
  }
}

const profile = new AtlasProfile(process.argv.slice(2));
const dataset = JSON.parse(
  execFileSync(process.execPath, ["seed.ts"], {
    cwd: directory,
    encoding: "utf8",
  }),
);
assert.equal(dataset.reports, 2 * count);
assert.equal(dataset.days, 2 * count * 365);
const result = await new Load(profile).run();
console.log(
  JSON.stringify({
    bun: Bun.version,
    core: coreManifest.version,
    arch: process.arch,
    dataset,
    profile,
    ...result,
  }),
);
