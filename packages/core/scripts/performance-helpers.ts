export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  if (p < 0 || p > 1) throw new RangeError("percentile outside [0,1]");
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}
// Half-open offer window: arrival i is scheduled at i * 1000 / rate,
// beginning at zero, with no arrival at or after the deadline.
export function scheduledArrivals(durationMs: number, rate: number): number {
  return Math.ceil(durationMs * rate / 1000);
}
export function arrivalsDue(elapsedMs: number, rate: number, already: number, total: number): number {
  const scheduled = rate > 0 && elapsedMs >= 0 ? Math.floor(elapsedMs * rate / 1000) + 1 : 0;
  return Math.max(0, Math.min(total, scheduled) - already);
}
export function admitArrivals(due: number, available: number) {
  const launched = Math.min(due, Math.max(0, available));
  return { launched, capOverflow: due - launched };
}
export type LatencySample = { latencyMs: number; status: number; validatedSuccess: boolean; error?: string };
export const expectedResponseBody = "x".repeat(1024);
export function validateResponse(status: number, body: string) {
  const validatedSuccess = status === 200 && body === expectedResponseBody;
  return { validatedSuccess, ...(status === 200 && !validatedSuccess ? { error: "HTTP 200 body did not exactly match expected 1 KiB x payload" } : {}) };
}
export function latencyDistributions(samples: LatencySample[]) {
  const distributions: Record<string, { count: number; p50: number | null; p95: number | null; p99: number | null }> = {};
  for (const group of ["success", "fault", "2xx", "4xx", "5xx", "transport"]) {
    const values = samples.filter(s => group === "success" ? s.validatedSuccess : group === "fault" ? !s.validatedSuccess : group === "transport" ? s.status === 0 : Math.floor(s.status / 100) === Number(group[0])).map(s => s.latencyMs);
    distributions[group] = { count: values.length, p50: percentile(values, .5), p95: percentile(values, .95), p99: percentile(values, .99) };
  }
  return distributions;
}
export type CpuSnapshot = { at: number; cpu: { user: number; system: number } };
export function cpuDelta(start: CpuSnapshot, end: CpuSnapshot) {
  const intervalMs = end.at - start.at;
  if (intervalMs <= 0) throw new RangeError("CPU sample interval must be positive");
  const userUs = end.cpu.user - start.cpu.user, systemUs = end.cpu.system - start.cpu.system;
  return { userUs, systemUs, intervalMs, oneCorePercent: 100 * (userUs + systemUs) / (intervalMs * 1000) };
}
export function offerWindowYields(completed: number, success: number, durationMs: number) {
  return { completedOfferWindowYieldRPS: completed / (durationMs / 1000), successfulOfferWindowYieldRPS: success / (durationMs / 1000) };
}
export class Admission {
  active = 0;
  max = 0;
  constructor(readonly cap: number) {}
  retain<T>(work: () => Promise<T>): Promise<T> | undefined {
    if (this.active >= this.cap) return undefined;
    this.active++;
    this.max = Math.max(this.max, this.active);
    return Promise.resolve().then(work).finally(() => { this.active--; });
  }
}
