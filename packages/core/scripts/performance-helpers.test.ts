import { test, expect } from "vitest";
import { Admission, admitArrivals, arrivalsDue, cpuDelta, expectedResponseBody, latencyDistributions, offerWindowYields, percentile, scheduledArrivals, validateResponse } from "./performance-helpers";
test("nearest-rank percentiles preserve input and empty samples", () => {
  const a = [4, 1, 3, 2];
  expect(percentile(a, .5)).toBe(2); expect(percentile(a, .99)).toBe(4);
  expect(percentile([], .5)).toBeNull(); expect(a).toEqual([4, 1, 3, 2]);
});
test("paced arrivals count missed ticks and stop at finite total", () => {
  expect(arrivalsDue(100, 1000, 2, 500)).toBe(99);
  expect(arrivalsDue(10000, 1000, 499, 500)).toBe(1);
});
test("half-open arrivals begin at zero with no manufactured terminal drop", () => {
  const total = scheduledArrivals(1000, 4);
  expect(total).toBe(4);
  expect(arrivalsDue(0, 4, 0, total)).toBe(1);
  expect(arrivalsDue(750, 4, 1, total)).toBe(3);
  expect(arrivalsDue(999.99, 4, 4, total)).toBe(0);
  expect(total - (1 + 3)).toBe(0);
  expect(scheduledArrivals(1001, 4)).toBe(5);
  expect(arrivalsDue(0, 0, 0, 0)).toBe(0);
});
test("cap overflow is distinct from scheduled arrivals overdue at phase end", () => {
  const total = scheduledArrivals(1000, 4), processed = arrivalsDue(250, 4, 0, total);
  const admission = admitArrivals(processed, 1);
  expect(admission).toEqual({ launched: 1, capOverflow: 1 });
  expect(total - processed).toBe(2); // Genuine unprocessed arrivals, not cap overflow.
});
test("validated success checks exact body and drives count/latency, separate from status class", () => {
  const valid = { status: 200, latencyMs: 2, ...validateResponse(200, expectedResponseBody) };
  const corrupt = { status: 200, latencyMs: 100, ...validateResponse(200, "y".repeat(1024)) };
  const other2xx = { status: 201, latencyMs: 50, ...validateResponse(201, expectedResponseBody) };
  const failed = { status: 0, latencyMs: 10, validatedSuccess: false, error: "transport" };
  expect(corrupt.validatedSuccess).toBe(false); expect(corrupt.error).toBeDefined();
  const samples = [valid, corrupt, other2xx, failed], latency = latencyDistributions(samples);
  expect(latency.success!.count).toBe(samples.filter(s => s.validatedSuccess).length);
  expect(latency.success!.p99).toBe(2);
  expect(latency.fault!.count).toBe(3); expect(latency["2xx"]!.count).toBe(3);
});
test("CPU normalizes each process numerator using its matching snapshot clock", () => {
  const server = cpuDelta({ at: 100, cpu: { user: 1000, system: 2000 } }, { at: 300, cpu: { user: 101000, system: 102000 } });
  expect(server).toEqual({ userUs: 100000, systemUs: 100000, intervalMs: 200, oneCorePercent: 100 });
  const driver = cpuDelta({ at: 150, cpu: { user: 0, system: 0 } }, { at: 250, cpu: { user: 100000, system: 0 } });
  expect(driver.oneCorePercent).toBe(100); expect(driver.intervalMs).toBe(100);
  expect(() => cpuDelta({ at: 1, cpu: { user: 0, system: 0 } }, { at: 1, cpu: { user: 0, system: 0 } })).toThrow();
});
test("offer-window yields include tail completions, not completion-window RPS", () => {
  const yields = offerWindowYields(12, 10, 2000);
  expect(yields).toEqual({ completedOfferWindowYieldRPS: 6, successfulOfferWindowYieldRPS: 5 });
  expect(yields).not.toHaveProperty("completedRPS"); expect(yields).not.toHaveProperty("successRPS");
});
test("caller timeout never releases raw admission", async () => {
  const slots = new Admission(1); let release!: () => void;
  const raw = slots.retain(() => new Promise<void>(r => { release = r; }))!;
  await Promise.resolve();
  await Promise.race([raw, Promise.resolve("deadline")]);
  expect(slots.active).toBe(1); expect(slots.retain(async () => {})).toBeUndefined();
  release(); await raw; expect(slots.active).toBe(0); expect(slots.max).toBe(1);
});
