import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  defineConfig,
  type DistributedLock,
  type PersistenceDriver,
} from "../src/config";
import { Project } from "../src/project";
import { runMaintenance } from "../src/migration-baseline-maintenance";
import { journalId } from "../src/migration-baseline-history";
import { checkSchedule } from "../src/migration-schedule";
import { scheduleCoordinator } from "../src/migration-schedule-coordinator";
import { withSqlSchedule } from "stele-scheduler/sql";
import {
  ScheduleBusy,
  type ScheduleCheckpoint,
} from "stele-scheduler/store";
import { ScheduleLoop } from "../src/scheduler-loop";

vi.mock("stele-scheduler/sql", () => ({ withSqlSchedule: vi.fn() }));

const root = () => mkdtempSync(join(tmpdir(), "stele-distributed-"));
let cwd: string;
const namespace = "api-prod";
const postgres = "postgresql://user:private@db.example/app";

function project(
  lock: DistributedLock = { namespace },
  drivers: PersistenceDriver[] = ["database"],
) {
  return new Project(cwd, {
    architecture: "base",
    persistence: drivers[0] ?? "memory",
    templates: ".stele/templates",
    mappings: [],
    drivers,
    simulation: {
      comparison: {
        cleanupSchedule: { everyMinutes: 60, distributedLock: lock },
      },
    },
  });
}

