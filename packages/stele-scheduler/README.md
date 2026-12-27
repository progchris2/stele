# Stele Scheduler 0.1.0

Schedule an asynchronous task in Bun 1.4.2 or newer. The timing API has no package dependencies. The optional storage adapters provide SQLite, PostgreSQL, MySQL and MongoDB coordination.

## Try a local build

From the repository root, create an archive.

```sh
mkdir -p dist
(cd packages/stele-scheduler && bun pm pack --destination ../../dist)
```

In a separate Bun project, run `bun add /path/to/stele/dist/stele-scheduler-0.1.0.tgz`.

## Run a task

The following example counts documents every ten minutes. The loop checks the time immediately and polls at least once per minute between deadlines. The task runs only when due.

```ts
import { nextSlot, ScheduleLoop, type ScheduleTiming } from "stele-scheduler";

const cadence = { everyMinutes: 10 };
let last: ScheduleTiming | undefined;

const loop = new ScheduleLoop(async () => {
  const now = Date.now();
  const scheduledAt = nextSlot(cadence, now, last);
  if (scheduledAt > now) {
    return { status: "waiting", nextRunAt: new Date(scheduledAt).toISOString() };
  }

  let documents = 0;
  for await (const _file of new Bun.Glob("**/*.md").scan(".")) documents++;
  last = { scheduledAt, completedAt: Date.now() };
  return {
    status: "counted",
    documents,
    nextRunAt: new Date(nextSlot(cadence, last.completedAt, last)).toISOString(),
  };
}, (event) => console.log(event));

loop.start();
process.once("SIGINT", () => void loop.stop());
process.once("SIGTERM", () => void loop.stop());
```

Use `{ dailyAtUtc: "03:15" }` for a daily UTC schedule or an integer `everyMinutes` from 1 to 525600 for a completion-based interval. Use `isScheduleCadence` to validate external timing settings. `nextSlot` takes epoch milliseconds. It returns one missed slot after downtime, then the next future slot after completion. For restart recovery, persist `last` after success and load it on startup. The example keeps this state in memory.

The loop awaits each check before scheduling the next one. Await `loop.stop()` to drain a running task. A rejected check emits a `failed` event without the error details and retries after a minute. A `busy` event with coordination metadata retries after a random delay of one to five seconds. Listeners receive repeated `waiting` and `disabled` events only when the status or next deadline changes. Use `nextRunAt` as an ISO date string, or `null` to check again in a minute.

## Coordinate writers

Import the desired adapter directly. Importing the timing API opens no database connection.

| Entry point | Functions | Storage |
| --- | --- | --- |
| `stele-scheduler/store` | `withScheduleStore` | Local SQLite transaction in `.stele/scheduler/cleanup.sqlite` |
| `stele-scheduler/sql` | `withSqlSchedule` | PostgreSQL transaction lock or MySQL connection lock |
| `stele-scheduler/mongo` | `withMongoSchedule`, `mongoScheduleSession` | Renewable MongoDB lease with majority writes |

The SQLite and MongoDB helpers take a `SchedulerProject` whose `path(file)` resolves paths relative to a trusted project root. `withMongoSchedule` loads `stele-mongodb` from that project. `mongoScheduleSession` accepts an existing database handle instead. Use stable, distinct 64-character hexadecimal namespace and checkpoint keys on remote adapters. Read-only calls inspect state without acquiring a write lock. A competing writer gets `ScheduleBusy` before its callback runs.

The adapters preserve the existing Stele cleanup storage formats. A `ScheduleCheckpoint` includes the two timing fields, a status of `completed` or `unchanged`, and the `trash` and `purge` counts. Use zero counts for unrelated tasks and keep their keys separate. Do all work inside the admitted callback. Check `assertHeld()` on remote stores before an external change. A checkpoint cannot roll back an email, file change or other side effect. Make those effects idempotent independently.
