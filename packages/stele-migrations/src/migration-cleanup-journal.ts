import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, posix, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Project } from "./project";
import { baselinePaths } from "./migration-baseline-history";
import type { CleanupReport } from "./migration-cleanup";
import type { CleanupStore } from "./migration-schedule-coordinator";
import { validate, type ScheduleCheckpoint } from "stele-scheduler/store";
import {
  conflict,
  digest,
  historyRoot,
  inspectFiles,
  planFiles,
  publishFile,
  publishFiles,
  syncDirectory,
  type CleanupFiles,
} from "./migration-cleanup-files";

type Slot = {
  key: string;
  scheduledAt: number;
  previous: ScheduleCheckpoint | null;
};
type Receipt = { request: string; result: CleanupReport };
type Operation = Receipt & {
  owner: string;
  files: CleanupFiles;
  slot?: Slot;
  checkpoint?: ScheduleCheckpoint;
};
type Pending = { path: string; operation: Operation; checksum: string };
const folder = (project: Project) =>
  posix.join(historyRoot(project), ".cleanup");

function markers(project: Project) {
  const dir = project.path(folder(project));
  return existsSync(dir)
    ? readdirSync(dir).filter((name) => name.endsWith(".pending.json"))
    : [];
}

// Reports outside cleanup and individual maintenance operations may run
// without a scheduler. They must not overwrite an interrupted batch.
export function guardCleanup(project: Project) {
  if (markers(project).length)
    conflict(
      "Resume the pending cleanup before changing its histories or reports.",
    );
}

function seal(data: Receipt | Operation) {
  return JSON.stringify({
    version: 1,
    checksum: digest(JSON.stringify(data)),
    data,
  });
}

function read<T extends Receipt>(content: string): T {
  try {
    const { version, checksum, data } = JSON.parse(content);
    if (
      version === 1 &&
      data?.result?.kind === "cleanup" &&
      ["completed", "unchanged"].includes(data.result.status) &&
      digest(JSON.stringify(data)) === checksum
    )
      return data;
  } catch {
    // Never echo a damaged manifest or report in a diagnostic.
  }
  return conflict("Invalid cleanup journal.");
}

