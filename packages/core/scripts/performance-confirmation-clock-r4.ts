import { config, type Arrival, type Gate } from "./performance-confirmation-metrics-r4";

export type EpochSample = { localBeforeMs: number; epochMs: number; localAfterMs: number };
export type SignalIssuance = { signal: string; before: EpochSample; after: EpochSample; delivered: boolean };
export const sampleEpoch = (local = () => performance.now()): EpochSample => {
  const localBeforeMs = local(), epochMs = Date.now(), localAfterMs = local();
  return { localBeforeMs, epochMs, localAfterMs };
};
const finiteSample = (s: EpochSample) => Number.isFinite(s.localBeforeMs) && Number.isFinite(s.localAfterMs) && Number.isSafeInteger(s.epochMs) && s.epochMs > 0 && s.localAfterMs >= s.localBeforeMs;
const offset = (s: EpochSample) => ({ lower: s.epochMs-s.localAfterMs, upper: s.epochMs+config.clock.epochQuantumMs-s.localBeforeMs });

// Anchor bounds never move. Validation observes uncertainty/drift; it does not
// fit a replacement offset to make a clock step or a failed result disappear.
export class FrozenEpochClock {
  readonly anchor: EpochSample;
  private lastLocalMs = -Infinity;
  private sampleCount = 0;
  private maximumSpanMs = 0;
  private maximumOffsetSeparationMs = 0;
  private invalidCount = 0;
  private readonly issues: string[] = [];
  private readonly snapshots: EpochSample[] = [];
  private readonly fixedOffsetBounds: {lower:number;upper:number};
  constructor(private readonly local = () => performance.now(), calibration: EpochSample[] = [sampleEpoch(local)]) {
    if (!calibration.length) throw new Error("Missing pre-traffic epoch calibration");
    this.anchor = calibration[0]!;
    this.fixedOffsetBounds = { lower: Math.max(...calibration.map(s=>offset(s).lower)), upper: Math.min(...calibration.map(s=>offset(s).upper)) };
    for (const sample of calibration) this.observe(sample, true);
    if (this.fixedOffsetBounds.lower > this.fixedOffsetBounds.upper) { this.invalidCount++; this.issues.push("Pre-traffic epoch calibration has no common offset"); }
  }
  capture(retain = false) { const s = sampleEpoch(this.local); this.observe(s, retain); return s; }
  observe(s: EpochSample, retain = false) {
    this.sampleCount++;
    if (retain) this.snapshots.push(s);
    const reject = (reason: string) => { this.invalidCount++; if (this.issues.length < config.clock.diagnosticCap) this.issues.push(reason); };
    if (!finiteSample(s) || !finiteSample(this.anchor)) { reject("Invalid epoch/monotonic snapshot"); return; }
    const span = s.localAfterMs-s.localBeforeMs;
    this.maximumSpanMs = Math.max(this.maximumSpanMs, span);
    if (span > config.clock.maximumSnapshotSpanMs) reject("Snapshot bracket exceeded frozen limit");
    if (s.localBeforeMs < this.lastLocalMs) reject("Local monotonic snapshot regressed");
    this.lastLocalMs = s.localAfterMs;
    const base = this.fixedOffsetBounds, current = offset(s);
    const separation = Math.max(0, current.lower-base.upper, base.lower-current.upper);
    this.maximumOffsetSeparationMs = Math.max(this.maximumOffsetSeparationMs, separation);
    if (separation > config.clock.maximumOffsetSeparationMs) reject("Epoch step/drift outside frozen offset bounds");
  }
  report() {
    return { valid: this.invalidCount === 0, anchor: this.anchor, offsetBounds: { ...this.fixedOffsetBounds }, sampleCount: this.sampleCount, maximumSpanMs: this.maximumSpanMs, maximumOffsetSeparationMs: this.maximumOffsetSeparationMs, invalidCount: this.invalidCount, issues: [...this.issues], snapshots: [...this.snapshots], adjustmentCount: 0 };
  }
  mapEpoch(lowerEpochMs: number, upperEpochMs: number) {
    const fixed = this.fixedOffsetBounds, allowance = config.clock.maximumOffsetSeparationMs;
    return { lowerMs: lowerEpochMs-fixed.upper-allowance, upperMs: upperEpochMs-fixed.lower+allowance };
  }
}
export async function calibrateEpochClock() {
  const samples: EpochSample[] = [];
  for (let i=0;i<config.clock.calibrationSamples;i++) {
    samples.push(sampleEpoch());
    if (i+1<config.clock.calibrationSamples) await new Promise<void>(resolve=>setTimeout(resolve,config.clock.calibrationSpacingMs));
  }
  return new FrozenEpochClock(()=>performance.now(),samples);
}
export type ClockReport = ReturnType<FrozenEpochClock["report"]>;
export type RestartHandshake = { requestAnchorMs: number; responseEndMs: number };
export function mapSignal(clock: FrozenEpochClock, parent: ClockReport | null, issuance: SignalIssuance | null, handshake: RestartHandshake | null, driverOriginMs = 0) {
  const issues: string[] = [];
  if (!clock.report().valid) issues.push("Driver clock validation failed");
  if (!parent?.valid) issues.push("Parent clock validation missing/failed");
  if (!issuance || !handshake) return { valid: false, issues: [...issues,"Signal issuance/handshake missing"], interval: null, uncertaintyMs: null, handoffMs: null, issuanceSpanMs: null, epochBracket: null };
  const before = issuance.before, after = issuance.after;
  const issuanceSpanMs = after.localAfterMs-before.localBeforeMs;
  const handoffMs = handshake.responseEndMs-handshake.requestAnchorMs;
  if (!finiteSample(before) || !finiteSample(after) || !issuance.delivered || after.epochMs < before.epochMs || issuanceSpanMs < 0 || issuanceSpanMs > config.clock.maximumIssuanceSpanMs) issues.push("Invalid/unbounded actual signal issuance bracket");
  if (!Number.isFinite(handoffMs) || handoffMs < 0 || handoffMs > config.clock.maximumHandshakeMs) issues.push("Invalid/unbounded restart request handshake");
  const epochBracket = { lowerMs: before.epochMs, upperMs: after.epochMs+config.clock.epochQuantumMs };
  const mapped = clock.mapEpoch(epochBracket.lowerMs, epochBracket.upperMs);
  // driverOriginMs belongs to this same driver's performance.now domain.
  const interval = { lowerMs: mapped.lowerMs-driverOriginMs, upperMs: mapped.upperMs-driverOriginMs };
  const uncertaintyMs = (interval.upperMs-interval.lowerMs)/2;
  if (!Number.isFinite(uncertaintyMs) || uncertaintyMs < 0 || uncertaintyMs > config.clock.maximumUncertaintyMs) issues.push("Signal mapping uncertainty exceeded frozen limit");
  // Causal ordering is checked, not used to refit or clip the frozen mapping.
  if (interval.upperMs < handshake.requestAnchorMs || interval.lowerMs > handshake.responseEndMs) issues.push("Issuance is before request or in the future beyond its response");
  return { valid: issues.length === 0, issues, interval, uncertaintyMs, handoffMs, issuanceSpanMs, epochBracket };
}
export type SignalMapping = ReturnType<typeof mapSignal>;
const restartStatus = (row: Arrival) => row.status === 0 || (row.status === 503 && row.emptyBody === true);
export function classifyRestartFailure(row: Arrival, mapping: SignalMapping): "expected" | "unexpected" | "inconclusive" {
  if (row.validatedSuccess || !restartStatus(row)) return "unexpected";
  if (!mapping.interval || !mapping.epochBracket || row.launchedMs === undefined || row.completedMs === undefined || row.launchedEpochMs === undefined || row.completedEpochMs === undefined) return "inconclusive";
  const local = mapping.interval, epoch = mapping.epochBracket, quantum = config.clock.epochQuantumMs, window = config.restartWindowMs;
  if (mapping.valid && row.launchedMs >= local.upperMs && row.launchedEpochMs >= epoch.upperMs && row.completedMs < local.lowerMs+window && row.completedEpochMs+quantum < epoch.lowerMs+window) return "expected";
  // Only boundary overlaps are uncertain; failures provably before issuance or
  // beyond its latest possible deadline remain unexpected, never masked.
  if (row.launchedMs < local.lowerMs || row.launchedEpochMs+quantum <= epoch.lowerMs || row.completedMs >= local.upperMs+window || row.completedEpochMs >= epoch.upperMs+window) return "unexpected";
  return "inconclusive";
}
export function observationWindow(atMs: number, epochMs: number | undefined, mapping: SignalMapping): "inside" | "outside" | "inconclusive" {
  if (!mapping.valid || !mapping.interval || !mapping.epochBracket || epochMs === undefined) return "inconclusive";
  const local = mapping.interval, epoch = mapping.epochBracket;
  if (atMs >= local.upperMs && atMs < local.lowerMs+config.restartWindowMs && epochMs >= epoch.upperMs && epochMs+config.clock.epochQuantumMs < epoch.lowerMs+config.restartWindowMs) return "inside";
  if (atMs < local.lowerMs || atMs >= local.upperMs+config.restartWindowMs || epochMs+config.clock.epochQuantumMs <= epoch.lowerMs || epochMs >= epoch.upperMs+config.restartWindowMs) return "outside";
  return "inconclusive";
}
export function clockGates(driver: ClockReport, parent: ClockReport | null, mapping: SignalMapping, ambiguous: number): Gate[] {
  const observed = (name: string, actual: number | null, limit: number): Gate => ({ name, actual, limit, status: actual !== null && actual <= limit ? "pass" : "inconclusive" });
  return [
    { name: "clock.validity", actual: { driverValid: driver.valid, parentValid: parent?.valid ?? false, mappingValid: mapping.valid, issues: mapping.issues }, limit: "All frozen clock and causal-handshake validations valid", status: mapping.valid ? "pass" : "inconclusive" },
    observed("clock.mappingUncertaintyMs", mapping.uncertaintyMs, config.clock.maximumUncertaintyMs),
    observed("clock.driverSnapshotSpanMs", driver.maximumSpanMs, config.clock.maximumSnapshotSpanMs),
    observed("clock.parentSnapshotSpanMs", parent?.maximumSpanMs ?? null, config.clock.maximumSnapshotSpanMs),
    observed("clock.driverOffsetSeparationMs", driver.maximumOffsetSeparationMs, config.clock.maximumOffsetSeparationMs),
    observed("clock.parentOffsetSeparationMs", parent?.maximumOffsetSeparationMs ?? null, config.clock.maximumOffsetSeparationMs),
    observed("clock.issuanceSpanMs", mapping.issuanceSpanMs, config.clock.maximumIssuanceSpanMs),
    observed("clock.handoffMs", mapping.handoffMs, config.clock.maximumHandshakeMs),
    observed("clock.ambiguousOutcomes", ambiguous, config.clock.ambiguousOutcomes),
  ];
}
// Retain the numeric observation and unchanged threshold, but do not assert a
// fail/pass from a timing population whose classification is inconclusive.
export function timingDependentGate(g: Gate, unknown: number, knownUnexpected: number): Gate {
  return unknown > 0 && knownUnexpected === 0 ? { ...g, status: "inconclusive" } : g;
}
