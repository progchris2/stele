import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextSlot } from "stele-scheduler";
import { afterEach, expect, it, vi } from "vitest";
import type { CleanupSchedule } from "../src/config";
import { Project } from "../src/project";
import {
  checkSchedule,
  type ScheduleResult,
} from "../src/migration-schedule";
import { ScheduleLoop } from "../src/scheduler-loop";

const daily = { dailyAtUtc: "03:15" };

const utc = (date: string, time = "03:15") =>
  Date.parse(date + "T" + time + ":00Z");
const previous = (completedAt: number) => ({
  scheduledAt: completedAt,
  completedAt,
  status: "unchanged" as const,
  trash: 0,
  purge: 0,
});
const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function runAt(cleanupSchedule: CleanupSchedule) {
  const root = mkdtempSync(join(tmpdir(), "stele-clock-"));
  roots.push(root);
  return (now: number) =>
    checkSchedule(
      new Project(root, {
        architecture: "base",
        drivers: ["mongodb"],
        persistence: "mongodb",
        templates: ".stele/templates",
        mappings: [],
        simulation: { comparison: { cleanupSchedule } },
      }),
      "once",
      () => now,
    );
}

it("observes UTC boundaries through leap days, year changes and clock corrections", () => {
  const at = utc("2028-02-29");
  expect(nextSlot(daily, at - 1)).toBe(at);
  expect(nextSlot(daily, at)).toBe(at);
  expect(nextSlot(daily, at + 1)).toBe(at);
  expect(nextSlot(daily, at - 1, previous(at))).toBe(utc("2028-03-01"));
  expect(
    nextSlot(daily, utc("2026-12-31", "23:59"), previous(utc("2026-12-31"))),
  ).toBe(utc("2027-01-01"));
  expect(
    nextSlot(
      { dailyAtUtc: "00:00" },
      utc("2026-12-31", "23:59"),
      previous(utc("2026-12-31")),
    ),
  ).toBe(utc("2027-01-01", "00:00"));
});

it("catches up only the last missed UTC slot after a restart without losing today's future slot", async () => {
  const run = runAt(daily);
  const first = utc("2026-03-28");
  expect((await run(first - 1)).status).toBe("waiting");
  expect((await run(first)).status).toBe("unchanged");
  const resumed = utc("2026-04-04", "02:00");
  const next = new Date(utc("2026-04-04")).toISOString();
  expect(await run(resumed)).toMatchObject({
    status: "unchanged",
    lastRun: { scheduledAt: new Date(utc("2026-04-03")).toISOString() },
    nextRunAt: next,
  });
  expect(await run(resumed + 1)).toMatchObject({
    status: "waiting",
    nextRunAt: next,
  });
  expect((await run(utc("2026-04-04"))).status).toBe("unchanged");
});

it("waits for the configured interval after one catch-up even across many missed periods", async () => {
  const run = runAt({ everyMinutes: 60 });
  const first = utc("2026-03-28");
  expect((await run(first)).status).toBe("unchanged");
  expect((await run(first + 3599999)).status).toBe("waiting");
  const later = utc("2026-04-12", "05:40");
  const next = new Date(utc("2026-04-12", "06:40")).toISOString();
  expect(await run(later)).toMatchObject({
    status: "unchanged",
    lastRun: {
      scheduledAt: new Date(utc("2026-04-12", "05:15")).toISOString(),
    },
    nextRunAt: next,
  });
  expect(await run(later + 1)).toMatchObject({
    status: "waiting",
    nextRunAt: next,
  });
  expect((await run(later + 3600000)).status).toBe("unchanged");
});

const waiting: ScheduleResult = {
  kind: "schedule",
  status: "waiting",
  due: false,
  nextRunAt: null,
  lastRun: null,
};

it("never overlaps a slow check and drains it exactly once at shutdown", async () => {
  vi.useFakeTimers();
  let release!: (event: ScheduleResult) => void;
  const check = vi.fn(
    () =>
      new Promise<ScheduleResult>((resolve) => {
        release = resolve;
      }),
  );
  const notify = vi.fn();
  const loop = new ScheduleLoop(check, notify);
  loop.start();
  loop.start();
  await vi.advanceTimersByTimeAsync(300000);
  expect(check).toHaveBeenCalledTimes(1);
  let stopped = false;
  const done = loop.stop().then(() => {
    stopped = true;
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(stopped).toBe(false);
  release(waiting);
  await done;
  await vi.advanceTimersByTimeAsync(300000);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("retries after one minute without exposing child errors, then wakes on a close deadline", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  let count = 0;
  const loop = new ScheduleLoop(async () => {
    if (++count === 1) throw new Error("private data");
    return { ...waiting, nextRunAt: new Date(Date.now() + 5000).toISOString() };
  }, notify);
  loop.start();
  await vi.advanceTimersByTimeAsync(59999);
  expect(count).toBe(1);
  expect(notify).toHaveBeenCalledWith({
    kind: "schedule",
    status: "failed",
    nextRunAt: null,
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(count).toBe(2);
  await vi.advanceTimersByTimeAsync(5000);
  expect(count).toBe(3);
  await loop.stop();
  expect(vi.getTimerCount()).toBe(0);
});
