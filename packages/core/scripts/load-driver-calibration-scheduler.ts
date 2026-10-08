import type { RequestResult } from "./load-driver-calibration-request";

export type Policy = "frozen-r5-immediate-catchup-control" | "bounded-fifo-open-loop";
export type Offer = Partial<Omit<RequestResult, "outcome">> & { id: number; readonly scheduledMs: number; dispatchedMs?: number; endToEndMs?: number; dispatchBodyMs?: number; queueWaitMs?: number; outcome?: string };
export class Scheduler {
  readonly rows: Offer[];
  readonly queue: Offer[] = [];
  readonly active = new Map<number, Offer>();
  next = 0; due = 0; overflow = 0; undueDrops = 0; expiredQueued = 0;
  maxQueue = 0; maxInflight = 0; queuedAtCut = 0; expiredAtCut = 0; launchedAtCut = 0; cut = false; launched = 0;
  constructor(readonly policy: Policy, readonly durationMs: number, readonly rate: number, readonly queueCap: number, readonly cap: number, readonly deadlineMs: number, readonly dispatch: (row: Offer) => void) {
    this.rows = Array.from({ length: Math.ceil(durationMs * rate / 1000) }, (_, id) => {
      const row: Offer = { id, scheduledMs: id * 1000 / rate };
      Object.defineProperty(row, "scheduledMs", { writable: false });
      return row;
    }).filter(row => row.scheduledMs < durationMs);
  }
  private launch(row: Offer, now: number) {
    row.dispatchedMs = now; row.queueWaitMs = now - row.scheduledMs;
    this.active.set(row.id, row); this.launched++; this.maxInflight = Math.max(this.maxInflight, this.active.size);
    this.dispatch(row);
  }
  pump(now: number) {
    // Expiry is evaluated only when a slot is available. Expired entries can occupy
    // the bounded queue while all slots are busy; this is not eager deadline eviction.
    while (this.queue.length && this.active.size < this.cap) {
      const row = this.queue.shift()!;
      if (now >= row.scheduledMs + this.deadlineMs) { row.outcome = "queued-deadline"; this.expiredQueued++; }
      else this.launch(row, now);
    }
  }
  tick(now: number, clock: () => number = () => now) {
    if (this.cut) { this.pump(now); return; }
    // Match frozen R5: outer half-open loop, captured due clock, live phase-end check per offer.
    if (now < this.durationMs) {
      while (this.next < this.rows.length && this.rows[this.next]!.scheduledMs <= now) {
        const row = this.rows[this.next++]!; this.due++;
        const live = clock();
        if (live >= this.durationMs) { row.outcome = "overdueAtPhaseEnd"; this.undueDrops++; }
        else if (this.policy === "frozen-r5-immediate-catchup-control") {
          if (this.active.size >= this.cap) { row.outcome = "capOverflow"; this.overflow++; }
          else this.launch(row, live);
        } else {
          this.pump(live);
          if (this.active.size < this.cap && !this.queue.length) this.launch(row, live);
          else if (this.queue.length < this.queueCap) { this.queue.push(row); this.maxQueue = Math.max(this.maxQueue, this.queue.length); }
          else { row.outcome = "queueOverflow"; this.overflow++; }
        }
      }
    } else this.close();
    this.pump(now);
  }
  close() {
    if (this.cut) return;
    this.cut = true; this.queuedAtCut = this.queue.length; this.launchedAtCut = this.launched; this.expiredAtCut = this.expiredQueued;
    while (this.next < this.rows.length) { this.rows[this.next++]!.outcome = "overdueAtPhaseEnd"; this.undueDrops++; }
  }
  complete(id: number, result: RequestResult) {
    const row = this.active.get(id); if (!row) return;
    Object.assign(row, result);
    if (result.bodyComplete && result.bodyCompletedMs !== undefined) {
      row.endToEndMs = result.bodyCompletedMs - row.scheduledMs;
      row.dispatchBodyMs = result.bodyCompletedMs - row.dispatchedMs!;
    }
    this.active.delete(id); this.pump(result.settledMs);
  }
  cleanup(now: number) {
    this.close();
    for (const row of this.queue.splice(0)) { row.outcome = "tail-queue-drop"; row.settledMs = now; this.expiredQueued++; }
    // Active requests retain ownership until their abort/body operation actually
    // settles, preserving partial bytes and the request's real abort reason.
  }
  bodyMetrics() {
    const metrics = (rows: Offer[]) => ({
      endToEnd: distribution(rows.flatMap(row => row.endToEndMs === undefined ? [] : [row.endToEndMs])),
      dispatchToBody: distribution(rows.flatMap(row => row.dispatchBodyMs === undefined ? [] : [row.dispatchBodyMs])),
    });
    const fullBodies = this.rows.filter(row => row.bodyComplete && row.bodyCompletedMs !== undefined);
    const failedBodies = fullBodies.filter(row => !row.validatedSuccess);
    const failedFullBodyByOutcome: Record<string, ReturnType<typeof metrics>> = {};
    for (const outcome of new Set(failedBodies.map(row => row.outcome!))) {
      failedFullBodyByOutcome[outcome] = metrics(failedBodies.filter(row => row.outcome === outcome));
    }
    return {
      successfulBody: metrics(fullBodies.filter(row => row.validatedSuccess)),
      failedFullBodyByOutcome,
    };
  }
  counts() {
    return { offered: this.rows.length, due: this.due, launched: this.launched, launchedAtCut: this.launchedAtCut, queuedAtCut: this.queuedAtCut, overflow: this.overflow, undueDrops: this.undueDrops, expiredQueued: this.expiredQueued, queued: this.queue.length, inflight: this.active.size, maxQueue: this.maxQueue, maxInflight: this.maxInflight,
      cutConservation: this.rows.length === this.launchedAtCut + this.queuedAtCut + this.overflow + this.undueDrops + this.expiredAtCut,
      finalConservation: this.rows.length === this.launched + this.queue.length + this.overflow + this.undueDrops + this.expiredQueued };
  }
}
export function distribution(values: number[]) {
  const sorted = [...values].sort((a,b) => a-b);
  const percentile = (p: number) => sorted.length ? sorted[Math.ceil(sorted.length*p)-1]! : null;
  return { count: sorted.length, p95: percentile(.95), p99: percentile(.99), max: sorted.at(-1) ?? null };
}
