import type { ScheduleTiming } from "./cadence";

/** Resolve paths within a trusted project root. */
export interface SchedulerProject {
  path(file: string): string;
}

// Keep the existing record format for on-disk SQLite and remote checkpoints.
export type ScheduleCheckpoint = ScheduleTiming & {
  status: "completed" | "unchanged";
  trash: number;
  purge: number;
};

export interface ScheduleStore {
  read(key: string): ScheduleCheckpoint | undefined;
  save(key: string, value: ScheduleCheckpoint): void;
}

export class ScheduleBusy extends Error {
  constructor() {
    super("Another cleanup is running in this project.");
    this.name = "ScheduleBusy";
  }
}

export function validate(value: ScheduleCheckpoint) {
  if (
    !value ||
    Object.keys(value).length !== 5 ||
    (value.status !== "completed" && value.status !== "unchanged") ||
    value.scheduledAt > value.completedAt ||
    !Number.isFinite(new Date(value.completedAt).getTime()) ||
    ![value.scheduledAt, value.completedAt, value.trash, value.purge].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    throw new Error("Invalid cleanup schedule checkpoint.");
}

/** A single admission. Adapters must never retry the filesystem callback. */
export interface RemoteScheduleStore {
  now(): Promise<number>;
  read(key: string): Promise<ScheduleCheckpoint | undefined>;
  save(key: string, value: ScheduleCheckpoint): Promise<void>;
  assertHeld(): Promise<void>;
}
