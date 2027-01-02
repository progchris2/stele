import { mkdirSync, writeFileSync } from "node:fs";
import { exercise, fixtures } from "./experiment";
import {
  assess,
  engines,
  key,
  matrix,
  type RecordRow,
  selectedEngine,
  steleMatrix,
  validate,
} from "./matrix";

const args = process.argv.slice(2);
const stele =
  args.length === 2 && args[0] === "--target" && args[1] === "stele";
if (args.length && !stele) throw new Error("Usage: interop [--target stele]");
const fixture = fixtures(stele ? "stele" : "lab");
const entries = stele ? steleMatrix() : matrix();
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
      selected: stele ? "stele" : selectedEngine,
    }),
  );
  await Promise.all(Array.from({ length: 4 }, () => worker()));
  rows.sort((a, b) => key(a).localeCompare(key(b)));
  mkdirSync(".tmp", { recursive: true });
  writeFileSync(
    stele ? ".tmp/stele.json" : ".tmp/matrix.json",
    `${JSON.stringify(rows, null, 2)}\n`,
  );
  if (stele) {
    validate(rows, "stele");
    if (failures || rows.some((row) => row.result !== "pass"))
      throw new Error("Stele interoperability failed");
    console.log(
      JSON.stringify({
        qualified: ["stele"],
        source: "installed archives",
        measured: rows.length,
        modes: [...new Set(rows.map((row) => row.mode))],
      }),
    );
  } else {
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
    const qualified = assess(rows);
    console.log(JSON.stringify({ qualified, mode: "qualification" }));
  }
} finally {
  fixture.dispose();
}
