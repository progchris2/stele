import { parseArgs } from "node:util";
import { Project } from "./project";
import type { Operation } from "./migration-history";
import { databaseDialects, migrationTargets } from "./migrations";
import { scheduleCommand } from "./migration-schedule";
import { catalog } from "./migration-catalog";
import { runDatabase } from "./migration-sql";
import { runMongo } from "./migration-mongo";
import { runOrm } from "./migration-orm";
import { generateMigrations } from "./migration-generate";
import { reviewMigrations } from "./migration-review";
import { archiveId } from "./migration-baseline-history";
import { auditFolders, type AuditOperation } from "./migration-audit-record";
import type { MaintenanceOptions } from "./migration-baseline-maintenance";

export const migrationHelp = [
  "stele migration:schedule [--status | --once | --dry-run] [--json]",
  "Set simulation.comparison.cleanupSchedule in stele.config.ts with dailyAtUtc (HH:mm) or everyMinutes. Run in the foreground, inspect --status, preview with --dry-run or process a due run with --once. Purging requires cleanupSchedule.purgeExpired.",
  "For multiple servers set cleanupSchedule.distributedLock with namespace, optional backend (postgres, mysql, mongodb) and scope (shared or per-server). Use STELE_SCHEDULER_URL for a dedicated database and STELE_SCHEDULER_SERVER_ID for per-server histories.",
  "stele migration:cleanup [version] [--persistence <driver> | --all] [--all-dialects] [--dry-run] [--yes] [--json] [--purge-expired] [--simulate --report] [--idempotency-key <key>]",
  "Retry an interrupted cleanup with the same options. Add --idempotency-key <key> to replay a completed cleanup, including automatic cleanup after a simulation report.",
  "stele migration:review [version] --cleanup accepts the same options. Clean baseline history, restoration journals and audit records together using the project's three retention policies.",
  "Preview with --dry-run. Use --yes for unattended cleanup. Only --purge-expired enables permanent deletion of eligible expired trash.",
  "Set simulation.comparison.autoCleanup.afterReport to true for cleanup after a successful migration:review --simulate --report. Use --no-cleanup to skip it once. Automatic purging requires autoCleanup.purgeExpired.",
  "stele migration:review [version] --list-audits [--trash [--sort trashed-at|expires-at] [--trashed-since Nd]] [--since Nd] [--limit N] [--offset N] [--verbose]",
  "stele migration:review [version] --prune-audits [--keep N] [--older-than Nd] [--dry-run] [--yes]",
  "stele migration:review [version] --restore-audits [id | --all-matching] [--since Nd] [--trashed-since Nd] [--dry-run] [--yes]",
  "stele migration:review [version] --empty-audits-trash [--older-than Nd] [--force --reason <text>] [--dry-run] [--yes]",
  "All audit commands accept --persistence <driver> or --all, --all-dialects, --json, --simulate --report and --audit-operation <name> (" +
    Object.keys(auditFolders).join(", ") +
    ").",
  "Audit cleanup keeps the latest 10 records per operation, driver, engine and version and all records up to 90 days old. Confirmed cleanup may permanently delete eligible records after 30 days in audit-trash. Preview with --dry-run.",
  "stele migration:review [version] --empty-restorations-trash [--older-than Nd] [--persistence <driver> | --all] [--all-dialects] [--dry-run] [--yes] [--json] [--force --reason <text>] [--simulate --report]",
  "--empty-restorations-trash permanently deletes eligible restoration journals and their receipts. --older-than filters by time in trash. --force --reason only bypasses the grace period. Preview with --dry-run.",
  "stele migration:review [version] --restore-restorations [journal-id | --all-matching] [--since Nd] [--trashed-since Nd] [--archive-id <id>] [--verify] [--persistence <driver> | --all] [--all-dialects] [--dry-run] [--yes] [--json] [--simulate --report]",
  "--restore-restorations returns whole journals from restoration-trash to restorations without changing baselines or archives. Select journals interactively or supply an ID or --all-matching. --verify checks current archives for information only.",
  "stele migration:review [version] --prune-restorations [--keep N] [--older-than Nd] [--persistence <driver> | --all] [--all-dialects] [--dry-run] [--yes] [--json] [--simulate --report]",
  "--prune-restorations keeps the latest 10 operations per driver/engine/version and all journals up to 90 days old by default. A later confirmed cleanup permanently purges eligible journals after 30 days in restoration-trash.",
  "stele migration:review [version] --list-restorations [--include-baseline-restores] [--verify] [--since Nd] [--archive-id <id>] [--persistence <driver> | --all] [--all-dialects] [--limit N] [--offset N] [--verbose] [--json] [--simulate --report]",
  "--list-restorations reads completed trash restorations offline, newest first. Add --include-baseline-restores for activations from trash or --verify for current archive states.",
  "stele migration:review [version] --list-restorations --trash [--sort trashed-at|expires-at] [--since Nd] [--trashed-since Nd] [--archive-id <id>] [--verify] [--persistence <driver> | --all] [--all-dialects] [--limit N] [--offset N] [--verbose] [--json] [--simulate --report]",
  "Journal trash always checks SHA-256 receipts and eligibility for --prune-restorations. --since filters by restoration date, --trashed-since by removal date. Add --verify for current archive states.",
  "stele migration:review [version] --restore-trash [id | --all-matching] [--older-than Nd] [--persistence <driver> | --all] [--all-dialects] [--dry-run] [--yes] [--json] [--simulate --report]",
  "--restore-trash returns verified archives to history without changing the active baseline. Select interactively, supply one ID or use --all-matching. --older-than filters by time in trash.",
  "stele migration:review [version] --empty-trash [--older-than Nd] [--persistence <driver> | --all] [--all-dialects] [--dry-run] [--yes] [--json] [--force --reason <text>] [--simulate --report]",
  "--empty-trash permanently deletes verified, eligible trash only. --older-than filters by time in trash. --force requires --reason and only skips the grace period.",
  "stele migration:review [version] --prune-baselines [--keep N] [--older-than Nd] [--persistence <driver> | --all] [--all-dialects] [--dry-run] [--yes] [--simulate --report]",
  "--prune-baselines keeps the latest 10 snapshots per driver/engine/version and all snapshots up to 90 days old by default. A later confirmed cleanup permanently purges eligible trash after 30 days.",
  "stele migration:review [version] --list-baselines [--trash [--sort trashed-at|expires-at]] [--persistence <driver> | --all] [--all-dialects] [--limit N] [--offset N] [--verbose] [--json] [--simulate --report]",
  "--list-baselines reads history offline, newest first (default limit 10, offset 0). Add --simulate --report to include the same page in the reports.",
  "--trash inspects receipts, retention and purge eligibility without changing files. Sort by newest removal (trashed-at) or earliest expiration (expires-at). Use --verbose for restore commands.",
  "stele migration:review [version] [--simulate [--sample N [--sample-from-app]] [--report [--report-dir <directory>] [--compare [baseline.json]] [--update-baseline | --restore-baseline [id]] [--yes] [--force] [--reason <text>] [--strict]]] [--interactive | --approve [--item N]] [--persistence <driver> | --all] [--all-dialects] [--dry-run]",
  "Simulation tests up, down and up on a temporary database. Use --approve to record an approval.",
  "--report writes HTML and JSON to .stele/reports/migrations or --report-dir, including failed simulations and dry runs.",
  "--compare uses the supplied JSON, simulation.comparison.baseline, the active baseline or the previous latest/report.json. --strict also blocks warnings.",
  "--update-baseline updates selected runs in simulation.comparison.baseline or .stele/baselines/migrations/current.json. Use --yes for CI. --force requires --reason and cannot override a failed simulation.",
  "--restore-baseline [id] selects an archive from history and restores only the simulated driver, engine and version combinations. Supply an ID with --yes. Use --dry-run to preview.",
  "--sample selects up to N rows per affected table (1–10000) from STELE_SAMPLE_<ENGINE>_URL or simulation.sampling.sources, plus referenced parents. Only --sample-from-app selects the application database.",
  "stele migration:generate [name] [--persistence <driver> | --all] [--all-dialects] [--dry-run]",
  "stele migration:status [--persistence <driver> | --all]",
  "stele migration:up [--steps N] [--persistence <driver> | --all] [--dry-run]",
  "stele migration:down --yes [--steps N] [--persistence <driver>] [--allow-data-loss] [--dry-run]",
  "Rollback defaults to one migration. --allow-data-loss permits dropping nonempty objects.",
];

