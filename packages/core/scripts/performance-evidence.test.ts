import { test, expect } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { rawEvidencePath, reserveEvidence, sampleCount, sha256, writeEvidence } from "./performance-evidence";

function fixture() {
  return { failure: "simulated cleanup failure", cleanup: { exitCode: 1 }, config: { rate: 400 },
    provenance: { head: "historical-head", diff: "original dirty diff", sourceInventory: [{ path: "fixture.ts", sha256: "historical-hash", source: "original source" }] },
    phases: [{ label: "nominal", completed: 2, latencyMs: { success: { p95: 2.345678901234 } },
      rawLatencySamples: [{ atMs: 0, latencyMs: 2.345678901234, status: 200, bytes: 1024 }, { atMs: 2, latencyMs: 1, status: 0, error: "visible error" }],
      telemetry: [{ server: { rss: 100, activeHTTP: 1, handlerActive: 0, rawDependency: 0 }, driver: { rss: 200 } }] }],
  };
}
test("exclusive summary/raw preserve exact fields, samples, historical sources and failures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "perf-evidence-test-"));
  try {
    const path = join(dir, "run.json"), original = fixture();
    const summary = await writeEvidence(await reserveEvidence(path), original, "run.raw.json.gz");
    const compressed = await readFile(rawEvidencePath(path)), bytes = gunzipSync(compressed), decoded = JSON.parse(bytes.toString());
    expect(decoded).toEqual(original); expect(sampleCount(decoded)).toBe(2);
    expect(summary.rawArtifact.compressedSha256).toBe(sha256(compressed));
    expect(summary.rawArtifact.uncompressedSha256).toBe(sha256(bytes));
    expect(summary.rawArtifact.compressedBytes).toBe(compressed.length);
    expect(summary.rawArtifact.uncompressedBytes).toBe(bytes.length);
    expect(summary.failure).toBe(original.failure);
    expect(summary.phases[0].latencyMs).toEqual(original.phases[0]!.latencyMs);
    expect(summary.phases[0]).not.toHaveProperty("rawLatencySamples");
    expect(summary.phases[0]).not.toHaveProperty("telemetry");
    expect(summary.provenance.sourceInventory[0]).not.toHaveProperty("source");
    expect(summary.phases[0].sampledResources.serverRSS).toEqual({ min: 100, max: 100 });
    expect(JSON.parse((await readFile(path)).toString())).toEqual(summary);
    await expect(reserveEvidence(path)).rejects.toThrow();
    expect(await readFile(rawEvidencePath(path))).toEqual(compressed);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("existing raw collision never overwrites raw or leaves summary reservation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "perf-evidence-test-"));
  try {
    const path = join(dir, "run.json"), rawPath = rawEvidencePath(path);
    await writeFile(rawPath, "existing raw", { flag: "wx" });
    await expect(reserveEvidence(path)).rejects.toThrow();
    expect((await readFile(rawPath)).toString()).toBe("existing raw");
    await expect(readFile(path)).rejects.toThrow();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("summary write failure retains verified compressed raw", async () => {
  const dir = await mkdtemp(join(tmpdir(), "perf-evidence-test-"));
  try {
    const path = join(dir, "run.json"), artifacts = await reserveEvidence(path), original = fixture();
    await artifacts.summary.close();
    await expect(writeEvidence(artifacts, original, "run.raw.json.gz")).rejects.toThrow();
    expect(JSON.parse(gunzipSync(await readFile(artifacts.rawPath)).toString())).toEqual(original);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
