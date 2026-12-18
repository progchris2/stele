import { strict as assert } from "node:assert";
import { Server } from "./pilot-runtime";

export const round = (value: number) => Math.round(value * 100) / 100;

export class LoadProfile {
  readonly name: "smoke" | "load" | "soak";
  readonly phases = [
    { name: "warmup", seconds: 5, rate: 150 },
    { name: "steady", seconds: 10, rate: 400 },
  ];

  constructor(args: string[]) {
    const smoke = args.includes("--smoke");
    const soak = args.includes("--soak");
    const requested = args.find((arg) => arg.startsWith("--seconds="));
    assert.ok(!smoke || !soak, "Choose either --smoke or --soak");
    assert.ok(!requested || soak, "--seconds requires --soak");
    this.name = smoke ? "smoke" : soak ? "soak" : "load";
    if (!smoke)
      this.phases.push(
        { name: "high", seconds: 10, rate: 1200 },
        { name: "burst", seconds: 5, rate: 2400 },
      );
    this.phases.push({ name: "recovery", seconds: 5, rate: 200 });
    if (soak) {
      const seconds = requested ? Number(requested.slice(10)) : 600;
      assert.ok(
        Number.isInteger(seconds) && seconds >= 60 && seconds <= 3600,
        "Duration must be between 60 and 3600 seconds",
      );
      this.phases.push({ name: "soak", seconds, rate: 150 });
    }
  }
}

export class Measurements {
  private readonly histogram = new Uint32Array(60_001);
  private readonly statuses: Record<number, number> = {};
  private readonly errors: string[] = [];
  private completed = 0;
  private failed = 0;
  private maximum = 0;
  private dropped = 0;
  private slowestDispatch = 0;
  private peak = 0;
  private largestBatch = 0;
  arrivals(count: number) {
    this.largestBatch = Math.max(this.largestBatch, count);
  }
  drop() {
    this.dropped++;
  }
  dispatch(pending: number, lag: number) {
    this.peak = Math.max(this.peak, pending);
    this.slowestDispatch = Math.max(this.slowestDispatch, lag);
  }
  finish(status: number, ms: number, error?: string) {
    this.statuses[status] = (this.statuses[status] ?? 0) + 1;
    this.completed++;
    this.maximum = Math.max(ms, this.maximum);
    const index = Math.min(Math.ceil(ms * 10), this.histogram.length - 1);
    this.histogram[index] = this.histogram[index]! + 1;
    if (error !== undefined) {
      this.failed++;
      if (this.errors.length < 3) this.errors.push(error.slice(0, 160));
    }
  }
  private percentile(fraction: number) {
    if (!this.completed) return null;
    let remaining = Math.ceil(this.completed * fraction);
    for (const [bin, count] of this.histogram.entries()) {
      remaining -= count;
      if (remaining <= 0)
        return bin === this.histogram.length - 1 ? null : bin / 10;
    }
    throw new Error("Missing latency sample");
  }
  summary(offered: number, elapsedMs: number) {
    assert.equal(this.completed + this.dropped, offered);
    return {
      offered,
      completed: this.completed,
      failed: this.failed,
      dropped: this.dropped,
      statuses: this.statuses,
      goodput: round(((this.completed - this.failed) * 1000) / elapsedMs),
      elapsedMs: round(elapsedMs),
      peakPending: this.peak,
      largestBatch: this.largestBatch,
      maxDispatchLagMs: round(this.slowestDispatch),
      p50: this.percentile(0.5),
      p95: this.percentile(0.95),
      p99: this.percentile(0.99),
      maxMs: round(this.maximum),
      errors: this.errors,
    };
  }
}

// Do not turn a high arrival rate into artificial 4 ms bursts. Timers are
// advisory. Keep the original monotonic deadlines and never reschedule a drop.
export function tickMs(rate: number) {
  return Math.max(1, Math.min(4, Math.floor(1000 / rate)));
}

type Arrival = { planned: number; index: number };
export const buffer = { capacity: 256, expiresMs: 200 } as const;

// Optional client FIFO. Entries retain their initial due time, including in
// latency samples. An overflow or expired arrival is still a failed offer.
export class Backlog {
  private readonly items: Arrival[] = [];
  queued = 0;
  peak = 0;
  expired = 0;
  constructor(
    private readonly enabled: boolean,
    private readonly sample: Measurements,
  ) {}
  get size() {
    return this.items.length;
  }
  offer(arrival: Arrival) {
    if (!this.enabled || this.size >= buffer.capacity) {
      this.sample.drop();
      return;
    }
    this.items.push(arrival);
    this.queued++;
    this.peak = Math.max(this.peak, this.size);
  }
  take(now: number) {
    while (this.size && now - this.items[0]!.planned > buffer.expiresMs) {
      this.items.shift();
      this.expired++;
      this.sample.drop();
    }
    return this.items.shift();
  }
}

