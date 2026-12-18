import { strict as assert } from "node:assert";

export type Scenario = {
  name: string;
  clients: number;
  mode: "detail" | "mixed" | "list";
  limit?: 25 | 50 | 100;
};

export class AtlasProfile {
  readonly warmupMs = 1500;
  readonly runs: number;
  readonly durationMs: number;
  readonly soak: boolean;
  readonly scenarios: Scenario[];

  constructor(args: string[]) {
    let runs = 1,
      durationMs = 4500;
    const seen = new Set<string>();
    for (const arg of args) {
      const match = /^--(runs|seconds|soak)=([1-9]\d{0,3})$/.exec(arg);
      assert.ok(match, "Unknown Atlas option " + arg);
      const flag = match[1]!;
      const value = Number(match[2]);
      assert.ok(!seen.has(flag), "Duplicate option " + flag);
      seen.add(flag);
      if (flag === "runs") {
        assert.ok(value <= 10, "Expected 1 to 10 runs");
        runs = value;
      } else {
        assert.ok(
          flag === "seconds" ? value <= 60 : value >= 60 && value <= 3600,
          "Expected 1 to 60 seconds or a 60 to 3600 second soak",
        );
        durationMs = 1000 * value;
      }
    }
    this.soak = seen.has("soak");
    assert.ok(!this.soak || seen.size === 1, "Use --soak alone");
    this.runs = runs;
    this.durationMs = durationMs;
    const mixed = { name: "mixed", clients: 8, mode: "mixed" } as const;
    this.scenarios = this.soak
      ? [mixed]
      : [
          { name: "detail", clients: 1, mode: "detail" },
          mixed,
          { name: "list", clients: 4, mode: "list" },
          { name: "page25", clients: 4, mode: "list", limit: 25 },
          { name: "page50", clients: 4, mode: "list", limit: 50 },
          { name: "page100", clients: 4, mode: "list", limit: 100 },
          { ...mixed, name: "mixedPage50", limit: 50 },
        ];
  }
}