export async function migrationCommand(args: string[]) {
  if (
    args[0] === "migration:schedule" &&
    !args.includes("--help") &&
    !args.includes("-h")
  )
    return scheduleCommand(args.slice(1));
  if (args[0] === "migration:cleanup")
    args = ["migration:review", "--cleanup", ...args.slice(1)];
  const { values, positionals, tokens } = parseArgs({
    // parseArgs has no optional string values. Keep a following version positional.
    args: args.map((arg, i) => {
      const next = args[i + 1];
      if (!next || next.startsWith("-") || /^\d{6}_[\w-]+$/.test(next)) {
        if (arg === "--compare") return "--compare=auto";
        if (arg === "--restore-baseline")
          return "--restore-baseline=interactive";
        if (arg === "--restore-trash") return "--restore-trash=interactive";
        if (arg === "--restore-audits") return "--restore-audits=interactive";
        if (arg === "--restore-restorations")
          return "--restore-restorations=interactive";
      }
      return arg;
    }),
    allowPositionals: true,
    tokens: true,
    options: {
      persistence: { type: "string" },
      steps: { type: "string" },
      approve: { type: "boolean" },
      simulate: { type: "boolean" },
      report: { type: "boolean" },
      compare: { type: "string" },
      cleanup: { type: "boolean" },
      "idempotency-key": { type: "string" },
      "no-cleanup": { type: "boolean" },
      "purge-expired": { type: "boolean" },
      "update-baseline": { type: "boolean" },
      "restore-baseline": { type: "string" },
      "restore-trash": { type: "string" },
      "restore-restorations": { type: "string" },
      "all-matching": { type: "boolean" },
      "list-baselines": { type: "boolean" },
      "list-audits": { type: "boolean" },
      "audit-operation": { type: "string" },
      "prune-audits": { type: "boolean" },
      "restore-audits": { type: "string" },
      "empty-audits-trash": { type: "boolean" },
      "list-restorations": { type: "boolean" },
      "include-baseline-restores": { type: "boolean" },
      verify: { type: "boolean" },
      since: { type: "string" },
      "trashed-since": { type: "string" },
      "archive-id": { type: "string" },
      trash: { type: "boolean" },
      sort: { type: "string" },
      "prune-baselines": { type: "boolean" },
      "prune-restorations": { type: "boolean" },
      "empty-trash": { type: "boolean" },
      "empty-restorations-trash": { type: "boolean" },
      keep: { type: "string" },
      "older-than": { type: "string" },
      json: { type: "boolean" },
      verbose: { type: "boolean" },
      limit: { type: "string" },
      offset: { type: "string" },
      force: { type: "boolean" },
      reason: { type: "string" },
      strict: { type: "boolean" },
      "report-dir": { type: "string" },
      sample: { type: "string" },
      "sample-from-app": { type: "boolean" },
      item: { type: "string" },
      interactive: { type: "boolean" },
      all: { type: "boolean" },
      "all-dialects": { type: "boolean" },
      yes: { type: "boolean" },
      "dry-run": { type: "boolean" },
      "allow-data-loss": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const action = positionals[0]?.slice("migration:".length);
  if (values.help) return migrationHelp.join("\n");
  if (
    positionals.length >
      (action === "generate" || action === "review" ? 2 : 1) ||
    !(
      action === "up" ||
      action === "down" ||
      action === "status" ||
      action === "generate" ||
      action === "review"
    )
  )
    throw new Error(migrationHelp.join("\n"));
  const seen = new Set<string>();
  for (const token of tokens)
    if (token.kind === "option") {
      if (seen.has(token.name))
        throw new Error("Repeated option --" + token.name);
      seen.add(token.name);
    }
  if (values.all && (action === "down" || values.persistence !== undefined))
    throw new Error(
      "--all requires generate, review, status or up without --persistence",
    );
  if (
    positionals[1] !== undefined &&
    !(
      action === "review"
        ? /^\d{6}_[A-Za-z0-9][A-Za-z0-9_-]*$/
        : /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
    ).test(positionals[1])
  )
    throw new Error("Invalid migration name");
  if (
    action !== "review" &&
    (values.approve ||
      values.simulate ||
      values.interactive ||
      values.item !== undefined)
  )
    throw new Error(
      "--simulate, --approve, --interactive and --item require migration:review",
    );
  if (values.report && (action !== "review" || !values.simulate))
    throw new Error("--report requires migration:review --simulate");
  if (
    values.compare !== undefined &&
    (!values.report ||
      (values.compare !== "auto" && !values.compare.endsWith(".json")))
  )
    throw new Error(
      "--compare requires migration:review --simulate --report and an optional baseline JSON file",
    );
  const restore = values["restore-baseline"];
  if (restore !== undefined && values["update-baseline"])
    throw new Error(
      "--restore-baseline and --update-baseline are mutually exclusive",
    );
  if (restore === "" || (restore === "interactive" && values.yes))
    throw new Error(
      "Provide an archive ID with --restore-baseline when using --yes.",
    );
  const update = !!values["update-baseline"] || restore !== undefined;
  const restorations = !!values["list-restorations"];
  const recoverJournals = values["restore-restorations"] !== undefined;
  const listAudits = !!values["list-audits"];
  const pruneAudits = !!values["prune-audits"];
  const restoreAudits = values["restore-audits"] !== undefined;
  const emptyAudits = !!values["empty-audits-trash"];
  const auditMaintenance = pruneAudits || restoreAudits || emptyAudits;
  const auditOperation = values["audit-operation"];
  if (
    auditOperation !== undefined &&
    (!(listAudits || auditMaintenance) ||
      !Object.hasOwn(auditFolders, auditOperation))
  )
    throw new Error(
      "--audit-operation requires an audit command and a supported operation name",
    );
  const listingFlags = [
    restorations && "--list-restorations",
    values["list-baselines"] && "--list-baselines",
    listAudits && "--list-audits",
  ].filter(Boolean);
  if (listingFlags.length > 1)
    throw new Error(listingFlags.join(", ") + " are mutually exclusive");
  const listFlag = listingFlags[0];
  const list = !!listFlag;
  const archive = values["archive-id"];
  const since = values.since;
  if (!restorations && values["include-baseline-restores"])
    throw new Error("--include-baseline-restores requires --list-restorations");
  if (
    !restorations &&
    !recoverJournals &&
    (values.verify || archive !== undefined)
  )
    throw new Error(
      "--verify and --archive-id require --list-restorations or --restore-restorations",
    );
  if (
    since !== undefined &&
    !restorations &&
    !recoverJournals &&
    !listAudits &&
    !restoreAudits
  )
    throw new Error(
      "--since requires a listing or recovery of restoration journals or audits",
    );
  if (archive !== undefined && !archiveId.test(archive))
    throw new Error(
      "--archive-id requires an archive ID without a path or extension",
    );
  if (values.trash && !list)
    throw new Error(
      "--trash requires --list-baselines, --list-restorations or --list-audits",
    );
  if (values.trash && values["include-baseline-restores"])
    throw new Error("--include-baseline-restores cannot be used with --trash");
  const trashedSince = values["trashed-since"];
  if (
    trashedSince !== undefined &&
    !recoverJournals &&
    !restoreAudits &&
    !((restorations || listAudits) && values.trash)
  )
    throw new Error(
      "--trashed-since requires listing trash or recovering restoration journals or audits",
    );
  for (const [flag, value] of [
    ["--since", since],
    ["--trashed-since", trashedSince],
  ] as const) {
    if (
      value !== undefined &&
      (!/^[1-9]\d*d$/.test(value) ||
        !Number.isSafeInteger(Number(value.slice(0, -1))))
    )
      throw new Error(flag + " requires a positive number of days such as 30d");
  }
  const sort = values.sort ?? "trashed-at";
  if (
    (values.sort !== undefined && !values.trash) ||
    (sort !== "trashed-at" && sort !== "expires-at")
  )
    throw new Error(
      "--sort requires --trash and either trashed-at or expires-at",
    );
  const prune = !!values["prune-baselines"];
  const pruneRestorations = !!values["prune-restorations"];
  const emptyRestorations = !!values["empty-restorations-trash"];
  const empty = !!values["empty-trash"] || emptyRestorations || emptyAudits;
  const recovery =
    values["restore-audits"] ??
    values["restore-restorations"] ??
    values["restore-trash"];
  const recover = recovery !== undefined;
  const recoveryFlag = restoreAudits
    ? "--restore-audits"
    : recoverJournals
      ? "--restore-restorations"
      : "--restore-trash";
  const allMatching = !!values["all-matching"];
  if (allMatching && recovery !== "interactive")
    throw new Error(
      "--all-matching requires --restore-trash, --restore-restorations or --restore-audits without an ID",
    );
  if (recover && recovery !== "interactive" && !archiveId.test(recovery))
    throw new Error(
      "Invalid " +
        recoveryFlag +
        " ID. Use the ID without a path or extension.",
    );
  if (recovery === "interactive" && values.yes && !allMatching)
    throw new Error(
      "Supply an ID or --all-matching with " + recoveryFlag + " --yes.",
    );
  const cleanup = !!values.cleanup;
  if (values["purge-expired"] && !cleanup)
    throw new Error("--purge-expired requires migration:cleanup or --cleanup");
  const maintenanceFlags = [
    cleanup && "--cleanup",
    pruneAudits && "--prune-audits",
    restoreAudits && "--restore-audits",
    emptyAudits && "--empty-audits-trash",
    prune && "--prune-baselines",
    pruneRestorations && "--prune-restorations",
    values["empty-trash"] && "--empty-trash",
    emptyRestorations && "--empty-restorations-trash",
    values["restore-trash"] !== undefined && "--restore-trash",
    recoverJournals && "--restore-restorations",
  ].filter(Boolean);
  const maintenanceFlag = maintenanceFlags[0];
  const maintenance = !!maintenanceFlag;
  if (maintenanceFlags.length > 1)
    throw new Error(maintenanceFlags.join(", ") + " are mutually exclusive");
  const plainReport =
    !!values.report &&
    !maintenance &&
    !list &&
    !update &&
    !values.approve &&
    !values.interactive &&
    values.item === undefined;
  if (values["no-cleanup"] && !plainReport)
    throw new Error(
      "--no-cleanup requires a simulation report without another operation",
    );
  const keep = values.keep;
  const older = values["older-than"];
  if (
    maintenance &&
    (action !== "review" ||
      list ||
      update ||
      values.approve ||
      values.interactive ||
      values.item !== undefined)
  )
    throw new Error(
      maintenanceFlag +
        " requires migration:review without listing, approvals or active baseline changes",
    );
  if (maintenance && values.simulate && !values.report)
    throw new Error(
      "Use " + maintenanceFlag + " alone or with --simulate --report",
    );
  if (!prune && !pruneRestorations && !pruneAudits && keep !== undefined)
    throw new Error(
      "--keep requires --prune-baselines, --prune-restorations or --prune-audits",
    );
  if (
    (!maintenance || cleanup || recoverJournals || restoreAudits) &&
    older !== undefined
  )
    throw new Error(
      "--older-than requires pruning, emptying trash or --restore-trash",
    );
  if (
    keep !== undefined &&
    (!/^[1-9]\d*$/.test(keep) || !Number.isSafeInteger(Number(keep)))
  )
    throw new Error("--keep requires a positive integer");
  if (
    older !== undefined &&
    (!/^[1-9]\d*d$/.test(older) ||
      !Number.isSafeInteger(Number(older.slice(0, -1))))
  )
    throw new Error(
      "--older-than requires a positive number of days such as 90d",
    );
  if (
    list &&
    (action !== "review" ||
      update ||
      values.approve ||
      values.interactive ||
      values.item !== undefined)
  )
    throw new Error(
      listFlag +
        " requires migration:review without approvals or baseline changes",
    );
  if (list && values.simulate && !values.report)
    throw new Error("Use " + listFlag + " alone or with --simulate --report");
  if (
    !list &&
    !empty &&
    !recover &&
    !pruneRestorations &&
    !pruneAudits &&
    !cleanup &&
    values.json
  )
    throw new Error(
      "--json requires listing, recovery, emptying trash, --cleanup, --prune-restorations or --prune-audits",
    );
  if (
    !list &&
    (values.verbose ||
      values.limit !== undefined ||
      values.offset !== undefined)
  )
    throw new Error(
      "--verbose, --limit and --offset require --list-baselines, --list-restorations or --list-audits",
    );
  const limit = values.limit ?? "10";
  const offset = values.offset ?? "0";
  if (
    !/^[1-9]\d*$/.test(limit) ||
    !Number.isSafeInteger(Number(limit)) ||
    !/^(0|[1-9]\d*)$/.test(offset) ||
    !Number.isSafeInteger(Number(offset))
  )
    throw new Error(
      "Use a positive integer for --limit and a nonnegative integer for --offset",
    );
  if (update && (action !== "review" || !values.simulate || !values.report))
    throw new Error(
      (restore ? "--restore-baseline" : "--update-baseline") +
        " requires migration:review --simulate --report",
    );
  if ((values.force || values.reason !== undefined) && !update && !empty)
    throw new Error(
      "--force and --reason require --update-baseline, --restore-baseline or emptying trash",
    );
  const reason = values.reason?.trim();
  if (values.force && !reason) throw new Error("--force requires --reason");
  if (
    reason !== undefined &&
    (!reason ||
      reason.length > 500 ||
      /[\p{Cc}\p{Zl}\p{Zp}]|:\/\//u.test(reason))
  )
    throw new Error(
      "Provide a non-sensitive --reason of 1–500 characters without URLs or control characters.",
    );
  if (values.strict && !values.compare && !update)
    throw new Error(
      "--strict requires --compare, --update-baseline or --restore-baseline",
    );
  if (
    values["report-dir"] !== undefined &&
    (!values.report || !values["report-dir"].trim())
  )
    throw new Error("--report-dir requires --report and a project directory");
  if (values["sample-from-app"] && values.sample === undefined)
    throw new Error("--sample-from-app requires --sample N");
  if (values["sample-from-app"] && values["all-dialects"])
    throw new Error(
      "--sample-from-app requires a single SQL dialect. Use dedicated sources with --all-dialects.",
    );
  if (
    values.sample !== undefined &&
    (action !== "review" ||
      !values.simulate ||
      !/^[1-9]\d*$/.test(values.sample) ||
      Number(values.sample) > 10000)
  )
    throw new Error(
      "--sample requires migration:review --simulate and an integer from 1 to 10000",
    );
  if (values.approve && (!positionals[1] || values.interactive))
    throw new Error(
      "--approve requires one version and cannot be combined with --interactive",
    );
  if (
    values.item !== undefined &&
    (!values.approve ||
      !/^[1-9]\d*$/.test(values.item) ||
      !Number.isSafeInteger(Number(values.item)))
  )
    throw new Error("--item requires --approve and a positive item number");
  const dryRun = !!values["dry-run"];
  if (
    action !== "down" &&
    ((values.yes && !update && !maintenance) || values["allow-data-loss"])
  )
    throw new Error(
      "--yes requires migration:down, --update-baseline, --restore-baseline or maintenance. --allow-data-loss requires migration:down",
    );
  if (action === "down" && !dryRun && !values.yes)
    throw new Error(
      "Reverting can delete data. Pass --yes to confirm migration:down.",
    );
  const steps = values.steps === undefined ? undefined : Number(values.steps);
  if (
    values.steps !== undefined &&
    (action === "status" ||
      action === "review" ||
      action === "generate" ||
      !/^[1-9]\d*$/.test(values.steps) ||
      !Number.isSafeInteger(steps))
  )
    throw new Error("--steps requires a positive integer for up or down");
  const project = await Project.open(process.cwd());
  const idempotencyKey = values["idempotency-key"];
  if (
    idempotencyKey !== undefined &&
    (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(idempotencyKey) ||
      action !== "review" ||
      (!cleanup &&
        !(
          plainReport &&
          !values["no-cleanup"] &&
          project.settings.simulation.comparison?.autoCleanup?.afterReport
        )))
  )
    throw new Error(
      "--idempotency-key requires cleanup and a 1–128 character identifier (letters, digits, dot, underscore or hyphen, starting with a letter or digit).",
    );
  const { drivers } = project.settings;
  const { target, targets } = migrationTargets(
    project,
    values.persistence,
    !!values.all,
  );
  if (
    values["all-dialects"] &&
    ((action !== "generate" && action !== "review") ||
      !targets.some((d) => d === "database" || d === "orm"))
  )
    throw new Error(
      "--all-dialects requires migration:generate or migration:review with SQL persistence",
    );
  if (!targets.length && update)
    throw new Error("No migration simulations to use as a baseline.");
  if (!targets.length && maintenance)
    throw new Error(
      "Select a configured persistence driver for " + maintenanceFlag + ".",
    );
  if (!targets.length && !values.compare && !list)
    return "memory - No migrations.";
  const olderThanDays =
    older === undefined ? undefined : Number(older.slice(0, -1));
  const journalFilters = {
    verify: !!values.verify,
    sinceDays: since === undefined ? null : Number(since.slice(0, -1)),
    archiveId: archive ?? null,
  };
  const trashedSinceDays =
    trashedSince === undefined ? null : Number(trashedSince.slice(0, -1));
  let operation: MaintenanceOptions | undefined;
  const auditFilters = {
    auditOperation: (auditOperation ?? null) as AuditOperation | null,
    sinceDays: journalFilters.sinceDays,
    trashedSinceDays,
  };
  const autoCleanup = project.settings.simulation.comparison?.autoCleanup;
  if (cleanup) {
    operation = {
      cleanup: { trigger: "command", purgeExpired: !!values["purge-expired"] },
      dryRun,
      yes: !!values.yes,
      json: !!values.json,
    };
  } else if (
    plainReport &&
    targets.length &&
    !values["no-cleanup"] &&
    autoCleanup?.afterReport === true
  ) {
    operation = {
      cleanup: {
        trigger: "report",
        purgeExpired: autoCleanup.purgeExpired === true,
      },
      dryRun,
      yes: true,
      json: false,
    };
  } else if (maintenance) {
    const common = { yes: !!values.yes, dryRun, json: !!values.json };
    if (auditMaintenance)
      operation = {
        ...common,
        audit: {
          ...auditFilters,
          operation: restoreAudits
            ? "restore-audits"
            : emptyAudits
              ? "empty-audits-trash"
              : "prune-audits",
          id:
            restoreAudits && recovery !== "interactive"
              ? (recovery ?? null)
              : null,
          allMatching,
          keep: keep === undefined ? undefined : Number(keep),
          olderThanDays: olderThanDays ?? null,
          forced: !!values.force,
          reason: reason ?? null,
        },
      };
    else if (recover)
      operation = {
        ...common,
        restoreTrash: {
          id: recovery === "interactive" ? null : recovery,
          allMatching,
          ...(recoverJournals
            ? {
                operation: "restore-restorations" as const,
                ...journalFilters,
                trashedSinceDays,
              }
            : {
                operation: "restore-trash" as const,
                olderThanDays: olderThanDays ?? null,
              }),
        },
      };
    else if (empty)
      operation = {
        ...common,
        journals: emptyRestorations,
        emptyTrash: {
          forced: !!values.force,
          reason: reason ?? null,
          olderThanDays: olderThanDays ?? null,
        },
      };
    else
      operation = {
        ...common,
        journals: pruneRestorations,
        keep: keep === undefined ? undefined : Number(keep),
        olderThanDays,
      };
  }
  if (action === "review")
    return reviewMigrations(project, targets, {
      idempotencyKey,
      version: positionals[1],
      all: !!values.all,
      dryRun,
      allDialects: !!values["all-dialects"],
      approve: !!values.approve,
      simulate: !!values.simulate,
      maintenance: operation,
      list: list
        ? {
            audits: listAudits ? auditFilters : undefined,
            restorations: restorations
              ? {
                  includeBaselineRestores:
                    !!values["include-baseline-restores"],
                  ...journalFilters,
                }
              : undefined,
            trash: values.trash
              ? {
                  sort,
                  trashedSinceDays,
                  selectors: [
                    ...(values.all ? ["--all"] : ["--persistence", target]),
                    ...(values["all-dialects"] ? ["--all-dialects"] : []),
                  ],
                }
              : undefined,
            limit: Number(limit),
            offset: Number(offset),
            json: !!values.json,
            verbose: !!values.verbose,
          }
        : undefined,
      update: update
        ? {
            restore,
            yes: !!values.yes,
            force: !!values.force,
            reason,
            strict: !!values.strict,
          }
        : undefined,
      reportDir: values.report
        ? (values["report-dir"] ?? ".stele/reports/migrations")
        : undefined,
      compare:
        values.compare === undefined
          ? undefined
          : {
              path: values.compare === "auto" ? undefined : values.compare,
              strict: !!values.strict,
            },
      sample:
        values.sample === undefined
          ? undefined
          : {
              limit: Number(values.sample),
              application: !!values["sample-from-app"],
            },
      interactive: !!values.interactive,
      item: values.item === undefined ? undefined : Number(values.item),
    });
  if (action === "generate")
    return generateMigrations(project, targets, {
      name: positionals[1],
      dryRun,
      all: !!values["all-dialects"],
    });
  const op: Operation = {
    action,
    dryRun,
    steps,
    allowDataLoss: !!values["allow-data-loss"],
  };
  const plans = new Map<string, (op: Operation) => Promise<string[]>>();
  for (const driver of targets) {
    if (driver === "mongodb") {
      const items = catalog(project, "mongodb");
      plans.set("mongodb", (options) => runMongo(project, items, options));
      continue;
    }
    const url = process.env.DATABASE_URL ?? "sqlite://./app.sqlite";
    const dialect = databaseDialects(false)[0]!;
    if (driver === "database") {
      const items = catalog(project, dialect);
      // A project selecting both adapters shares its ORM schema unless
      // resources explicitly pinned to Database have their own SQL scripts.
      if (items.length || !drivers.includes("orm")) {
        plans.set("database · " + dialect, (options) =>
          runDatabase(url, dialect, items, options),
        );
        continue;
      }
    }
    plans.set("orm · " + dialect, (options) => runOrm(project, url, options));
  }
  const lines: string[] = dryRun ? ["Dry run"] : [];
  let current = "";
  try {
    if (plans.size > 1 && action === "up" && !dryRun)
      for (const [name, run] of plans) {
        current = name;
        await run({ ...op, dryRun: true });
      }
    for (const [name, run] of plans) {
      current = name;
      const result = await run(op);
      lines.push(name, ...result.map((line) => "  " + line));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Migration failed";
    throw new Error([...lines, current + " - " + message].join("\n"), {
      cause: error,
    });
  }
  return lines.join("\n");
}
