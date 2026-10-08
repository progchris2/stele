import frozen from "./performance-confirmation-config-r5.json";
export const config = frozen;
export type Arrival = { phase: string; scheduledMs: number; launchedMs?: number; completedMs?: number; latenessMs?: number; latencyMs?: number; status?: number; bodyExact?: boolean; emptyBody?: boolean; generation?: string | null; pid?: number | null; validatedSuccess?: boolean; drop?: "capOverflow" | "overdueAtPhaseEnd"; error?: string; expectedRestartFailure?: boolean; launchedEpochMs?: number; completedEpochMs?: number; clockInconclusive?: boolean };
export const quantile = (values: number[], fraction: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction)-1)]!;
};
export function validateConfig(value: unknown): asserts value is typeof config {
  // Exact comparison deliberately rejects extra fields as well as weakened budgets.
  if (JSON.stringify(value) !== JSON.stringify(config)) throw new Error("Configuration differs from frozen confirmation contract");
  if (config.signals.length * config.phases.reduce((sum,p) => sum+p.durationMs,0) !== 225000) throw new Error("Offer duration mismatch");
}
export function expectedRestartFailure(row: Arrival, signalMs: number | null): boolean {
  return signalMs !== null && !row.validatedSuccess && row.launchedMs !== undefined && row.completedMs !== undefined &&
    row.launchedMs >= signalMs && row.completedMs < signalMs + config.restartWindowMs &&
    (row.status === 0 || (row.status === 503 && row.emptyBody === true));
}
export function validatedResponse(status: number, body: string, generation: string | null, pid: number | null, known: {generation:string;pid:number}[]): boolean {
  return status === 200 && body === "x".repeat(1024) && known.some(g => g.generation === generation && g.pid === pid);
}
export function offers(phase: string, startMs: number, durationMs: number, rate: number): Arrival[] {
  return Array.from({length:Math.ceil(durationMs*rate/1000)},(_,i)=>({phase,scheduledMs:startMs+i*1000/rate}));
}
export function accounting(rows: Arrival[]) {
  const completed = rows.filter(r => r.completedMs !== undefined);
  const valid = completed.filter(r => r.validatedSuccess);
  return { offered: rows.length, launched: rows.filter(r => r.launchedMs !== undefined).length, completed: completed.length,
    success: valid.length, expectedRestartFailures: completed.filter(r => r.expectedRestartFailure).length,
    unexpected: completed.filter(r => !r.validatedSuccess && !r.expectedRestartFailure && !r.clockInconclusive).length,
        inconclusive: completed.filter(r => r.clockInconclusive).length,
    capOverflow: rows.filter(r => r.drop === "capOverflow").length, overdueAtPhaseEnd: rows.filter(r => r.drop === "overdueAtPhaseEnd").length,
    p95Ms: quantile(valid.map(r => r.latencyMs!), .95), p99Ms: quantile(valid.map(r => r.latencyMs!), .99),
    latenessP99Ms: quantile(rows.filter(r => r.launchedMs !== undefined).map(r => r.latenessMs!), .99),
    latenessMaxMs: quantile(rows.filter(r => r.launchedMs !== undefined).map(r => r.latenessMs!), 1) };
}
export type Observation = { atMs: number; kind: "ready" | "work"; ok: boolean; generation: string | null; epochMs?: number | undefined };
export function recovery(observations: Observation[], signalMs: number, replacement: string) {
  let start: number | null = null, ready = 0, work = 0;
  for (const row of [...observations].sort((a,b) => a.atMs-b.atMs)) {
    if (row.atMs < signalMs) continue;
    if (!row.ok || row.generation !== replacement) { start = null; ready = 0; work = 0; continue; }
    start ??= row.atMs;
    if (row.kind === "ready") ready++; else work++;
    if (row.atMs-start >= config.sustainedRecoveryMs && ready >= config.sustainedReadinessMinimum && work >= config.sustainedValidatedMinimum)
      return { startMs: start, endMs: row.atMs, elapsedFromSignalMs: row.atMs-signalMs, ready, work, generation: replacement };
  }
  return null;
}
export type Gate = { name: string; status: "pass" | "fail" | "inconclusive"; limit: unknown; actual: unknown };
export function gate(name: string, actual: number | null, limit: number, equality = false): Gate {
  return { name, status: actual === null ? "inconclusive" : (equality ? actual === limit : actual <= limit) ? "pass" : "fail", limit, actual };
}
export function memoryGrowth(samples: {atMs:number;server:{generation:string;rss:number}}[], generation: string, recoveredMs: number | null, idleEndMs: number) {
  const baseline = recoveredMs === null ? [] : samples.filter(s => s.server.generation === generation && s.atMs >= recoveredMs && s.atMs < recoveredMs+config.baselineHealthyMs).map(s=>s.server.rss);
  const idle = samples.filter(s => s.server.generation === generation && s.atMs >= idleEndMs-config.finalIdleMs && s.atMs < idleEndMs).map(s=>s.server.rss);
  const baselineMedian = quantile(baseline,.5), idleMedian = quantile(idle,.5);
  return { generation, baselineCount:baseline.length, idleCount:idle.length, baselineMedian, idleMedian,
    growthBytes: baseline.length < config.minimumMemorySamples || idle.length < config.minimumMemorySamples ? null : idleMedian!-baselineMedian! };
}
export function phaseGates(phase: string, rows: Arrival[], cpuPercent: number): Gate[] {
  const a = accounting(rows), healthy = ["warmup","nominal","restored"].includes(phase);
  const gates = [gate(`${phase}.unexpected`,a.unexpected,0,true), gate(`${phase}.drops`,a.capOverflow+a.overdueAtPhaseEnd,0,true), gate(`${phase}.driverCPUPercentOneCore`,cpuPercent,80)];
  if (a.inconclusive > 0 && a.unexpected === 0) gates[0] = { ...gates[0]!, status: "inconclusive" };
    if (rows.length) gates.push(gate(`${phase}.driverLatenessP99Ms`,a.latenessP99Ms,10),gate(`${phase}.driverLatenessMaxMs`,a.latenessMaxMs,100));
  if (healthy) gates.push(gate(`${phase}.successFraction`,a.success/a.offered,1,true),gate(`${phase}.p95Ms`,a.p95Ms,20),gate(`${phase}.p99Ms`,a.p99Ms,50));
  return gates;
}
export function trialDecision(gates: Gate[]): "pass" | "fail" | "inconclusive" {
  return gates.some(g=>g.status === "fail") ? "fail" : gates.some(g=>g.status === "inconclusive") ? "inconclusive" : "pass";
}
