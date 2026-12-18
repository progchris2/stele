import { describe, expect, it } from "vitest";
import { AtlasProfile } from "./atlas-profile";
import { loadPilots, names } from "./pilot-runtime";

describe("Atlas read profiles", () => {
  it("qualifies three archives while keeping the Redis/SQLite pair separate", () => {
    expect(names).toEqual(["atelier", "vigie", "atlas"]);
    expect(loadPilots).toEqual(["atelier", "vigie"]);
  });

  it("preserves client counts when substituting a page for a full list", () => {
    const profile = new AtlasProfile([]);
    expect(profile.runs).toBe(1);
    expect(profile.warmupMs).toBe(1500);
    expect(profile.durationMs).toBe(4500);
    expect(profile.soak).toBe(false);
    expect(
      profile.scenarios.map(({ mode, clients, limit }) => [
        mode,
        clients,
        limit,
      ]),
    ).toEqual([
      ["detail", 1, undefined],
      ["mixed", 8, undefined],
      ["list", 4, undefined],
      ["list", 4, 25],
      ["list", 4, 50],
      ["list", 4, 100],
      ["mixed", 8, 50],
    ]);
    const long = new AtlasProfile(["--runs=10", "--seconds=60"]);
    expect(long.durationMs).toBe(60_000);
    expect(long.runs).toBe(10);
  });

  it("limits endurance to one continuous mixed phase", () => {
    const profile = new AtlasProfile(["--soak=3600"]);
    expect(profile.durationMs).toBe(3_600_000);
    expect(profile.soak).toBe(true);
    expect(profile.scenarios).toEqual([
      { name: "mixed", mode: "mixed", clients: 8 },
    ]);
  });

  it("rejects invalid limits, duplicates, conflicting modes and external targets", () => {
    for (const args of [
      ["--soak=59"],
      ["--soak=3601"],
      ["--soak=60", "--seconds=1"],
      ["--runs=1", "--soak=60"],
      ["--runs=11"],
      ["--seconds=0"],
      ["--seconds=61"],
      ["--runs=2", "--runs=3"],
      ["--url=https://example.com"],
    ])
      expect(() => new AtlasProfile(args)).toThrow();
  });
});
