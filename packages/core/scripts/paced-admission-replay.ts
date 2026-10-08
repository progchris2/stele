/**
 * Isolated policy replay, NOT an imported/executed production driver path.
 * Mirrors performance-confirmation-driver-r5.ts:156–167: snapshot the due
 * cutoff, consume each due offer synchronously, check phase end before cap,
 * and never queue/retry a drop. The caller owns pending-operation callbacks
 * (driver launch/finally at lines 86–108) and the yield between passes.
 */
export function createPacedAdmissionReplay(
  scheduledMs: readonly number[],
  phaseEndMs: number,
  cap: number,
  kernel: {
    now(): number;
    pendingCount(): number;
    launch(index: number): void;
    drop(index: number, reason: "capOverflow" | "overdueAtPhaseEnd"): void;
  },
) {
  let next = 0;
  return {
    admitArrivals() {
      const clock = kernel.now();
      while (next < scheduledMs.length && scheduledMs[next]! <= clock) {
        const index = next++;
        if (kernel.now() >= phaseEndMs) kernel.drop(index, "overdueAtPhaseEnd");
        else if (kernel.pendingCount() >= cap) kernel.drop(index, "capOverflow");
        else kernel.launch(index);
      }
    },
    finishPhase() {
      while (next < scheduledMs.length) kernel.drop(next++, "overdueAtPhaseEnd");
    },
    get consumed() { return next; },
  };
}
