import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { ScheduleResult } from "./migration-schedule";

import { ScheduleLoop, type ScheduleFailure } from "stele-scheduler";
export { ScheduleLoop };
export type { ScheduleResult };

type Event = ScheduleResult | ScheduleFailure;
type Check = () => Promise<ScheduleResult>;

// Keep blocking filesystem work and application module imports off the HTTP
// event loop. Each tick reads a fresh project, including changes to ORM config.
export function scheduleCheck(
  cwd: string,
  env: NodeJS.ProcessEnv,
  bundledCommand?: () => string[],
): Check {
  const local = join(import.meta.dir, "schedule-worker.ts");
  return async () => {
    // A bundled application may only have a direct dependency on the
    // package that registered its scheduler. Let that adapter resolve it.
    const command = existsSync(local) && existsSync(join(import.meta.dir, "scheduler-loop.ts"))
      ? [local]
      : bundledCommand?.() ?? [
          join(dirname(createRequire(join(cwd, "package.json")).resolve("stele-migrations/scheduler")), "schedule-worker.ts")
        ];
    const child = Bun.spawn(
      // The parent has already selected the environment. Reading .env a
      // second time could override an application's explicit ConfigService.
      [process.execPath, "--no-env-file", ...command],
      {
        cwd,
        env,
        // A terminal interrupt belongs to the supervisor. Let this one
        // transaction finish and continue awaiting its exit.
        detached: true,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
      },
    );
    const [exitCode, output] = await Promise.all([
      child.exited,
      new Response(child.stdout).json(),
    ]);
    const event = output as ScheduleResult;
    if (
      event.kind !== "schedule" ||
      (exitCode !== 0 && event.status !== "blocked")
    )
      throw new Error("Cannot check the cleanup schedule.");
    return event;
  };
}

export function describeTick(event: Event) {
  return (
    "Cleanup schedule · " +
    event.status +
    (event.nextRunAt ? " · Next run " + event.nextRunAt : "") +
    ("cleanup" in event && event.cleanup?.blockedReason
      ? " · " + event.cleanup.blockedReason
      : "") +
    ("cleanup" in event && event.cleanup
      ? " · Trash " +
        event.cleanup.summary.trash +
        " · Purge " +
        event.cleanup.summary.purge
      : "") +
    (event.status === "failed"
      ? " · Check stele.config.ts and run migration:schedule --status."
      : "")
  );
}

export async function runForeground(json: boolean) {
  const loop = new ScheduleLoop(
    scheduleCheck(process.cwd(), process.env),
    (event) => {
      process.stdout.write(
        (json ? JSON.stringify(event) : describeTick(event)) + "\n",
      );
    },
  );
  let end!: () => void;
  const stopped = new Promise<void>((resolve) => {
    end = resolve;
  });
  process.on("SIGINT", end);
  process.on("SIGTERM", end);
  try {
    loop.start();
    await stopped;
    await loop.stop();
  } finally {
    process.off("SIGTERM", end);
    process.off("SIGINT", end);
  }
  return "";
}