// Each operation has its own filename. A previous writer finishing after
// COMMIT can only remove its own marker, never the next worker's plan.
export function retire(project: Project, path: string) {
  try {
    const file = project.path(path);
    unlinkSync(file);
    syncDirectory(dirname(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function pendingCleanup(
  project: Project,
  store: CleanupStore,
  readonly: boolean,
): Promise<Pending | undefined> {
  const dir = folder(project);
  const entries = markers(project);
  if (!entries.length) return;
  if (
    entries.length !== 1 ||
    !/^[a-f0-9-]{36}\.pending\.json$/.test(entries[0]!)
  )
    conflict("Ambiguous pending operations.");
  const path = posix.join(dir, entries[0]!);
  let content;
  try {
    content = project.read(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (content === undefined) return; // A confirmed transaction just retired it.
  const operation = read<Operation>(content);
  if (operation.owner !== (store.identity ?? "local"))
    conflict("The cleanup coordinator or server changed.");
  const { slot, checkpoint } = operation;
  if (slot) {
    const last = await store.read(slot.key);
    if (checkpoint && isDeepStrictEqual(checkpoint, last)) {
      // The process died after committing, before acknowledging completion.
      if (!readonly) retire(project, path);
      return;
    }
    if (!isDeepStrictEqual(slot.previous, last ?? null))
      conflict("The stored schedule checkpoint changed.");
  }
  return { path, operation, checksum: digest(content) };
}

export class CleanupJournal {
  private readonly disk: Project;
  private readonly request: string;
  private readonly receipt: string | undefined;
  private readonly reportDir: string | undefined;
  // Only retire a scheduled marker after the surrounding SQL/SQLite
  // transaction has committed, or Mongo has confirmed the checkpoint.
  committedPath?: string;
  constructor(
    project: Project,
    private readonly store: CleanupStore,
    private readonly pending: Pending | undefined,
    selection: unknown,
    key?: string,
    reportDir?: string,
  ) {
    this.disk = new Project(project.root, project.settings);
    this.reportDir =
      reportDir === undefined
        ? undefined
        : relative(project.root, project.path(reportDir)).replaceAll("\\", "/");
    const owner = store.identity ?? "local";
    const token = key ? digest(JSON.stringify([owner, key])) : null;
    this.receipt = token
      ? posix.join(folder(project), token + ".result.json")
      : undefined;
    this.request = digest(
      JSON.stringify([
        owner,
        baselinePaths(project).path,
        token,
        selection,
        this.reportDir,
      ]),
    );
  }

  async recover(readonly: boolean) {
    const saved = this.receipt && this.disk.read(this.receipt);
    const receipt = saved !== undefined ? read<Receipt>(saved) : undefined;
    if (receipt && receipt.request !== this.request)
      conflict("This idempotency key already belongs to another cleanup.");
    if (this.pending) {
      const { operation } = this.pending;
      if (operation.request !== this.request)
        conflict(
          "An interrupted cleanup is pending. Retry the original command and key.",
        );
      if (receipt && !isDeepStrictEqual(receipt.result, operation.result))
        conflict("The completed result does not match the pending cleanup.");
      if (readonly) {
        inspectFiles(
          this.disk,
          operation.files,
          operation.result,
          this.reportDir,
        );
        return {
          ...operation.result,
          status: "dry-run" as const,
          baselines: {
            ...operation.result.baselines,
            status: "dry-run" as const,
          },
          restorations: {
            ...operation.result.restorations,
            status: "dry-run" as const,
          },
          audits: { ...operation.result.audits, status: "dry-run" as const },
          recovery: "pending" as const,
        };
      }
      await this.applyCleanup(this.pending);
      return { ...operation.result, recovery: "resumed" as const };
    }
    if (receipt) return { ...receipt.result, recovery: "replayed" as const };
  }

  async publish(project: Project, result: CleanupReport, slot?: Slot) {
    if (result.status !== "completed" && result.status !== "unchanged")
      throw new Error("Cannot publish an unconfirmed cleanup.");
    const files = planFiles(this.disk, project, result, this.reportDir);
    if (!files.steps.length && !this.receipt) return;
    const operation: Operation = {
      owner: this.store.identity ?? "local",
      request: this.request,
      result,
      files,
      ...(slot ? { slot } : {}),
    };
    const path = posix.join(
      folder(project),
      crypto.randomUUID() + ".pending.json",
    );
    const content = seal(operation);
    await this.store.assertHeld?.();
    // Validate all destinations before creating an operation that needs recovery.
    guardCleanup(this.disk);
    if (inspectFiles(this.disk, files, result, this.reportDir).first !== 0)
      conflict("An output already exists.");
    publishFile(this.disk, path, null, content);
    await this.applyCleanup({ path, operation, checksum: digest(content) });
  }

  private async applyCleanup({ path, operation, checksum }: Pending) {
    const { files, result, slot } = operation;
    const verify = () => {
      if (digest(this.disk.read(path) ?? "") !== checksum)
        conflict("The cleanup journal changed.");
    };
    await publishFiles(
      this.disk,
      files,
      result,
      this.reportDir,
      this.store.assertHeld,
      verify,
    );
    await this.store.assertHeld?.();
    verify();
    if (slot) {
      this.committedPath = path;
      return;
    }
    if (this.receipt && this.disk.read(this.receipt) === undefined)
      publishFile(
        this.disk,
        this.receipt,
        null,
        seal({ request: this.request, result }),
      );
    retire(this.disk, path);
  }

  async checkpoint(value: ScheduleCheckpoint) {
    if (!this.committedPath) return value;
    const content = this.disk.read(this.committedPath);
    if (!content) return conflict("Missing scheduled cleanup journal.");
    const operation = read<Operation>(content);
    if (operation.request !== this.request || !operation.slot)
      return conflict("The scheduled cleanup journal changed.");
    if (operation.checkpoint) {
      validate(operation.checkpoint);
      return operation.checkpoint;
    }
    validate(value);
    await this.store.assertHeld?.();
    publishFile(
      this.disk,
      this.committedPath,
      digest(content),
      seal({ ...operation, checkpoint: value }),
    );
    return value;
  }
}
