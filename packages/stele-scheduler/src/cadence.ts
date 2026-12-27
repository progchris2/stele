export type ScheduleCadence =
  | { dailyAtUtc: string; everyMinutes?: never }
  | { everyMinutes: number; dailyAtUtc?: never };

export interface ScheduleTiming {
  scheduledAt: number;
  completedAt: number;
}

/** Validate timing fields without constraining a task's own configuration. */
export function isScheduleCadence(value: unknown): value is ScheduleCadence {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { dailyAtUtc, everyMinutes } = value as Partial<ScheduleCadence>;
  if (
    Object.hasOwn(value, "dailyAtUtc") === Object.hasOwn(value, "everyMinutes")
  )
    return false;
  return Object.hasOwn(value, "dailyAtUtc")
    ? typeof dailyAtUtc === "string" &&
        /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dailyAtUtc)
    : typeof everyMinutes === "number" &&
        Number.isSafeInteger(everyMinutes) &&
        everyMinutes >= 1 &&
        everyMinutes <= 525600;
}

const day = 86_400_000;

/** Return the most recent missed slot or the next future slot, in epoch
 * milliseconds. Intervals are measured from completion, even for long jobs. */
export function nextSlot(
  schedule: ScheduleCadence,
  now: number,
  last?: ScheduleTiming,
) {
  if (!isScheduleCadence(schedule))
    throw new Error("Invalid schedule cadence.");
  if (schedule.everyMinutes !== undefined) {
    if (!last) return now;
    const period = schedule.everyMinutes * 60_000;
    return (
      last.completedAt +
      Math.max(1, Math.floor((now - last.completedAt) / period)) * period
    );
  }
  const [hours, minutes] = schedule.dailyAtUtc.split(":").map(Number);
  const at = (hours! * 60 + minutes!) * 60_000;
  const today = Math.floor(now / day) * day + at;
  if (!last) return today;
  const latest = today > now ? today - day : today;
  const completed = Math.max(last.scheduledAt, last.completedAt);
  return Math.max(latest, (Math.floor((completed - at) / day) + 1) * day + at);
}
