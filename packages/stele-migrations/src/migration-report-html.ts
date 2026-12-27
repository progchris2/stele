import type { ReportData } from "./migration-report";
import type { AuditReport } from "./migration-audit";
import type { CleanupReport } from "./migration-cleanup";
import { identity } from "./migration-baseline";
import type { BaselinePage } from "./migration-baseline-list";
import type { RestorationPage } from "./migration-baseline-restorations";
import { pruningDisplay, type PruningReport } from "./migration-baseline-prune";
import type { RecoveryReport } from "./migration-baseline-restore-trash";
import type { Comparison } from "./migration-compare";
import type { SimulationResult, Status } from "./migration-report-data";

type Cell = string | number | null;
const escape = (text: Cell) =>
  String(text ?? "—")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const ms = (n: number) =>
  n >= 1000 ? (n / 1000).toFixed(2) + " s" : n + " ms";
const badge = (status: Status) =>
  `<span class="badge ${status}">${status}</span>`;

function table(headers: string[], rows: Cell[][]) {
  return `<div class="scroll"><table><thead><tr>${headers.map((h) => "<th scope=col>" + escape(h) + "</th>").join("")}</tr></thead>
  <tbody>${rows.map((row) => "<tr>" + row.map((cell) => "<td>" + escape(cell) + "</td>").join("") + "</tr>").join("")}</tbody></table></div>`;
}

function trashRestoration(result: RecoveryReport) {
  const { summary: s, scope } = result;
  const journals = result.operation === "restore-restorations";
  return `<section class="comparison"><h2>${journals ? "Restore restoration journals" : "Restore baseline trash"} · ${escape(result.status)}</h2>
    ${result.blockedReason ? `<p class="issue">${escape(result.blockedReason)}</p>` : ""}
    <p>Selection · ${escape(result.selection)} · ${escape(scope.engines.join(", "))} · Version · ${escape(scope.version ?? "all")}</p>
    ${journals ? `<p>Restored within (days) · ${escape(result.sinceDays)} · Trashed within (days) · ${escape(result.trashedSinceDays)} · Archive · ${escape(result.archiveId)} · Verify archives · ${result.verify ? "yes" : "no"}</p>` : `<p>Minimum days in trash · ${escape(result.olderThanDays)}</p>`}
    <p>${s.selected} selected · ${s.restored} restored · ${s.bytes} ${journals ? "journal" : "archive"} bytes · ${s.skipped} skipped</p>
    <p>${s.invalid} invalid · ${s.duplicates} duplicates · ${s.conflicts} conflicts</p>
    ${result.journal ? `<p>Journal · ${escape(result.journal)}</p>` : ""}
    ${table(
      [
        "ID",
        "Action",
        "Reason",
        "Integrity",
        "Trashed at",
        "Targets",
        "Bytes",
        ...(journals ? ["Restored at", "Archives"] : []),
      ],
      result.entries.map((e) => [
        e.id,
        e.action,
        e.reason,
        e.integrity,
        e.trashedAt,
        e.targets.join(", ") || null,
        e.bytes,
        ...(journals
          ? [
              e.confirmedAt ?? null,
              e.archives
                ?.map((a) =>
                  [a.id, a.status, a.verification].filter(Boolean).join(" "),
                )
                .join(", ") ?? null,
            ]
          : []),
      ]),
    )}
    </section>`;
}

