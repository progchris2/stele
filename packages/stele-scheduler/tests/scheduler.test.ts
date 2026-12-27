import { afterEach, expect, it, vi } from "vitest";
import {
  isScheduleCadence,
  nextSlot,
  ScheduleLoop,
  type ScheduleTiming,
} from "../src";

afterEach(() => {
  vi.useRealTimers();
});

it("accepts exactly one supported cadence and leaves task options alone", () => {
  for (const valid of [
    { dailyAtUtc: "23:59", queue: "email" },
    { dailyAtUtc: "00:00" },
    { everyMinutes: 1 },
    { everyMinutes: 525600 },
  ])
    expect(isScheduleCadence(valid)).toBe(true);
  for (const invalid of [
    null,
    {},
    { dailyAtUtc: "24:00" },
    { dailyAtUtc: "03:60" },
    { dailyAtUtc: "3:15" },
    { dailyAtUtc: "02:00", everyMinutes: undefined },
    { everyMinutes: 0 },
    { everyMinutes: 1.5 },
    { everyMinutes: 525601 },
  ])
    expect(isScheduleCadence(invalid)).toBe(false);
  expect(() => nextSlot({ everyMinutes: 0 }, 0)).toThrow("cadence");
});

it("uses UTC and catches up only the latest missed slot from application timestamps", () => {
  const cadence = { dailyAtUtc: "03:00" };
  const now = Date.parse("2032-03-01T02:59:59Z");
  const last = Date.parse("2032-02-19T03:00:00Z");
  const due = Date.parse("2032-02-29T03:00:00Z");
  expect(nextSlot(cadence, now)).toBe(now + 1000);
  expect(nextSlot(cadence, now, { scheduledAt: last, completedAt: last })).toBe(
    due,
  );
  expect(nextSlot(cadence, now, { scheduledAt: due, completedAt: now })).toBe(
    now + 1000,
  );
});

it("runs a custom job on completion-based intervals and preserves its typed events", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const cadence = { everyMinutes: 2 };
  let last: ScheduleTiming | undefined;
  const deliveries: number[] = [];
  const loop = new ScheduleLoop(
    async () => {
      const now = Date.now();
      const scheduledAt = nextSlot(cadence, now, last);
      if (scheduledAt <= now) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        last = { scheduledAt, completedAt: Date.now() };
        return {
          status: "delivered",
          message: { scheduledAt },
          nextRunAt: new Date(
            nextSlot(cadence, Date.now(), last),
          ).toISOString(),
        };
      }
      return {
        status: "waiting",
        nextRunAt: new Date(scheduledAt).toISOString(),
      };
    },
    (event) => {
      if ("message" in event && event.message)
        deliveries.push(event.message.scheduledAt);
    },
  );
  loop.start();
  await vi.advanceTimersByTimeAsync(129_999);
  expect(deliveries).toEqual([0]);
  await vi.advanceTimersByTimeAsync(1);
  await loop.stop();
  expect(deliveries).toEqual([0, 125_000]);
  expect(vi.getTimerCount()).toBe(0);
});

it("drains the current check before a concurrent restart can run another one", async () => {
  vi.useFakeTimers();
  const check = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return {
      status: "completed",
      nextRunAt: new Date(Date.now() + 1000).toISOString(),
    };
  });
  const loop = new ScheduleLoop(check, vi.fn());
  loop.start();
  await vi.advanceTimersByTimeAsync(1);
  const draining = loop.stop();
  loop.start();
  await vi.advanceTimersByTimeAsync(1999);
  await draining;
  expect(check).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(1);
  await loop.stop();
  expect(vi.getTimerCount()).toBe(0);
});