beforeEach(() => {
  cwd = root();
  vi.stubEnv("PERSISTENCE_DRIVER", undefined);
  vi.stubEnv("DATABASE_URL", postgres);
  vi.stubEnv("MONGODB_URL", "mongodb://one:27017,two:27017/api?replicaSet=rs0");
  vi.stubEnv("STELE_SCHEDULER_URL", undefined);
  vi.stubEnv("STELE_SCHEDULER_SERVER_ID", undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  rmSync(cwd, { force: true, recursive: true });
});

it("rejects malformed or ambiguous lock settings and reserved application tables", () => {
  for (const distributedLock of [
    null,
    true,
    [],
    {},
    { namespace: "" },
    { namespace: "a".repeat(64) },
    { namespace: "foo/bar" },
    { namespace, scope: "server" },
    { namespace, backend: "sqlite" },
    { namespace, url: postgres },
    { namespace, ttl: 0 },
  ]) {
    expect(() =>
      defineConfig({
        simulation: {
          comparison: {
            cleanupSchedule: {
              dailyAtUtc: "03:15",
              distributedLock: distributedLock as DistributedLock,
            },
          },
        },
      }),
    ).toThrow("cleanupSchedule");
  }
  expect(() =>
    defineConfig({
      mappings: [
        {
          source: "src/Task.ts",
          entity: "Task",
          table: "stele_cleanup_schedule",
          drivers: ["mongodb"],
        },
      ],
    }),
  ).toThrow("mapping");
});

it("uses the project's persistent family and requires an explicit choice for mixed projects", () => {
  const get = (
    drivers: PersistenceDriver[],
    lock = { namespace } as DistributedLock,
  ) => scheduleCoordinator(project(lock, drivers)).coordination;
  expect(get(["orm"])).toEqual({
    namespace,
    backend: "postgres",
    scope: "shared",
  });
  vi.stubEnv("DATABASE_URL", "mysql://db/app");
  expect(get(["database", "orm"])?.backend).toBe("mysql");
  expect(get(["mongodb"])?.backend).toBe("mongodb");
  vi.stubEnv("PERSISTENCE_DRIVER", "mongodb");
  expect(() => get(["mongodb", "orm"])).toThrow("distributedLock.backend");
  expect(
    get(["mongodb", "orm"], { namespace, backend: "mysql" })?.backend,
  ).toBe("mysql");
  vi.stubEnv("STELE_SCHEDULER_URL", postgres);
  expect(get(["mongodb", "orm"])?.backend).toBe("postgres");
  expect(() => get(["orm"], { namespace, backend: "mysql" })).toThrow(
    "STELE_SCHEDULER_URL",
  );
  expect(() => get(["database"], { namespace, scope: "per-server" })).toThrow(
    "STELE_SCHEDULER_SERVER_ID",
  );
  vi.stubEnv("STELE_SCHEDULER_SERVER_ID", "..");
  expect(() => get(["database"], { namespace, scope: "per-server" })).toThrow(
    "STELE_SCHEDULER_SERVER_ID",
  );
});

it("never falls back to local storage on an invalid or inaccessible coordinator", async () => {
  vi.stubEnv("DATABASE_URL", "sqlite://./app.sqlite");
  await expect(checkSchedule(project(), "once")).rejects.toThrow(
    "SQLite is local only",
  );
  vi.stubEnv("STELE_SCHEDULER_URL", "postgres://private@db/");
  await expect(checkSchedule(project(), "status")).rejects.toThrow(
    "STELE_SCHEDULER_URL",
  );
  vi.stubEnv("STELE_SCHEDULER_URL", postgres);
  vi.mocked(withSqlSchedule).mockRejectedValue(
    new Error("private diagnostic " + postgres),
  );
  await expect(checkSchedule(project(), "once")).rejects.toThrow(
    /^Distributed cleanup coordination failed \(postgres\)\.[^:]+$/,
  );
  expect(await checkSchedule(project({ namespace }, []), "once")).toMatchObject(
    { status: "disabled" },
  );
  expect(withSqlSchedule).toHaveBeenCalledOnce();
  expect(readdirSync(cwd)).toEqual([]);
});

it("uses the database clock with one lock across cadences and separate records by scope", async () => {
  const current = Date.parse("2027-01-03T02:11:00Z");
  const checkpoints = new Map<string, ScheduleCheckpoint>();
  const locks = new Set<string>();
  const now = async () => current;
  vi.mocked(withSqlSchedule).mockImplementation(
    async (_engine, _url, id, readonly, run) => {
      locks.add(id);
      return run({
        now,
        read: async (key) => checkpoints.get(key),
        save: async (key, value) => {
          expect(readonly).toBe(false);
          checkpoints.set(key, value);
        },
        assertHeld: async () => {},
      });
    },
  );
  const run = (lock: DistributedLock = { namespace }) =>
    checkSchedule(project(lock), "once", () => 0);
  expect(await run()).toMatchObject({
    status: "unchanged",
    lastRun: { completedAt: new Date(current).toISOString() },
  });
  vi.stubEnv("STELE_SCHEDULER_SERVER_ID", "host-a");
  expect((await run()).status).toBe("waiting");
  const local = { namespace, scope: "per-server" } as const;
  expect((await run(local)).status).toBe("unchanged");
  vi.stubEnv("STELE_SCHEDULER_SERVER_ID", "host-b");
  expect((await run(local)).status).toBe("unchanged");
  const changed = project(local);
  changed.settings.simulation.comparison!.cleanupSchedule!.everyMinutes = 90;
  expect((await checkSchedule(changed, "once")).status).toBe("unchanged");
  expect(checkpoints.size).toBe(4);
  expect(locks.size).toBe(1);
  expect((await run({ namespace: "api-staging" })).status).toBe("unchanged");
  expect(locks.size).toBe(2);
  expect(readdirSync(cwd)).toEqual([]);
});

function auditHistory() {
  const instance = project();
  instance.settings.simulation.comparison!.auditRetention = {
    keep: 1,
    olderThanDays: 1,
    trashRetentionDays: 1,
  };
  const base = ".stele/baselines/migrations/";
  const day = 86_400_000;
  const start = Date.UTC(2035, 0, 10);
  const createAudit = (time: number) => {
    const confirmedAt = new Date(time).toISOString();
    const id = journalId(confirmedAt);
    instance.create(
      base + "audit-maintenance/" + id + ".json",
      JSON.stringify({
        schemaVersion: 1,
        operation: "prune-audits",
        status: "completed",
        id,
        confirmedAt,
        confirmation: "yes",
        simulationId: null,
        forced: false,
        reason: null,
        scope: { engines: ["database/postgres"], version: null },
        entries: [
          {
            id: journalId(confirmedAt),
            action: "trash",
            targets: ["database/postgres/000001_users"],
            bytes: 42,
            sha256: "a".repeat(64),
          },
        ],
      }),
    );
    return id;
  };
  const oldest = createAudit(start - 4 * day);
  createAudit(start - 3 * day);
  instance.finish(false);
  return { instance, base, day, start, oldest };
}

it("keeps the original if a trash receipt changes during the final ownership check", async () => {
  const { instance, base, start, oldest } = auditHistory();
  const receipt = join(cwd, base, "audit-trash", oldest + ".receipt.json");
  const original = join(cwd, base, "audit-maintenance", oldest + ".json");
  const run = () => checkSchedule(new Project(cwd, instance.settings), "once");
  const save = vi.fn();
  let saved: string | undefined;
  vi.mocked(withSqlSchedule).mockImplementation(
    async (_engine, _url, _id, _readonly, work) =>
      work({
        read: async () => undefined,
        now: async () => start,
        save,
        assertHeld: async () => {
          if (!saved && existsSync(receipt)) {
            saved = readFileSync(receipt, "utf8");
            writeFileSync(receipt, saved + " ");
          }
        },
      }),
  );
  await expect(run()).rejects.toThrow("receipt changed");
  expect(save).not.toHaveBeenCalled();
  expect(existsSync(original)).toBe(true);
  writeFileSync(receipt, saved!);
  await expect(run()).resolves.toMatchObject({
    status: "completed",
    recovery: "resumed",
  });
  expect(save).toHaveBeenCalledOnce();
  expect(existsSync(original)).toBe(false);
});

it.each([true, false])(
  "reconciles an uncertain remote commit (acknowledged by server = %s)",
  async (persisted) => {
    const { instance, base, start, day } = auditHistory();
    let now = start;
    let last: ScheduleCheckpoint | undefined;
    let first = true;
    const save = vi.fn(async (_key: string, value: ScheduleCheckpoint) => {
      if (persisted || !first) last = value;
      if (first) {
        first = false;
        throw new Error("lost response");
      }
    });
    vi.mocked(withSqlSchedule).mockImplementation(
      async (_engine, _url, _id, _readonly, work) =>
        work({
          now: async () => now,
          read: async () => last,
          save,
          assertHeld: async () => {},
        }),
    );
    const run = () =>
      checkSchedule(new Project(cwd, instance.settings), "once");
    await expect(run()).rejects.toThrow("coordination failed");
    const logs = () => readdirSync(join(cwd, base, "audit-maintenance")).sort();
    const published = logs();
    if (!persisted) now += day * 3;
    const outcome = await run();
    expect(outcome).toMatchObject({
      status: persisted ? "waiting" : "completed",
      lastRun: {
        trash: 1,
        purge: 0,
        completedAt: new Date(start).toISOString(),
      },
    });
    expect(save).toHaveBeenCalledTimes(persisted ? 1 : 2);
    if (!persisted) expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
    expect(logs()).toEqual(published);
    expect(readdirSync(join(cwd, base, ".cleanup"))).toEqual([]);
  },
);

it("starts the grace period at confirmation after a long interactive review", async () => {
  const { instance, base, day, start, oldest } = auditHistory();
  let time = start;
  const files = new Project(cwd, instance.settings);
  const request = {
    cleanup: { trigger: "command" as const, purgeExpired: true },
    clock: async () => time,
    ask: async () => {
      time += 2 * day;
      return "yes";
    },
    yes: false,
    dryRun: false,
    json: true,
    configUnchanged: () => true,
    engines: new Set(["database/postgres"]),
    version: undefined,
    incomplete: false,
  };
  const result = await runMaintenance(files, request);
  expect(result).toMatchObject({
    status: "completed",
    summary: { trash: 1, purge: 0 },
  });
  const receipt = files.read(base + "audit-trash/" + oldest + ".receipt.json");
  expect(JSON.parse(receipt!).movedAt).toBe(
    new Date(start + 2 * day).toISOString(),
  );
  files.finish(false);
  const preview = await runMaintenance(new Project(cwd, instance.settings), {
    ...request,
    dryRun: true,
  });
  expect(preview).toMatchObject({ status: "dry-run", summary: { purge: 0 } });
});

it("retries distributed contention without waiting for a full interval", async () => {
  vi.useFakeTimers();
  vi.mocked(withSqlSchedule).mockRejectedValue(new ScheduleBusy());
  const busy = await checkSchedule(project(), "once");
  expect(busy).toMatchObject({
    status: "busy",
    coordination: { namespace, backend: "postgres", scope: "shared" },
  });
  const check = vi
    .fn()
    .mockResolvedValueOnce(busy)
    .mockResolvedValue({ ...busy, status: "waiting" });
  const loop = new ScheduleLoop(check, vi.fn());
  loop.start();
  await vi.advanceTimersByTimeAsync(999);
  expect(check).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(4001);
  expect(check).toHaveBeenCalledTimes(2);
  await loop.stop();
  expect(vi.getTimerCount()).toBe(0);
});