function pruning(result: PruningReport) {
  const { summary, retention } = result;
  const { title, empty, journals } = pruningDisplay(result);
  const completed = result.status === "completed";
  return `<section class="comparison"><h2>${title} · ${escape(result.status)}</h2>
    ${result.blockedReason ? `<p class="issue">${escape(result.blockedReason)}</p>` : ""}
    <p>${summary.protected} protected · ${empty ? "" : `${summary.trash} ${completed ? "moved to trash" : "to trash"} (${summary.trashBytes} bytes) · `}${summary.purge} ${completed ? "permanently purged" : "to purge permanently"} (${summary.purgeBytes} bytes)</p>
    ${journals || empty ? `<p>Scope · ${escape(result.scope.engines.join(", "))} · Version · ${escape(result.scope.version ?? "all")}</p>` : ""}
    ${
      empty
        ? `<p>Grace period override · ${empty.forced ? "yes" : "no"} · Reason · ${escape(empty.reason)} · Minimum days in trash · ${escape(empty.olderThanDays)}</p>`
        : ""
    }
    <p>Trash retention · ${retention.trashRetentionDays} days</p>
    ${result.journal ? `<p>Journal · ${escape(result.journal)}</p>` : ""}
    ${table(
      ["Engine", "Keep", "Older than (days)"],
      Object.entries(retention.engines).map(([engine, policy]) => [
        engine,
        policy.keep,
        policy.olderThanDays,
      ]),
    )}
    ${table(
      [
        "ID",
        "Location",
        "Action",
        "Reason",
        "Targets",
        "Bytes",
        ...(journals ? ["Confirmed at"] : []),
        ...(empty || journals ? ["Integrity", "Trashed at"] : []),
      ],
      result.entries.map((e) => [
        e.id,
        e.location,
        e.action,
        e.reason,
        e.targets.join(", ") || null,
        e.bytes,
        ...(journals ? [e.confirmedAt ?? null] : []),
        ...(empty || journals
          ? [e.integrity ?? null, e.trashedAt ?? null]
          : []),
      ]),
    )}
    </section>`;
}

function audits(result: AuditReport) {
  const { scope, retention, summary: s } = result;
  return `<section class="comparison"><h2>Migration audits · ${escape(result.operation)} · ${escape(result.status)}</h2>
    ${result.blockedReason ? `<p class="issue">${escape(result.blockedReason)}</p>` : ""}
    <p>Scope · ${escape(scope.engines.join(", "))} · Version · ${escape(scope.version ?? "all")} · Operation · ${escape(result.auditOperation ?? "all")}</p>
    <p>${s.total} records · ${result.entries.length} shown · ${s.bytes} bytes · ${s.invalid} invalid · ${s.protected} protected · ${s.purgeEligible} purge-eligible</p>
    ${result.selection ? `<p>Selection · ${escape(result.selection)} · ${s.selected} selected · ${s.restored} restored</p>` : ""}
    ${result.operation === "prune-audits" || result.operation === "empty-audits-trash" ? `<p>${s.trash} ${result.status === "completed" ? "moved to trash" : "to trash"} (${s.trashBytes} bytes) · ${s.purge} ${result.status === "completed" ? "permanently deleted" : "to purge permanently"} (${s.purgeBytes} bytes)</p>` : ""}
    ${result.sort ? `<p>Order · ${escape(result.sort)} · Offset · ${result.offset} · Limit · ${result.limit}</p>` : ""}
    ${result.sinceDays ? `<p>Confirmed in the last ${result.sinceDays} days</p>` : ""}
    ${result.trashedSinceDays ? `<p>Trashed in the last ${result.trashedSinceDays} days</p>` : ""}
    ${result.operation === "empty-audits-trash" && result.olderThanDays ? `<p>In trash longer than ${result.olderThanDays} days</p>` : ""}
    <p>Trash retention · ${retention.trashRetentionDays} days${result.forced ? " · Grace period overridden · " + escape(result.reason ?? "") : ""}</p>
    ${result.journal ? `<p>Audit record · ${escape(result.journal)}</p>` : ""}
    ${table(
      ["Engine", "Keep", "Older than (days)"],
      Object.entries(retention.engines).map(([engine, policy]) => [
        engine,
        policy.keep,
        policy.olderThanDays,
      ]),
    )}
    ${table(
      [
        "ID",
        "Operation",
        "Confirmed at",
        "Confirmation",
        "Simulation",
        "Forced",
        "Changes",
        "Targets",
        "Integrity",
        "Action",
        "Reason",
        "Trashed at",
        "Expires at",
        "Days left",
        "Bytes",
      ],
      result.entries.map((e) => [
        e.id,
        e.operation,
        e.confirmedAt,
        e.confirmation,
        e.simulationId,
        e.forced === null ? null : e.forced ? "yes" : "no",
        e.changed,
        e.targets.join(", ") || null,
        e.integrity,
        e.action,
        e.reason,
        e.trashedAt,
        e.expiresAt,
        e.remainingDays,
        e.bytes,
      ]),
    )}
    </section>`;
}

