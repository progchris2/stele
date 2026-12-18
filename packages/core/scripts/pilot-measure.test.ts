import { describe, expect, it } from "vitest";
import {
  LoadProfile,
  Measurements,
  stability,
  tickMs,
  Backlog,
  buffer,
} from "./pilot-measure";
import { EventTrace } from "./pilot-scenarios";

describe("pilot load accounting", () => {
  it("only omits high load and burst for the release check", () => {
    const full = new LoadProfile([]).phases;
    const smoke = new LoadProfile(["--queue", "--smoke"]);
    expect(smoke.name).toBe("smoke");
    expect(smoke.phases).toEqual([full[0], full[1], full[4]]);
    expect(
      smoke.phases.reduce(
        (count, phase) => count + phase.seconds * phase.rate,
        0,
      ),
    ).toBe(5750);
    expect(full.map((p) => p.rate)).toEqual([150, 400, 1200, 2400, 200]);
    expect(new LoadProfile(["--soak"]).phases).toEqual([
      ...full,
      { name: "soak", seconds: 600, rate: 150 },
    ]);
    expect(
      new LoadProfile(["--soak", "--seconds=60"]).phases.at(-1)?.seconds,
    ).toBe(60);
    expect(() => new LoadProfile(["--smoke", "--soak"])).toThrow();
    expect(() => new LoadProfile(["--seconds=60"])).toThrow();
    expect(() => new LoadProfile(["--soak", "--seconds=59"])).toThrow();
  });
  it("preserves FIFO deadlines and counts immediate drops, expiry and overflow", () => {
    const sample = new Measurements();
    const direct = new Backlog(false, sample);
    direct.offer({ index: 0, planned: 0 });
    expect(direct.size).toBe(0);
    const queue = new Backlog(true, sample);
    for (let i = 0; i <= buffer.capacity; i++)
      queue.offer({ index: i, planned: i });
    expect(queue.peak).toBe(buffer.capacity);
    expect(queue.take(202)).toEqual({ index: 2, planned: 2 });
    expect(queue.expired).toBe(2);
    expect(queue.take(202)).toEqual({ index: 3, planned: 3 });
    expect(sample.summary(4, 202).dropped).toBe(4);
  });
  it("reduces scheduler batching at high rates without hiding bursts", () => {
    expect([150, 200, 400, 1200, 2400].map(tickMs)).toEqual([4, 4, 2, 1, 1]);
    const sample = new Measurements();
    for (const n of [1, 11, 3]) sample.arrivals(n);
    expect(sample.summary(0, 1000).largestBatch).toBe(11);
  });
  it("counts expected conflicts, transport failures and unsent arrivals separately", () => {
    const sample = new Measurements();
    sample.dispatch(2, 7);
    sample.finish(409, 8.01);
    sample.finish(201, 4.1);
    sample.finish(0, 1000, "deadline");
    sample.drop();
    expect(sample.summary(4, 2000)).toMatchObject({
      completed: 3,
      failed: 1,
      dropped: 1,
      goodput: 1,
      statuses: { 409: 1, 201: 1, 0: 1 },
      maxDispatchLagMs: 7,
      peakPending: 2,
      p50: 8.1,
      p95: 1000,
      errors: ["deadline"],
    });
    expect(() => sample.summary(5, 2000)).toThrow();
  });
  it("uses the nearest rank and cannot pass an empty or overflowing percentile", () => {
    const sample = new Measurements();
    expect(sample.summary(0, 1000).p95).toBeNull();
    for (let i = 100; i >= 1; i--) sample.finish(200, i);
    expect(sample.summary(100, 1000)).toMatchObject({
      p50: 50,
      p95: 95,
      p99: 99,
    });
    const overflow = new Measurements();
    overflow.finish(200, 7200);
    expect(overflow.summary(1, 7200)).toMatchObject({ p99: null, maxMs: 7200 });
  });
  it("compares separate windows on the same server and reports isolated peaks", () => {
    const samples = [50, 60, 55, 300, 75, 60, 67].map((rssMiB, second) => {
      const gauges = {
        rssMiB,
        active: 8,
        quotaRejected: 0,
        cpuSec: second / 4,
      };
      return { second, atelier: gauges, vigie: { ...gauges, rssMiB: 40 } };
    });
    expect(stability(samples, "atelier")).toMatchObject({
      initialMiB: 55,
      finalMiB: 67,
      rssDriftMiB: 12,
      cpuCores: 0.25,
      maxMiB: 300,
      peakActive: 8,
    });
    expect(stability(samples, "vigie").rssDriftMiB).toBe(0);
  });
});

describe("SSE integrity under load", () => {
  const first = { id: "100-0", temperature: 17, humidity: 32 };
  const second = { ...first, id: "100-1" };
  const a =
    "id: 100-0\nevent: reading\ndata: " + JSON.stringify(first) + "\n\n";
  const b =
    "id: 100-1\nevent: reading\ndata: " + JSON.stringify(second) + "\n\n";
  it("reassembles fragmented events, ignores heartbeats and detects duplicates or reordering", () => {
    const expected = new EventTrace();
    expected.add(first);
    expected.add(second);
    const digest = expected.digest();
    const actual = new EventTrace();
    for (const char of ": connected\n\n" + a + ": keepalive\n\n" + b)
      actual.push(char);
    expect(actual.count).toBe(2);
    expect(actual.digest()).toBe(digest);
    for (const text of [b + a, a + a + b, b]) {
      const other = new EventTrace();
      other.push(text);
      expect(other.digest()).not.toBe(digest);
    }
  });
  it("rejects mismatched identifiers, unexpected events and truncated frames", () => {
    expect(() =>
      new EventTrace().push(a.replace("id: 100-0", "id: 101-0")),
    ).toThrow();
    expect(() =>
      new EventTrace().push("event: unavailable\ndata: {}\n\n"),
    ).toThrow();
    const partial = new EventTrace();
    partial.push(a.slice(0, -1));
    expect(() => partial.digest()).toThrow();
  });
});
