import { mkdirSync, writeFileSync } from "node:fs";
import { exercise, fixtures } from "./experiment";
import {
  assess,
  type Engine,
  engines,
  key,
  matrix,
  type RecordRow,
} from "./matrix";

// Set only after reviewing both hosted operating systems on this PR.
const selected: Engine | null = null;
const fixture = fixtures();
const entries = matrix();
const rows: RecordRow[] = [];
let failures = 0;
async function worker() {
  for (;;) {
    const entry = entries.shift();
    if (!entry) return;
    try {
      const row = await exercise(entry, fixture);
      rows.push(row);
      if (row.result !== "pass") console.log(JSON.stringify(row));
    } catch (error) {
      failures++;
      console.error(
        JSON.stringify({
          ...entry,
          error: error instanceof Error ? error.message : "probe failed",
        }),
      );
    }
  }
}

try {
  console.log(
    JSON.stringify({
      os: process.platform,
      versions: fixture.versions,
      selected,
    }),
  );
  await Promise.all(Array.from({ length: 4 }, () => worker()));
  rows.sort((a, b) => key(a).localeCompare(key(b)));
  mkdirSync(".tmp", { recursive: true });
  writeFileSync(".tmp/matrix.json", `${JSON.stringify(rows, null, 2)}\n`);
  for (const engine of engines) {
    for (const runtime of ["bun", "node"]) {
      const group = rows.filter(
        (r) => r.engine === engine && r.runtime === runtime,
      );
      const passed = group.filter((r) => r.result === "pass").length;
      const duration = group.reduce((sum, r) => sum + r.ms, 0);
      const diagnostics: Record<string, number> = {};
      for (const row of group) {
        if (
          ![
            "partial",
            "oversize",
            "loss",
            "deadline",
            "unknown-ca",
            "wrong-name",
          ].includes(row.scenario)
        )
          continue;
        const id = `${row.scenario}/${row.status}`;
        diagnostics[id] = (diagnostics[id] ?? 0) + 1;
      }
      console.log(
        JSON.stringify({
          engine,
          runtime,
          passed,
          measured: group.length,
          durationMs: duration,
          diagnostics,
        }),
      );
    }
  }
  if (failures) throw new Error(`${failures} broken probes`);
  const qualified = assess(rows, selected);
  console.log(
    JSON.stringify({
      qualified,
      mode: selected ? "qualification" : "collection",
    }),
  );
} finally {
  fixture.dispose();
}