function cleanup(result: CleanupReport) {
  const { summary: s, status } = result;
  const completed = status === "completed";
  return `<section class="comparison"><h2>Migration cleanup · ${escape(status)}</h2>
    ${result.blockedReason ? `<p class="issue">${escape(result.blockedReason)}</p>` : ""}
    <p>Trigger · ${escape(result.trigger)} · Permanent deletion · ${result.purgeExpired ? "expired trash only" : "disabled"}</p>
    <p>${s.total} files · ${s.protected} protected · ${s.invalid} invalid</p>
    <p>${s.trash} ${completed ? "moved to trash" : "to trash"} (${s.trashBytes} bytes) · ${s.purge} ${completed ? "permanently deleted" : "to purge permanently"} (${s.purgeBytes} bytes including receipts)</p>
    </section>
    ${pruning(result.baselines)}
    ${pruning(result.restorations)}
    ${audits(result.audits)}`;
}

function restorationHistory(page: RestorationPage) {
  const trash = "trash" in page;
  const s = page.summary;
  return `<section class="comparison"><h2>${trash ? "Restoration trash" : "Restoration history"}</h2>
    <p>${page.total} ${trash ? "journals" : "operations"} · ${page.entries.length} shown · offset ${page.offset}</p>
    <p>${s.restored} restored · ${trash ? page.summary.archiveBytes : s.bytes} archive bytes · ${s.unknownBytes} unknown sizes · ${s.conflicts} conflicts · ${s.duplicates} duplicates · ${s.anomalies} anomalies</p>
    ${
      trash
        ? `<p>${page.summary.protected} protected · ${page.summary.purgeEligible} purge-eligible · ${page.summary.invalid} invalid · ${s.bytes} bytes in trash · ${page.trashRetentionDays} days retention</p>
      ${page.blockedReason ? `<p class="issue">Purge blocked · ${escape(page.blockedReason)}</p>` : ""}
      ${table(
        [
          "Journal",
          "Status",
          "Integrity",
          "Restored at",
          "Trashed at",
          "Expires at",
          "Days left",
          "Purge reason",
          "Bytes",
        ],
        page.entries.map((e) => [
          e.id,
          e.status,
          e.integrity,
          e.confirmedAt,
          e.trashedAt,
          e.expiresAt,
          e.remainingDays,
          e.purgeReason,
          e.bytes,
        ]),
      )}`
        : `<p>${page.summary.invalidJournals} invalid journals</p>`
    }
    ${page.entries
      .map((op) =>
        !("source" in op)
          ? ""
          : `<details><summary>${escape(op.confirmedAt)} · ${escape(op.source)} · ${escape(op.id)} · ${op.summary.restored} restored</summary><div class="body">
      <p>Confirmation · ${escape(op.confirmation)} · Simulation · ${escape(op.simulationId)}</p>
      ${table(
        [
          "Archive",
          "Outcome",
          "Targets",
          "Bytes",
          ...(page.verify ? ["Current status", "Verification"] : []),
        ],
        op.archives.map((a) => [
          a.id,
          a.action === "restore" ? "restored" : a.reason,
          a.targets.join(", ") || null,
          a.bytes,
          ...(page.verify ? [a.status ?? null, a.verification ?? null] : []),
        ]),
      )}
    </div></details>`,
      )
      .join("")}</section>`;
}

