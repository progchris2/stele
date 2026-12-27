import { expect, it } from "vitest";
import { auditFolders, decodeAudit } from "../src/migration-audit-record";

const id = "2026-09-11T00-00-00.000Z-abcd1234";
const first = "2026-07-07T10-30-10.123Z-11111111";
const second = "2026-07-07T10-30-10.123Z-22222222";
const version = "000001_users";
const pg = "orm/postgres/" + version;
const mongo = "mongodb/mongodb/" + version;
const confirmedAt = "2026-08-03T00:00:00.000Z";
const trashedAt = "2026-07-23T12:00:00.000Z";
const base = {
  schemaVersion: 1,
  id,
  confirmedAt,
  confirmation: "interactive",
  status: "completed",
  scope: { engines: ["orm/postgres"], version },
  simulationId: null,
};
const file = { id: first, targets: [pg], bytes: 100, sha256: "a".repeat(64) };
const moved = {
  id: first,
  targets: [pg],
  location: "history",
  action: "trash",
  bytes: 123,
  reason: "eligible",
};
const summary = {
  total: 1,
  trash: 1,
  purge: 0,
  protected: 0,
  protectedBy: {},
  trashBytes: 123,
  purgeBytes: 0,
};
const pruning = { ...base, entries: [moved], summary };
const compact = {
  ...base,
  operation: "prune-audits",
  forced: false,
  reason: null,
  entries: [{ ...file, action: "trash" }],
};
const decode = (log: unknown) => decodeAudit(JSON.stringify(log), id);

it("recognizes legacy baseline pruning and protects all targets including skipped ones", () => {
  const kept = {
    ...moved,
    id: second,
    action: "keep",
    targets: [pg, mongo],
    reason: "outOfScope",
  };
  const record = decode({
    ...pruning,
    entries: [moved, kept],
    summary: {
      ...summary,
      total: 2,
      protected: 1,
      protectedBy: { outOfScope: 1 },
    },
    journal: "private/path",
  });
  expect(record).toEqual({
    id,
    confirmedAt,
    confirmation: "interactive",
    simulationId: null,
    operation: "prune-baselines",
    forced: false,
    changed: 1,
    changedTargets: [pg],
    complete: true,
    targets: [
      { driver: "orm", engine: "postgres", version },
      { driver: "mongodb", engine: "mongodb", version },
    ],
  });
  expect(auditFolders[record.operation]).toBe("pruning");
});

it("checks mixed journal pruning totals and keeps unknown targets protected", () => {
  const journal = {
    ...moved,
    location: "restorations",
    integrity: "verified",
    confirmedAt,
  };
  const purged = {
    ...journal,
    id: second,
    location: "restoration-trash",
    action: "purge",
    trashedAt,
  };
  const invalid = {
    ...journal,
    id,
    action: "keep",
    reason: "invalid",
    targets: [],
    bytes: 0,
    integrity: "invalid-journal",
  };
  const log = {
    ...base,
    operation: "prune-restorations",
    entries: [journal, purged, invalid],
    summary: {
      ...summary,
      total: 3,
      purge: 1,
      purgeBytes: 123,
      protected: 1,
      protectedBy: { invalid: 1 },
    },
  };
  expect(decode(log)).toMatchObject({
    changed: 2,
    complete: false,
    targets: [{ driver: "orm", engine: "postgres", version }],
  });
  for (const bad of [
    { purgeBytes: 124 },
    { trash: 0 },
    { protectedBy: { invalid: 0 } },
    { protected: 0 },
  ])
    expect(() =>
      decode({ ...log, summary: { ...log.summary, ...bad } }),
    ).toThrow();
});

