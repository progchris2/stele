import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, posix } from "node:path";
import type { Project } from "./project";
import type { CleanupReport } from "./migration-cleanup";
import {
  archiveId,
  archiveIds,
  baselinePaths,
} from "./migration-baseline-history";
import { auditFolders } from "./migration-audit-record";

export function digest(data: string) {
  return createHash("sha256").update(data).digest("hex");
}

export function conflict(reason: string): never {
  throw new Error(
    "Cleanup recovery blocked. " +
      reason +
      " Check the original cleanup options, files and retention settings.",
  );
}

const hash = (value: string | undefined) =>
  value === undefined ? null : digest(value);
export const historyRoot = (project: Project) =>
  posix.dirname(baselinePaths(project).history);

export function syncDirectory(directory: string) {
  if (process.platform === "win32") return;
  const fd = openSync(directory, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// Publish only complete files. Temporary files never look like an archive,
// receipt, report or outstanding operation, even if killed during a write.
export function publishFile(
  project: Project,
  file: string,
  before: string | null,
  data: string | null,
) {
  const path = project.path(file);
  const parent = dirname(path);
  const verify = () => {
    if (hash(project.read(file)) !== before)
      conflict("A cleanup file changed during publication.");
  };
  if (data === null) {
    verify();
    unlinkSync(path);
  } else {
    const first = mkdirSync(parent, { recursive: true, mode: 0o700 });
    // Persist the directory entries as well when the first cleanup has to
    // create the entire history or report path.
    if (first) {
      let directory = parent;
      while (directory !== dirname(first) && directory !== dirname(directory)) {
        directory = dirname(directory);
        syncDirectory(directory);
      }
    }
    const temporary = project.path(file + "." + crypto.randomUUID() + ".tmp");
    const fd = openSync(
      temporary,
      "wx",
      before === null ? 0o600 : lstatSync(path).mode,
    );
    try {
      try {
        writeFileSync(fd, data);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      verify();
      renameSync(temporary, path);
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }
  syncDirectory(parent);
}

// An interrupted purge leaves only hashes of its original inputs. For moves,
// the source remains available until its verified destination is published.
type Step = {
  file: string;
  before: string | null;
  after: string | null;
  data?: string;
};
export type CleanupFiles = { steps: Step[]; protections: string };
const auditDirs = [...new Set(Object.values(auditFolders))];
const folders = [
  "history",
  "restorations",
  "trash",
  "restoration-trash",
  "audit-trash",
  ...auditDirs,
];

// Reconstruct authorized paths from the original scoped decisions. A journal
// is never an instruction to unlink an arbitrary path, even inside the project.
function paths(project: Project, result: CleanupReport, reportDir?: string) {
  const base = historyRoot(project);
  const active = baselinePaths(project).path;
  const allowed = new Map<string, "remove" | "create" | "report">();
  const copies = new Map<string, string>();
  const add = (file: string, action: "remove" | "create" | "report") => {
    if (
      file.toLowerCase() === active.toLowerCase() ||
      allowed.has(file) ||
      file
        .toLowerCase()
        .split("/")
        .some((part) => part === ".git" || part === ".cleanup")
    )
      conflict("Overlapping or protected cleanup paths.");
    project.path(file);
    allowed.set(file, action);
  };
  for (const [family, live, trash, journal] of [
    [result.baselines, ["history"], "trash", "pruning"],
    [
      result.restorations,
      ["restorations"],
      "restoration-trash",
      "restoration-pruning",
    ],
    [result.audits, auditDirs, "audit-trash", "audit-maintenance"],
  ] as const) {
    for (const { id, location, action, reason } of family.entries) {
      if (action === "keep") continue;
      if (!archiveId.test(id) || reason !== "eligible")
        conflict("Invalid cleanup selection.");
      const target = posix.join(base, trash, id);
      if (action === "trash" && live.some((dir) => dir === location)) {
        const source = posix.join(base, location, id + ".json");
        add(source, "remove");
        add(target + ".json", "create");
        add(target + ".receipt.json", "create");
        copies.set(target + ".json", source);
      } else if (
        action === "purge" &&
        location === trash &&
        result.purgeExpired
      ) {
        add(target + ".json", "remove");
        add(target + ".receipt.json", "remove");
      } else conflict("Unexpected cleanup action.");
    }
    if (family.journal) {
      const id = posix.basename(family.journal, ".json");
      if (
        !archiveId.test(id) ||
        family.journal !== posix.join(base, journal, id + ".json")
      )
        conflict("Invalid cleanup audit path.");
      add(family.journal, "create");
    }
  }
  if (reportDir) {
    const id = result.simulationId;
    if (!id || !archiveId.test(id)) conflict("Invalid cleanup report ID.");
    for (const folder of [id, "latest"])
      for (const name of [".gitignore", "report.json", "report.html"])
        add(
          posix.join(reportDir, folder, name),
          folder === "latest" ? "report" : "create",
        );
  }
  return { allowed, copies };
}

// Freeze everything that can change the protection of a selected item.
// In particular, do not count newly published audit logs on retry.
function protectionDigest(project: Project, steps: Step[]) {
  const active = baselinePaths(project).path;
  const base = historyRoot(project);
  const staged = new Set(steps.map((step) => step.file));
  const inputs = new Set([active, "stele.config.ts", "stele-orm.config.ts"]);
  for (const { file } of steps) {
    if (
      file.endsWith("/latest/report.json") ||
      file.endsWith("/latest/report.html")
    ) {
      const marker = posix.join(posix.dirname(file), ".gitignore");
      if (!staged.has(marker)) inputs.add(marker);
    }
  }
  for (const folder of folders) {
    const dir = posix.join(base, folder);
    for (const id of archiveIds(project, dir, true)) {
      for (const suffix of [".json", ".receipt.json"]) {
        const file = posix.join(dir, id + suffix);
        if (!staged.has(file) && existsSync(project.path(file)))
          inputs.add(file);
      }
    }
  }
  return digest(
    JSON.stringify([
      project.settings.simulation.comparison,
      [...inputs].sort().map((file) => [file, hash(project.read(file))]),
    ]),
  );
}

export function planFiles(
  disk: Project,
  staged: Project,
  result: CleanupReport,
  reportDir?: string,
): CleanupFiles {
  const { copies } = paths(disk, result, reportDir);
  const steps = staged.publication().map(([file, { before, after }]) => ({
    file,
    before: hash(before),
    after: hash(after),
    ...(after !== undefined && !copies.has(file) ? { data: after } : {}),
  }));
  return { steps, protections: protectionDigest(disk, steps) };
}

export function inspectFiles(
  project: Project,
  plan: CleanupFiles,
  result: CleanupReport,
  reportDir?: string,
) {
  const { allowed, copies } = paths(project, result, reportDir);
  const { steps } = plan;
  let first = steps.length;
  let deleting = false;
  for (const [index, step] of steps.entries()) {
    const { file, before, after, data } = step;
    const action = allowed.get(file);
    if (
      !action ||
      (action === "remove") !== (after === null) ||
      (action === "create" && before !== null) ||
      (deleting && after !== null) ||
      before === after ||
      (copies.has(file) ? data !== undefined : hash(data) !== after)
    )
      conflict("Invalid cleanup file plan.");
    allowed.delete(file);
    deleting ||= after === null;
    const current = hash(project.read(file));
    if (current === before) first = Math.min(first, index);
    else if (current !== after || first !== steps.length)
      conflict("A file or receipt differs from the interrupted cleanup.");
  }
  if ([...allowed.values()].some((action) => action !== "report"))
    conflict("Incomplete cleanup file plan.");
  if (
    first < steps.length &&
    plan.protections !== protectionDigest(project, steps)
  )
    conflict("Protected history or configuration changed.");
  return { first, copies };
}

export async function publishFiles(
  project: Project,
  plan: CleanupFiles,
  result: CleanupReport,
  reportDir: string | undefined,
  assertHeld: (() => Promise<void>) | undefined,
  verify: () => void,
) {
  const { first, copies } = inspectFiles(project, plan, result, reportDir);
  const destinations = new Map([...copies].map(([to, from]) => [from, to]));
  const byFile = new Map(plan.steps.map((step) => [step.file, step]));
  let checked = 0;
  let destructive = false;
  for (const step of plan.steps.slice(first)) {
    const source = copies.get(step.file);
    const value = source ? project.read(source) : step.data;
    if (hash(value) !== step.after) conflict("A cleanup source changed.");
    // Recheck long batches and every destructive operation, including
    // during recovery on another server.
    if (
      assertHeld &&
      (!checked || step.before !== null || performance.now() - checked > 1000)
    ) {
      await assertHeld();
      checked = performance.now();
    }
    if (step.before !== null) {
      // Check the journal, protections and destinations after the last
      // network round trip, before dropping a source or a receipt.
      verify();
      if (
        step.after === null &&
        !destructive &&
        protectionDigest(project, plan.steps) !== plan.protections
      )
        conflict("Protected history or configuration changed.");
      if (step.after === null) destructive = true;
      const target = destinations.get(step.file);
      if (target) {
        const receipt = target.slice(0, -5) + ".receipt.json";
        if (
          hash(project.read(target)) !== step.before ||
          hash(project.read(receipt)) !== byFile.get(receipt)?.after
        )
          conflict("The trash copy or receipt changed.");
      } else if (step.after === null && !step.file.endsWith(".receipt.json")) {
        const receipt = step.file.slice(0, -5) + ".receipt.json";
        if (hash(project.read(receipt)) !== byFile.get(receipt)?.before)
          conflict("A purge receipt changed.");
      }
    }
    publishFile(project, step.file, step.before, value ?? null);
  }
}