function history(page: BaselinePage) {
  const trash = "trash" in page;
  return `<section class="comparison"><h2>${trash ? "Baseline trash" : "Baseline history"}</h2>
    <p>Active baseline · ${escape(page.activeId ?? page.activeStatus)}</p>
    <p>${page.total} ${page.total === 1 ? "reference" : "references"} · ${page.entries.length} shown · offset ${page.offset}</p>
    ${
      trash
        ? `<p>${page.summary.recoverable} recoverable · ${page.summary.purgeEligible} purge-eligible · ${page.summary.invalid} invalid · ${page.summary.bytes} bytes · ${page.trashRetentionDays} days retention</p>
    ${page.blockedReason ? `<p class="issue">Purge blocked · ${escape(page.blockedReason)}</p>` : ""}`
        : ""
    }
    ${
      page.entries.length
        ? trash
          ? table(
              [
                "ID",
                "Status",
                "Integrity",
                "Trashed at",
                "Expires at",
                "Days left",
                "Purge reason",
                "Bytes",
                "Compatibility",
                "Driver / engine / version",
              ],
              page.entries.map((e) => [
                e.id,
                e.status,
                e.integrity,
                e.trashedAt,
                e.expiresAt,
                e.remainingDays,
                e.purgeReason,
                e.bytes,
                e.compatibility,
                e.targets.map(identity).join(", ") || null,
              ]),
            )
          : table(
              [
                "ID",
                "Operation",
                "Status",
                "Compatibility",
                "Driver / engine / version",
              ],
              page.entries.map((e) => [
                e.id,
                e.operation,
                e.status,
                e.compatibility,
                e.targets.map(identity).join(", ") || null,
              ]),
            )
        : "<p>No entries on this page.</p>"
    }
    ${page.entries
      .filter((e) => e.status !== "invalid")
      .map(
        (
          e,
        ) => `<details><summary>${escape(e.id)} · ${escape(e.operation)}</summary><div class="body">
      <p>Updated · ${escape(e.updatedAt)} · Previous · ${escape(e.previousId)} · Restored from · ${escape(e.restoredFromId)}</p>
      <p>Forced · ${e.forced === null ? "—" : e.forced ? "yes" : "no"} · Reason · ${escape(e.reason)}</p>
      ${"restoreCommand" in e && e.restoreCommand ? `<p>Restore · <code>${escape(e.restoreCommand)}</code></p>` : ""}
      ${e.missing.length ? `<p>Missing · ${escape(e.missing.join(", "))}</p>` : ""}
      ${table(
        ["Target", "Change", "Source report"],
        e.targets.map((t) => [
          identity(t),
          t.changed === null ? null : t.changed ? "Changed" : "Retained",
          t.sourceReportId,
        ]),
      )}
    </div></details>`,
      )
      .join("")}</section>`;
}

