import { describe, expect, it } from "vitest";
import { Scheduler, distribution, type Offer, type Policy } from "./load-driver-calibration-scheduler";
import type { RequestResult } from "./load-driver-calibration-request";
function settlement(now: number, outcome: RequestResult["outcome"] = "success", bodyComplete = outcome === "success"): RequestResult {
  return { outcome, settledMs: now, ...(bodyComplete ? { bodyCompletedMs: now, status: 200 } : {}), bodyComplete, validatedSuccess: outcome === "success", bytes: bodyComplete ? 1024 : 0, expectedBytes: 1024, validation: { statusOk: bodyComplete ? true : null, lengthExact: bodyComplete ? true : null, contentExact: bodyComplete ? true : null } };
}
function settleAborted(scheduler: Scheduler, now: number) {
  for (const id of [...scheduler.active.keys()]) scheduler.complete(id, { ...settlement(now, "tail-abort"), abortReason: "tail-abort" });
}
function setup(policy: Policy = "bounded-fifo-open-loop", duration = 1000, queue = 64, cap = 8, deadline = 2000) {
  const dispatched: Offer[] = [];
  const scheduler = new Scheduler(policy,duration,400,queue,cap,deadline,row=>dispatched.push(row));
  return { scheduler, dispatched };
}
describe("actual calibration scheduler", () => {
  it("has immutable half-open 400/s timestamps and no offers added by the tail", () => {
    const {scheduler:s} = setup(); expect(s.rows).toHaveLength(400); expect(s.rows.at(-1)!.scheduledMs).toBe(997.5);
    expect(()=>Object.assign(s.rows[0]!, { scheduledMs: 123 })).toThrow();
    s.tick(1000); s.tick(1500); expect(s.due).toBe(0); expect(s.undueDrops).toBe(400); expect(s.counts().finalConservation).toBe(true);
  });
  it("counts due catchups and faithfully reproduces frozen immediate cap drops", () => {
    const {scheduler:s} = setup("frozen-r5-immediate-catchup-control");
    s.tick(100); expect(s.due).toBe(41); expect(s.launched).toBe(8); expect(s.overflow).toBe(33); expect(s.queue).toHaveLength(0);
    s.cleanup(1000); settleAborted(s, 1000); expect(s.counts().cutConservation).toBe(true); expect(s.counts().finalConservation).toBe(true);
  });
  it("checks live phase end inside the frozen due loop", () => {
    const {scheduler:s} = setup("frozen-r5-immediate-catchup-control"); let calls=0;
    s.tick(20,()=>++calls <= 2 ? 20 : 1000); s.close(); expect(s.launched).toBe(2); expect(s.overflow).toBe(0); expect(s.undueDrops).toBe(398);
  });
  it("bounds queue at 64 plus eight active, drops overflow, drains FIFO on each completion", () => {
    const {scheduler:s,dispatched} = setup(); s.tick(200);
    expect(s.due).toBe(81); expect(s.queue).toHaveLength(64); expect(s.active.size).toBe(8); expect(s.overflow).toBe(9);
    s.complete(0,settlement(201)); expect(dispatched.at(-1)!.id).toBe(8); expect(s.queue).toHaveLength(63);
    s.complete(1,settlement(202)); expect(dispatched.at(-1)!.id).toBe(9);
    s.close(); expect(s.counts().cutConservation).toBe(true); s.cleanup(3000); settleAborted(s, 3000);
    expect(s.queue).toHaveLength(0); expect(s.active.size).toBe(0); expect(s.counts().finalConservation).toBe(true);
  });
  it("charges queue and scheduler lateness through full-body completion", () => {
    const {scheduler:s} = setup("bounded-fifo-open-loop",100,64,1);
    s.tick(10); s.complete(0,settlement(20)); s.complete(1,settlement(30));
    const row=s.rows[1]!; expect(row.queueWaitMs).toBe(17.5); expect(row.dispatchBodyMs).toBe(10); expect(row.endToEndMs).toBe(27.5);
    expect(row.endToEndMs).toBe(row.queueWaitMs!+row.dispatchBodyMs!);
  });
  it("expires queued offers at scheduled-arrival deadline without dispatch and conserves ownership", () => {
    const {scheduler:s} = setup("bounded-fifo-open-loop",100,64,1,20); s.tick(10); s.complete(0,settlement(30,"deadline"));
    expect(s.rows[1]!.outcome).toBe("queued-deadline"); expect(s.rows[1]!.dispatchedMs).toBeUndefined();
    s.close(); expect(s.counts().cutConservation).toBe(true); s.cleanup(200); expect(s.counts().finalConservation).toBe(true);
  });
  it("drains post-cut without changing the cut snapshot and tolerates late callbacks", () => {
    const {scheduler:s} = setup("bounded-fifo-open-loop",10,64,1); s.tick(9); s.close();
    expect(s.queuedAtCut).toBe(3); s.complete(0,settlement(11)); expect(s.rows[1]!.dispatchedMs).toBe(11);
    s.cleanup(2100); expect(s.active.has(1)).toBe(true);
    s.complete(1, { ...settlement(2101,"tail-abort"), abortReason: "tail-abort", status: 200, bytes: 16 });
    s.complete(1,settlement(2200)); expect(s.rows[1]!.outcome).toBe("tail-abort");
    expect(s.rows[1]).toMatchObject({ settledMs: 2101, bytes: 16, abortReason: "tail-abort", bodyComplete: false });
    expect(s.rows[1]!.endToEndMs).toBeUndefined();
    expect(s.counts().cutConservation).toBe(true); expect(s.counts().finalConservation).toBe(true);
  });
  it("separates successful bodies, failed complete bodies and incomplete settlements", () => {
    const { scheduler:s } = setup("bounded-fifo-open-loop",20,64,8); s.tick(19);
    s.complete(0, { ...settlement(22), bodyCompletedMs: 20 });
    s.complete(1, { ...settlement(100,"invalid-body",true), bytes: 1023, validation: { statusOk: true, lengthExact: false, contentExact: true } });
    s.complete(2, { ...settlement(110,"http-status",true), status: 503, validation: { statusOk: false, lengthExact: true, contentExact: true } });
    s.complete(3,settlement(200,"transport")); s.complete(4,settlement(300,"body-error"));
    s.complete(5,settlement(400,"deadline")); s.complete(6,settlement(450,"tail-abort"));
    s.complete(7, { ...settlement(501,"deadline",true), bodyCompletedMs: 500 }); s.close();
    const metrics = s.bodyMetrics();
    expect(metrics.successfulBody.endToEnd).toEqual({ count: 1, p95: 20, p99: 20, max: 20 });
    expect(metrics.successfulBody.dispatchToBody.max).toBe(1);
    expect(Object.keys(metrics.failedFullBodyByOutcome).sort()).toEqual(["deadline", "http-status", "invalid-body"]);
    expect(metrics.failedFullBodyByOutcome["invalid-body"]!.endToEnd).toEqual({ count: 1, p95: 97.5, p99: 97.5, max: 97.5 });
    expect(metrics.failedFullBodyByOutcome["http-status"]!.endToEnd.max).toBe(105);
    expect(metrics.failedFullBodyByOutcome.deadline!.endToEnd.max).toBe(482.5);
    for (const id of [3,4,5,6]) {
      expect(s.rows[id]!.settledMs).toBeDefined(); expect(s.rows[id]!.bodyCompletedMs).toBeUndefined();
      expect(s.rows[id]!.endToEndMs).toBeUndefined(); expect(s.rows[id]!.dispatchBodyMs).toBeUndefined();
    }
    expect(s.rows[0]!.settledMs).toBe(22); expect(s.rows[0]!.endToEndMs).toBe(20);
    expect(s.counts().cutConservation).toBe(true); expect(s.counts().finalConservation).toBe(true);
  });
  it("leaves queued expiry lazy while no slot is available (unchanged semantics)", () => {
    const { scheduler:s } = setup("bounded-fifo-open-loop",100,4,1,20); s.tick(10);
    s.pump(30); expect(s.queue).toHaveLength(4); expect(s.expiredQueued).toBe(0);
    s.complete(0,settlement(30,"deadline")); expect(s.queue).toHaveLength(0); expect(s.expiredQueued).toBe(4);
    s.close(); expect(s.counts().cutConservation).toBe(true); expect(s.counts().finalConservation).toBe(true);
  });
  it("reports nearest-rank p95/p99/max and empty distributions explicitly", () => {
    expect(distribution(Array.from({length:100},(_,i)=>i+1))).toEqual({count:100,p95:95,p99:99,max:100});
    expect(distribution([])).toEqual({count:0,p95:null,p99:null,max:null});
  });
});
