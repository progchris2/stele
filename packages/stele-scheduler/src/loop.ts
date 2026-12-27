/** A task can add any other fields to the events delivered to its listener. */
export interface ScheduleEvent {
  status: string;
  nextRunAt: string | null;
  coordination?: unknown;
}

export interface ScheduleFailure {
  kind: "schedule";
  status: "failed";
  nextRunAt: null;
}

/** One non-overlapping check at a time, including across stop and restart. */
export class ScheduleLoop<T extends ScheduleEvent = ScheduleEvent> {
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private pending: Promise<void> | undefined;
  private previous: T | ScheduleFailure | undefined;

  constructor(
    private readonly check: () => Promise<T>,
    private readonly notify: (event: T | ScheduleFailure) => void,
  ) {}

  start() {
    if (this.running) return;
    this.running = true;
    this.previous = undefined;
    if (!this.pending) this.arm(0);
  }

  private arm(delay: number) {
    this.timer = setTimeout(() => {
      this.pending = this.tick().then((next) => {
        this.pending = undefined;
        if (this.running) this.arm(next);
      });
    }, delay);
  }

  private async tick() {
    let event: T | ScheduleFailure;
    try {
      event = await this.check();
    } catch {
      // Never pass task errors (possibly containing credentials) to a logger.
      event = { kind: "schedule", status: "failed", nextRunAt: null };
    }
    if (
      event.status !== this.previous?.status ||
      event.nextRunAt !== this.previous.nextRunAt ||
      !["waiting", "disabled"].includes(event.status)
    )
      this.notify(event);
    this.previous = event;
    // Independent servers often wake at the same UTC boundary. Stagger
    // contenders so a waiting host can take its turn before the next slot.
    if (
      event.status === "busy" &&
      "coordination" in event &&
      event.coordination
    )
      return 1000 + Math.floor(Math.random() * 4000);
    // Recheck long waits each minute for config changes and clock jumps.
    const due = event.nextRunAt ? Date.parse(event.nextRunAt) : NaN;
    return Number.isFinite(due) && event.status !== "blocked"
      ? Math.min(60_000, Math.max(1000, due - Date.now()))
      : 60_000;
  }

  async stop() {
    this.running = false;
    clearTimeout(this.timer);
    await this.pending;
  }
}