function simulation(run: SimulationResult, open: boolean) {
  const section = (title: string, content: string) =>
    `<section><h3>${title}</h3>${content}</section>`;
  const timeline = (steps: SimulationResult["steps"]) =>
    steps
      .map(
        (step) => `<li>
    <span>${escape(step.name)}</span><meter min="0" max="${Math.max(1, run.durationMs)}" value="${step.durationMs}"></meter>
    <code>${ms(step.durationMs)}</code>${badge(step.status)}</li>`,
      )
      .join("");
  return `<details class="${run.status}" ${open ? "open" : ""}>
    <summary>${badge(run.status)} <strong>${escape(run.version ?? "Migration history")}</strong> <span>${escape(run.driver)} · ${escape(run.engine)} · ${ms(run.durationMs)}</span></summary>
    <div class="body">
    ${run.failure ? `<p class="issue"><strong>${escape(run.failure.stage)}</strong> · ${escape(run.failure.message)}</p>` : ""}
    ${run.steps.length ? section("Execution", `<ol>${timeline(run.steps)}</ol>`) : ""}
    ${section("Cleanup", run.cleanup.length ? `<ol>${timeline(run.cleanup)}</ol>` : "<p>No cleanup operation recorded.</p>")}
    ${run.masking.values ? section("Masking · " + run.masking.values + " values", table(["Rule", "Values"], Object.entries(run.masking.rules))) : ""}
    ${
      run.changes.length
        ? section(
            run.driver === "mongodb"
              ? "Proposed validator changes"
              : "Proposed schema changes",
            table(
              ["Object", "Kind", "Action", "Before", "After"],
              run.changes.map((c) => [
                c.name,
                c.kind,
                c.action,
                c.before,
                c.after,
              ]),
            ),
          )
        : ""
    }
    ${
      run.tables.length
        ? section(
            "Test data",
            table(
              [
                "Object",
                "Source",
                "Candidates",
                "Sampled",
                "Related",
                "Rows",
                "Inserted",
              ],
              run.tables.map((t) => [
                t.name,
                t.source,
                t.candidates,
                t.sampled,
                t.related,
                t.rows,
                t.inserted,
              ]),
            ),
          )
        : ""
    }
    ${
      run.relationships.length
        ? section(
            "Relationships",
            table(
              [
                "Field",
                "References",
                "Links",
                "Distinct keys",
                "Unresolved keys",
              ],
              run.relationships.map((r) => [
                r.from,
                r.to,
                r.links,
                r.parents,
                r.unresolved,
              ]),
            ),
          )
        : ""
    }
    ${run.tables
      .filter((t) => t.source !== "unused")
      .map((t) =>
        section(
          escape(t.name) +
            " · " +
            (t.source === "sample" ? "Masking" : "Field counts"),
          table(
            [
              "Field",
              "Previous type",
              "Rules applied",
              "Masked",
              "Null",
              "Missing",
              "Duplicates",
            ],
            t.fields.map((f) => [
              f.name,
              f.type,
              Object.entries(f.rules)
                .map(([rule, count]) => rule + " × " + count)
                .join(", ") || null,
              f.masked,
              f.nulls,
              f.missing,
              f.duplicates,
            ]),
          ),
        ),
      )
      .join("")}
    </div></details>`;
}

function comparison(data: Comparison, title = "Comparison", advisory = false) {
  const { baseline, summary, blocked, strict } = data;
  const percent = (n: number | null | undefined) =>
    n == null ? null : n.toFixed(2) + "%";
  const signed = (n: number, unit: string) =>
    (n > 0 ? "+" : "") + n.toFixed(2) + unit;
  const difference = (
    a: number | null | undefined,
    b: number | null | undefined,
  ) => (a == null || b == null ? null : (b > a ? "+" : "") + (b - a));
  const results = data.entries.map(
    ({
      driver,
      engine,
      version,
      previous,
      current,
      durationChangePercent,
      maskingChangePoints,
      timingSkipped,
    }) => {
      const rows: Cell[][] = [
        [
          "Simulation",
          previous?.status ?? null,
          current?.status ?? null,
          previous ? (current ? null : "Missing") : "New",
        ],
        [
          "Duration",
          previous ? ms(previous.durationMs) : null,
          current ? ms(current.durationMs) : null,
          durationChangePercent !== null
            ? signed(durationChangePercent, "%")
            : timingSkipped,
        ],
        [
          "Rows inserted",
          previous?.rows ?? null,
          current?.rows ?? null,
          difference(previous?.rows, current?.rows),
        ],
      ];
      if (
        previous?.sampled ||
        current?.sampled ||
        previous?.related ||
        current?.related
      )
        rows.push(
          [
            "Sampled",
            previous?.sampled ?? null,
            current?.sampled ?? null,
            difference(previous?.sampled, current?.sampled),
          ],
          [
            "Related",
            previous?.related ?? null,
            current?.related ?? null,
            difference(previous?.related, current?.related),
          ],
          [
            "Masking coverage",
            percent(previous?.maskingCoveragePercent),
            percent(current?.maskingCoveragePercent),
            maskingChangePoints === null
              ? null
              : signed(maskingChangePoints, " pp"),
          ],
        );
      if (previous?.unresolved != null || current?.unresolved != null)
        rows.push([
          "Unresolved keys",
          previous?.unresolved ?? null,
          current?.unresolved ?? null,
          difference(previous?.unresolved, current?.unresolved),
        ]);
      rows.push([
        "Cleanup",
        previous?.cleanup ?? null,
        current?.cleanup ?? null,
        null,
      ]);
      return `<section><h3>${escape(driver)} · ${escape(engine)} · ${escape(version)}</h3>${table(["Metric", "Baseline", "Current", "Change"], rows)}</section>`;
    },
  );
  return `<section class="comparison"><div class="head"><h2>${escape(title)}</h2>
    <span class="badge ${advisory ? "info" : blocked ? "failed" : summary.warning ? "warning" : "passed"}">${advisory ? "Informational only" : blocked ? "Blocked" : summary.warning ? "Warning" : "Passed"}</span></div>
    <p>Baseline · ${escape(baseline.id)} · ${baseline.source}${strict ? " · Strict mode" : ""}</p>
    <p>${summary.matched} matched · ${summary.added} added · ${summary.missing} missing</p>
    <div class="levels"><span class="badge failed">${summary.critical} critical</span><span class="badge warning">${summary.warning} warning</span><span class="badge">${summary.info} info</span></div>
    ${data.findings.map((f) => `<p class="finding"><span class="badge ${f.severity === "critical" ? "failed" : f.severity}">${f.severity}</span><strong>${escape(f.driver)} · ${escape(f.engine)} · ${escape(f.version)}</strong> ${escape(f.message)}</p>`).join("")}
    ${results.join("")}
    <p>Masking coverage counts non-null values in sampled and related rows. Changes are in percentage points (pp).</p>
  </section>`;
}