export abstract class Traffic {
  readonly server: Server;
  private readonly waiting = new Set<Promise<void>>();
  private readonly management: number;
  private sequence = 0;
  constructor(cwd: string, env: Record<string, string>) {
    // Let the OS choose a loopback port. A bind conflict fails startup.
    const allocation = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(null, { status: 404 });
      },
    });
    this.management = allocation.port!;
    void allocation.stop(true);
    this.server = new Server(cwd, {
      ...env,
      METRICS_PORT: String(this.management),
    });
  }
  async gauges() {
    const response = await fetch(
      "http://127.0.0.1:" + this.management + "/metrics",
      { signal: AbortSignal.timeout(3000) },
    );
    assert.equal(response.status, 200);
    const text = await response.text();
    const gauge = (metric: string) => {
      const value = Number(
        text.match(new RegExp("^stele_" + metric + " (.+)$", "m"))?.[1],
      );
      assert.ok(Number.isFinite(value), metric);
      return value;
    };
    return {
      rssMiB: round(gauge("process_resident_bytes") / 1048576),
      cpuSec: gauge("process_cpu_seconds_total"),
      active: gauge("http_active"),
      quotaRejected: gauge("quota_rejected_total"),
    };
  }
  async probe() {
    const response = await this.server.get("/health/ready");
    await response.arrayBuffer();
    assert.equal(response.status, 200);
  }
  protected abstract request(index: number): Promise<Response>;
  protected abstract verify(index: number, status: number, data: unknown): void;
  private async perform(sample: Measurements, planned: number, index: number) {
    let status = 0;
    try {
      const response = await this.request(index);
      status = response.status;
      const data: unknown = await response.json();
      this.verify(index, status, data);
      sample.finish(status, performance.now() - planned);
    } catch (error) {
      sample.finish(status, performance.now() - planned, String(error));
    }
  }
  private send(sample: Measurements, { planned, index }: Arrival) {
    sample.dispatch(this.waiting.size + 1, performance.now() - planned);
    const job = this.perform(sample, planned, index);
    this.waiting.add(job);
    void job.then(() => this.waiting.delete(job));
  }
  async run(
    start: number,
    seconds: number,
    rate: number,
    signal: AbortSignal,
    queued: boolean,
  ) {
    const sample = new Measurements();
    const backlog = new Backlog(queued, sample);
    const offered = seconds * rate;
    const tick = tickMs(rate);
    let issued = 0;
    // Open loop. Every planned arrival counts even if the driver is saturated.
    try {
      while (issued < offered || backlog.size) {
        signal.throwIfAborted();
        while (backlog.size && this.waiting.size < 64) {
          const arrival = backlog.take(performance.now());
          if (arrival) this.send(sample, arrival);
        }
        const now = performance.now();
        const due = Math.min(
          offered,
          Math.floor(((now - start) * rate) / 1000),
        );
        sample.arrivals(due - issued);
        while (issued < due) {
          const planned = start + (++issued * 1000) / rate;
          const index = this.sequence++;
          if (this.waiting.size >= 64) backlog.offer({ planned, index });
          else this.send(sample, { planned, index });
        }
        if (issued < offered || backlog.size) await Bun.sleep(tick);
      }
    } finally {
      await Promise.all(this.waiting);
    }
    return {
      ...sample.summary(offered, performance.now() - start),
      queued: backlog.queued,
      peakQueue: backlog.peak,
      expired: backlog.expired,
    };
  }
}

export type Point = {
  second: number;
  atelier: Awaited<ReturnType<Traffic["gauges"]>>;
  vigie: Awaited<ReturnType<Traffic["gauges"]>>;
};
export function stability(samples: Point[], key: "atelier" | "vigie") {
  assert.ok(samples.length >= 2);
  const values = samples.map((p) => p[key].rssMiB);
  const count = Math.min(30, Math.floor(values.length / 2));
  const median = (data: number[]) => {
    data.sort((a, b) => a - b);
    return (
      (data[Math.floor((data.length - 1) / 2)]! +
        data[Math.floor(data.length / 2)]!) /
      2
    );
  };
  const initial = median(values.slice(0, count));
  const final = median(values.slice(-count));
  const first = samples[0]!,
    last = samples.at(-1)!;
  return {
    samples: samples.length,
    windowSamples: count,
    initialMiB: round(initial),
    finalMiB: round(final),
    rssDriftMiB: round(final - initial),
    maxMiB: Math.max(...values),
    cpuCores: round(
      (last[key].cpuSec - first[key].cpuSec) / (last.second - first.second),
    ),
    peakActive: Math.max(...samples.map((p) => p[key].active)),
  };
}