it.each(["empty-trash", "empty-restorations-trash"])(
  "validates %s receipts and allows only actual purges",
  (operation) => {
    const entry = {
      ...moved,
      action: "purge",
      integrity: "verified",
      trashedAt,
      ...(operation === "empty-trash"
        ? { location: "trash" }
        : { location: "restoration-trash", confirmedAt }),
    };
    const log = {
      ...base,
      operation,
      forced: true,
      reason: "private reason",
      olderThanDays: 7,
      entries: [entry],
      summary: {
        ...summary,
        trash: 0,
        trashBytes: 0,
        purge: 1,
        purgeBytes: 123,
      },
    };
    const result = decode(log);
    expect(result).toMatchObject({
      changed: 1,
      complete: true,
      forced: true,
      operation,
    });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(() => decode({ ...log, reason: null })).toThrow();
    for (const bad of [
      { action: "trash" },
      { location: "history" },
      { integrity: "modified" },
      { trashedAt: "invalid" },
    ])
      expect(() =>
        decode({ ...log, entries: [{ ...entry, ...bad }] }),
      ).toThrow();
  },
);

it("counts only returned journals in a recovery batch and verifies its recorded scope", () => {
  const restored = {
    ...file,
    action: "restore",
    integrity: "verified",
    reason: "eligible",
    confirmedAt,
    trashedAt,
  };
  const skipped = {
    ...restored,
    id: second,
    action: "skip",
    reason: "outOfScope",
    targets: [mongo],
  };
  const log = {
    ...base,
    operation: "restore-restorations",
    selection: "all-matching",
    simulationId: first,
    verify: false,
    sinceDays: null,
    trashedSinceDays: null,
    archiveId: null,
    entries: [restored, skipped],
    summary: {
      total: 2,
      restored: 1,
      selected: 1,
      skipped: 1,
      invalid: 0,
      duplicates: 0,
      conflicts: 0,
      bytes: 100,
    },
  };
  expect(decode(log)).toMatchObject({
    simulationId: first,
    changed: 1,
    changedTargets: [pg],
    complete: true,
    targets: [{ engine: "postgres" }, { engine: "mongodb" }],
  });
  expect(() => decode({ ...log, selection: "id" })).toThrow();
  expect(() =>
    decode({ ...log, summary: { ...log.summary, selected: 2 } }),
  ).toThrow();
  expect(() =>
    decode({
      ...log,
      entries: [{ ...restored, targets: [pg, mongo] }, skipped],
    }),
  ).toThrow();
});

it.each([
  ["prune-audits", "trash"],
  ["prune-audits", "purge"],
  ["empty-audits-trash", "purge"],
  ["restore-audits", "restore"],
])("validates compact %s entries using the %s action", (operation, action) => {
  const result = decode({
    ...compact,
    operation,
    entries: [{ ...file, action }],
  });
  expect(result).toMatchObject({
    operation,
    changed: 1,
    complete: true,
    forced: false,
  });
  expect(auditFolders[result.operation]).toBe("audit-maintenance");
});

it("rejects malformed or contradictory records without returning raw data in errors", () => {
  const entry = compact.entries[0]!;
  for (const changes of [
    { operation: "restore-trash" },
    { operation: "__proto__" },
    { operation: null },
    { id: first },
    { schemaVersion: 2 },
    { status: "dry-run" },
    { confirmedAt: "yesterday" },
    { confirmation: "cancelled" },
    { simulationId: "private" },
    { forced: "yes" },
    { scope: { engines: ["mongodb/sqlite"], version } },
    { scope: { engines: ["orm/postgres"], version: "000002_index" } },
    { operation: "empty-audits-trash" },
    { operation: "restore-audits" },
    { entries: [] },
    { entries: [entry, entry] },
    ...[
      { id: "../private" },
      { sha256: "private" },
      { action: "keep" },
      { targets: [] },
      { targets: [mongo] },
      { targets: ["orm/postgres/../private"] },
      { bytes: 0 },
      { bytes: -1 },
    ].map((bad) => ({ entries: [{ ...entry, ...bad }] })),
  ])
    expect(() => decode({ ...compact, ...changes })).toThrow(
      "Invalid maintenance audit record.",
    );
  expect(() => decodeAudit("{private", id)).toThrow(
    "Invalid maintenance audit record.",
  );
  expect(() => decodeAudit(JSON.stringify(base), first)).toThrow(
    "Invalid maintenance audit record.",
  );
});