const style = `
*{box-sizing:border-box}
body{margin:0;background:#faf9f5;color:#191b19;font:15px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
main,nav{max-width:1100px;margin:auto;padding:0 clamp(16px,4vw,48px)}
header{background:#181916;color:white}
nav, .head,li{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
nav{height:60px;font-size:17px;font-weight:650}
nav::before{content:"";width:12px;height:20px;transform:skew(-14deg);background:#ff7036}
a{margin-left:auto;color:#ff9a6e;font-size:14px}
main{padding-bottom:72px}
.head{margin-top:42px}
h1,h2,h3,p{margin:0}h1{font-size:clamp(28px,5vw,44px);line-height:1.15;letter-spacing:-.045em}
h2{font-size:22px;letter-spacing:-.03em}h3{font-size:16px;margin-bottom:10px;overflow-wrap:anywhere}
p,summary span:last-child,label{color:#61615b;font-size:14px}
p{margin-top:12px}label{margin-left:auto;cursor:pointer}input{accent-color:#c33f13}
.badge{display:inline-block;padding:3px 9px;border-radius:4px;font-size:11px;font-weight:750;text-transform:uppercase;letter-spacing:.055em}
.badge.passed{background:#dcf4e7;color:#165136}.badge.failed,.issue{background:#ffe5df;color:#92290c}
.badge.warning{background:#ffedc7;color:#794313}.levels,.finding{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:14px 0}
.comparison{overflow-wrap:anywhere}.finding strong{color:#191b19}.levels .badge:last-child,.badge.info{background:#e2ebf5;color:#204260}
.comparison table{table-layout:fixed}.comparison td,.comparison th{white-space:normal}.comparison td:first-child{font-family:inherit}
@media(max-width:620px){.comparison td,.comparison th{font-size:12px;padding:8px 4px}.comparison td:first-child{font-size:12px}}
.issue{padding:14px;border-left:3px solid #c33f13;margin:0}
dl{display:grid;grid-template-columns:repeat(4,1fr);margin:26px 0;gap:1px;background:#dcdad3;border-block:1px solid #dcdad3}
dl div{padding:15px 20px;background:#f5f4ee}dt,th{font-size:12px;color:#61615b;font-weight:600}dd{font-size:26px;letter-spacing:-.035em;font-weight:650;margin:2px 0}
.scroll{overflow:auto}table{width:100%;text-align:left;border-collapse:collapse;font-size:14px}
td,th{padding:9px 12px;border-bottom:1px solid #e6e5df;white-space:nowrap}th{background:#f5f4ee}td:first-child,code{font:13px ui-monospace,monospace}
details{margin-top:12px;border:1px solid #dcdad3;border-radius:8px;background:white}
summary{padding:16px;cursor:pointer;overflow-wrap:anywhere}summary::marker{color:#c33f13}summary strong{margin-inline:8px}
.body{padding:18px;border-top:1px solid #e6e5df}
section+section,.issue+section{margin-top:26px}
ol{list-style:none;padding:0;margin:0}li{padding:6px 0;border-bottom:1px solid #efeee8;font-size:14px}
li span:first-child{flex:1}meter{width:26%;accent-color:#c33f13}code{width:88px;text-align:right}
main:has(input:checked) details.passed{display:none}
@media(max-width:620px){dl{grid-template-columns:1fr 1fr}meter{display:none}summary span:last-child{display:block;margin-top:8px}li{gap:6px}.body{padding:12px}}
@media print{header,label{display:none}body{background:white}tr,li{break-inside:avoid}}
`;

