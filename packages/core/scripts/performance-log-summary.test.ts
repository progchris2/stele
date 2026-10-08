import { expect, test } from "vitest";
import { BoundedLogSummary } from "./performance-log-summary";

test("parsed Pino summaries expose levels/events, parse failures and bounded unexpected records", () => {
  const logs = new BoundedLogSummary(2, 256);
  logs.write('{"level":30,"msg":"http_'); logs.write('request"}\n');
  logs.write('{"level":50,"msg":"http_error","status":500}\n');
  logs.write('not json\n');
  for (let i = 0; i < 20; i++) logs.write(JSON.stringify({ level: 99, msg: `unknown-${i}` }) + "\n");
  const s = logs.snapshot();
  expect(s.rows).toBe(23); expect(s.parsedRows).toBe(22); expect(s.parseFailures).toBe(1);
  expect(s.levelCounts).toEqual({ "30": 1, "50": 1, unknown: 20 });
  expect(s.eventCounts).toEqual({ http_request: 1, http_error: 1, unknown: 20 });
  expect(s.unexpectedCount).toBe(21); expect(s.unexpectedRecords).toHaveLength(2);
  expect(s.unexpectedRecords[0]).toMatchObject({ event: "http_error", status: 500 });
  expect(s.unexpectedRecords[1]).toMatchObject({ kind: "parse-failure" });
  expect(s.diagnosticRecordsDropped).toBe(20); expect(s.partialCharacters).toBe(0);
});
test("oversized partial log rows stay bounded and record failure before continuing", () => {
  const logs = new BoundedLogSummary(2, 64);
  logs.write("x".repeat(1000));
  expect(logs.snapshot().partialCharacters).toBe(0); expect(logs.snapshot().oversizedPartial).toBe(true);
  logs.write('\n{"level":30,"msg":"server_started"}\n');
  const s = logs.snapshot();
  expect(s.rows).toBe(2); expect(s.parseFailures).toBe(1); expect(s.eventCounts.server_started).toBe(1);
  expect(s.unexpectedRecords[0]).toMatchObject({ reason: "oversized log line" });
});
