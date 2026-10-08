import { describe, expect, it } from "vitest";
import { createPacedAdmissionReplay } from "./paced-admission-replay";

function fixture() {
  let now = 0;
  const pending = new Set<number>();
  const events: string[] = [];
  const launched: number[] = [];
  const drops: number[] = [];
  let successes = 0;
  let maximumPending = 0;
  // 400/s: earlier offer at 0, then eight due slots after a ~20 ms gap.
  const replay = createPacedAdmissionReplay(
    Array.from({ length: 9 }, (_, i) => i * 2.5), 100, 8,
    {
      now: () => now,
      pendingCount: () => pending.size,
      launch(index) {
        pending.add(index);
        launched.push(index);
        maximumPending = Math.max(maximumPending, pending.size);
        events.push(`launch:${index}:pending=${pending.size}`);
      },
      drop(index, reason) {
        drops.push(index);
        events.push(`drop:${index}:${reason}:pending=${pending.size}`);
      },
    },
  );
  return {
    replay, pending, events, launched, drops,
    setNow(value: number) { now = value; },
    ready(index: number) {
      // Readiness alone cannot run completion/finally during a sync pass.
      return Promise.resolve().then(() => {
        expect(pending.delete(index)).toBe(true);
        successes++;
        events.push(`complete:${index}:pending=${pending.size}`);
      });
    },
    get successes() { return successes; },
    get maximumPending() { return maximumPending; },
  };
}

describe("isolated replay characterizes intentional current synchronous catch-up burst semantics, not OS/GC cause", () => {
  it("keeps one pending through seven overdue launches and drops the eighth before microtask completion", async () => {
    const f = fixture();
    f.replay.admitArrivals();
    const completion = f.ready(0);
    f.setNow(20);
    f.replay.admitArrivals();
    expect(f.events).toEqual([
      "launch:0:pending=1",
      "launch:1:pending=2", "launch:2:pending=3", "launch:3:pending=4",
      "launch:4:pending=5", "launch:5:pending=6", "launch:6:pending=7",
      "launch:7:pending=8", "drop:8:capOverflow:pending=8",
    ]);
    expect(f.successes).toBe(0);
    expect(f.pending.size).toBe(8);
    expect(f.replay.consumed).toBe(9);
    expect(f.launched.length + f.drops.length).toBe(9);
    await completion;
    expect(f.events.at(-1)).toBe("complete:0:pending=7");
    await Promise.all(f.launched.slice(1).map(index => f.ready(index)));
    expect(f.pending.size).toBe(0);
    expect(f.successes / f.replay.consumed).toBe(8 / 9);
    // Algebraic R5 analogy, not an 8000-request fake benchmark: other
    // successful offers contribute to numerator AND all-offered denominator.
    const otherSuccessfulOffers = 7991;
    expect((otherSuccessfulOffers + f.successes) / (otherSuccessfulOffers + f.replay.consumed))
      .toBe(7999 / 8000);
    expect(7999 / 8000).toBeLessThan(1);
    f.replay.admitArrivals();
    expect(f.launched).toEqual([0, 1, 2, 3, 4, 5, 6, 7]); // no retry after drain
    expect(f.maximumPending).toBe(8);
  });

  it("draining a ready callback before catch-up frees one slot but never queues or exceeds cap", async () => {
    const f = fixture();
    f.replay.admitArrivals();
    const completion = f.ready(0);
    expect(f.pending.size).toBe(1);
    await completion;
    f.setNow(20);
    f.replay.admitArrivals();
    expect(f.events).toEqual([
      "launch:0:pending=1", "complete:0:pending=0",
      ...Array.from({ length: 8 }, (_, i) => `launch:${i + 1}:pending=${i + 1}`),
    ]);
    expect(f.drops).toEqual([]);
    expect(f.maximumPending).toBe(8);
    expect(f.replay.consumed).toBe(f.launched.length + f.drops.length);
    await Promise.all(f.launched.slice(1).map(index => f.ready(index)));
    f.replay.admitArrivals();
    expect(f.launched.length).toBe(9);
    expect(f.successes / f.replay.consumed).toBe(1);
  });

  it("consumes overflow permanently even for a larger backlog with callbacks already drained", () => {
    const pending = new Set<number>();
    const drops: string[] = [];
    const replay = createPacedAdmissionReplay(
      Array.from({ length: 10 }, (_, i) => i * 2.5), 100, 8,
      { now: () => 25, pendingCount: () => pending.size,
        launch: index => { pending.add(index); },
        drop: (index, reason) => { drops.push(`${index}:${reason}`); } },
    );
    replay.admitArrivals();
    expect(pending.size).toBe(8);
    expect(drops).toEqual(["8:capOverflow", "9:capOverflow"]);
    pending.clear();
    replay.admitArrivals();
    expect(pending.size).toBe(0);
    expect(replay.consumed).toBe(10);
  });

  it("uses a fixed due cutoff, phase-end precedence, and retains future offers in phase-end accounting", () => {
    let now = 5;
    const events: string[] = [];
    const replay = createPacedAdmissionReplay([0, 2.5, 5, 7.5], 6, 1, {
      now: () => now, pendingCount: () => events.length,
      launch(index) { events.push(`launch:${index}`); now = 6; },
      drop(index, reason) { events.push(`${index}:${reason}`); },
    });
    replay.admitArrivals();
    expect(events).toEqual(["launch:0", "1:overdueAtPhaseEnd", "2:overdueAtPhaseEnd"]);
    expect(replay.consumed).toBe(3);
    replay.finishPhase();
    expect(events.at(-1)).toBe("3:overdueAtPhaseEnd");
    expect(replay.consumed).toBe(4);
  });
});