export function renderReport(report: ReportData) {
  const { summary, sampling } = report;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Stele · Migration simulation · ${escape(report.startedAt)}</title><style>${style}</style></head>
<body><header><nav>Stele <a href="report.json" download>Download JSON ↓</a></nav></header>
<main><div class="head"><h1>Migration simulation</h1>${badge(report.status)}</div>
<p>${escape(report.startedAt)} · ${ms(report.durationMs)} · ${sampling ? escape(sampling.source) + " source · up to " + sampling.limit + " rows per object" : "Sampling disabled"}</p>
<dl><div><dt>Passed</dt><dd>${summary.passed} / ${summary.total}</dd></div><div><dt>Failed</dt><dd>${summary.failed}</dd></div><div><dt>Sampled</dt><dd>${summary.sampled}</dd></div><div><dt>Related rows</dt><dd>${summary.related}</dd></div></dl>
${table(
  ["Engine", "Runs", "Passed", "Failed", "Sampled", "Related", "Inserted"],
  report.engines.map((e) => [
    e.engine,
    e.total,
    e.passed,
    e.failed,
    e.sampled,
    e.related,
    e.rows,
  ]),
)}
${report.restore?.missing.map((key) => `<p class="finding">Missing baseline archive entry for ${escape(key)}</p>`).join("") ?? ""}
${report.comparison ? comparison(report.comparison, report.restore ? "Restore candidate" : "Comparison") : ""}
${report.baselineComparison ? comparison(report.baselineComparison, "Active baseline", report.restore?.advisoryPrevious) : ""}
${report.requestedComparison ? comparison(report.requestedComparison, "Explicit comparison") : ""}
${report.overrideRequested ? "<p>Comparison override requested for the baseline only.</p>" : ""}
${report.baselines ? history(report.baselines) : ""}
${report.restorations ? restorationHistory(report.restorations) : ""}
${report.audits ? audits(report.audits) : ""}
${report.cleanup ? cleanup(report.cleanup) : ""}
${report.pruning ? pruning(report.pruning) : ""}
${report.trashRestore ? trashRestoration(report.trashRestore) : ""}
${report.restorationRecovery ? trashRestoration(report.restorationRecovery) : ""}
<div class="head"><h2>Simulations</h2>${summary.failed && summary.passed ? '<label><input type="checkbox"> Show failures only</label>' : ""}</div>
${report.simulations.map((run) => simulation(run, run.status === "failed" || summary.total === 1)).join("")}
<p>Counts are per simulation. Duplicates count repeated non-null values after the first occurrence. Masking applies only to sampled and related rows.</p>
</main></body></html>\n`;
}
