import { createHash } from "node:crypto";
import { validSchedulerId, type DistributedLock } from "./config";
import type { Project } from "./project";
import {
  ScheduleBusy,
  withScheduleStore,
  type ScheduleCheckpoint,
} from "stele-scheduler/store";
import type { RemoteScheduleStore } from "stele-scheduler";
import { withSqlSchedule } from "stele-scheduler/sql";
import { withMongoSchedule } from "stele-scheduler/mongo";

export type Coordination = Required<DistributedLock>;
export type CleanupStore = {
  identity?: string;
  read(
    key: string,
  ): ScheduleCheckpoint | undefined | Promise<ScheduleCheckpoint | undefined>;
  save(key: string, value: ScheduleCheckpoint): void | Promise<void>;
  now?(): Promise<number>;
  assertHeld?(): Promise<void>;
};

function digest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function engine(url: string) {
  // MongoDB permits a comma-separated seed list, which is not a WHATWG URL.
  if (/^mongodb(?:\+srv)?:\/\/[^/?#\s]+\/[^/?#\s]+(?:\?[^#]*)?$/.test(url))
    return "mongodb";
  if (!URL.canParse(url)) return;
  const parsed = new URL(url);
  if (!parsed.hostname || !/^\/[^/]+$/.test(parsed.pathname) || parsed.hash)
    return;
  if (/^postgres(?:ql)?:\/\//.test(url)) return "postgres";
  if (url.startsWith("mysql://")) return "mysql";
}

function database(project: Project, lock: DistributedLock) {
  const dedicated = process.env.STELE_SCHEDULER_URL;
  const mongo = project.settings.drivers.includes("mongodb");
  const sql = project.settings.drivers.some((d) => d !== "mongodb");
  // Never infer the coordinator from the command's selected subset of drivers.
  if (dedicated === undefined && !lock.backend && mongo && sql)
    throw new Error(
      "Set distributedLock.backend or STELE_SCHEDULER_URL for a mixed SQL and MongoDB project.",
    );
  const useMongo = lock.backend ? lock.backend === "mongodb" : mongo;
  const source =
    dedicated !== undefined
      ? "STELE_SCHEDULER_URL"
      : useMongo
        ? "MONGODB_URL"
        : "DATABASE_URL";
  const url = process.env[source];
  const backend = url && engine(url);
  if (
    !url ||
    !backend ||
    (lock.backend && backend !== lock.backend) ||
    (dedicated === undefined && useMongo !== (backend === "mongodb"))
  )
    throw new Error(
      "Invalid " +
        source +
        " for distributed cleanup. Use a matching PostgreSQL, MySQL or MongoDB URL with a database name. SQLite is local only.",
    );
  return { url, backend } as const;
}

export function scheduleCoordinator(project: Project) {
  const lock =
    project.settings.simulation.comparison?.cleanupSchedule?.distributedLock;
  if (!lock)
    return {
      coordination: undefined,
      run: <T>(readonly: boolean, work: (store: CleanupStore) => Promise<T>) =>
        withScheduleStore(project, readonly, work),
    };
  const { namespace, scope = "shared" } = lock;
  const server =
    scope === "per-server" ? process.env.STELE_SCHEDULER_SERVER_ID : "";
  if (scope === "per-server" && !validSchedulerId(server))
    throw new Error(
      "Set a stable STELE_SCHEDULER_SERVER_ID for per-server cleanup.",
    );
  const { backend, url } = database(project, lock);
  const coordination: Coordination = { namespace, scope, backend };
  // All maintenance writers share one lock. Only the checkpoint varies with
  // cadence, target set, baseline location and (for local files) server.
  const namespaceKey = digest("stele-cleanup", namespace);
  const checkpoint = (key: string) =>
    digest("stele-checkpoint", namespace, scope, server ?? "", key);
  async function run<T>(
    readonly: boolean,
    work: (store: CleanupStore) => Promise<T>,
  ) {
    const unavailable = new Error(
      "Distributed cleanup coordination failed (" +
        backend +
        "). Check the database connection, permissions and lock ownership.",
    );
    // Drivers can include credentials or server diagnostics in exceptions.
    // Preserve filesystem and review errors, including cancelled confirmations.
    async function protect<R>(call: () => Promise<R>) {
      try {
        return await call();
      } catch {
        throw unavailable;
      }
    }
    let failed: { error: unknown } | undefined;
    async function admitted(store: RemoteScheduleStore) {
      try {
        return await work({
          identity: digest(
            namespaceKey,
            backend,
            scope,
            server ?? "",
            url.replace(/\/\/[^/]*@/, "//").split("?")[0]!,
          ),
          now: () => protect(() => store.now()),
          read: (key) => protect(() => store.read(checkpoint(key))),
          save: (key, value) =>
            protect(() => store.save(checkpoint(key), value)),
          assertHeld: () => protect(() => store.assertHeld()),
        });
      } catch (error) {
        failed = { error };
        throw error;
      }
    }
    try {
      return backend === "mongodb"
        ? await withMongoSchedule(
            project,
            url,
            namespaceKey,
            readonly,
            admitted,
          )
        : await withSqlSchedule(backend, url, namespaceKey, readonly, admitted);
    } catch (error) {
      if (failed) throw failed.error;
      if (error instanceof ScheduleBusy) throw error;
      throw unavailable;
    }
  }
  return { coordination, run };
}
