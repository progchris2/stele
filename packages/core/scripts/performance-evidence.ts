import { createHash } from "node:crypto";
import { open, readFile, unlink, type FileHandle } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const rawEvidencePath = (summaryPath: string) => summaryPath.replace(/\.json$/, "") + ".raw.json.gz";
export function sampleCount(evidence: any): number {
  return evidence.phases.reduce((sum: number, phase: any) => sum + phase.rawLatencySamples.length, 0);
}

export async function reserveEvidence(summaryPath: string): Promise<{ summary: FileHandle; raw: FileHandle; rawPath: string }> {
  const summary = await open(summaryPath, "wx");
  const rawPath = rawEvidencePath(summaryPath);
  try { return { summary, raw: await open(rawPath, "wx"), rawPath }; }
  catch (error) {
    await summary.close();
    // Only our empty reservation is removed; an existing raw artifact is untouched.
    await unlink(summaryPath);
    throw error;
  }
}

// Raw retains the entire original evidence object, not just latency samples. This
// preserves telemetry, historical source text and dirty diff without bloating summary.
export async function writeVerifiedRaw(raw: FileHandle, rawPath: string, bytes: Buffer, evidence: any) {
  const compressed = gzipSync(bytes, { level: 9 });
  await raw.writeFile(compressed); await raw.sync();
  const retained = await readFile(rawPath);
  if (!retained.equals(compressed)) throw new Error("Raw artifact byte verification failed");
  const decompressed = gunzipSync(retained);
  if (!decompressed.equals(bytes) || sha256(decompressed) !== sha256(bytes)) throw new Error("Raw gzip round-trip hash failed");
  const decoded = JSON.parse(decompressed.toString());
  if (!isDeepStrictEqual(decoded, evidence) || sampleCount(decoded) !== sampleCount(evidence)) throw new Error("Raw fields/sample-count verification failed");
  return {
    path: rawPath, mediaType: "application/json", compression: "gzip",
    compressedBytes: retained.length, compressedSha256: sha256(retained),
    uncompressedBytes: decompressed.length, uncompressedSha256: sha256(decompressed),
    schema: evidence.metricSchema === "perf01-metrics-v2" ? "perf01-full-evidence-v2" : "perf01-full-evidence-v1", phaseCount: evidence.phases.length,
    latencySampleCount: sampleCount(decoded),
    contents: "Complete evidence object. phases[i].rawLatencySamples contains atMs, latencyMs, status, bytes (when HTTP completed), error (when present); corrected metrics-v2 also includes completedAtMs and validatedSuccess. phases[i].telemetry retains process samples and bounded log summaries. Campaign-time provenance source text/diff and all other fields are retained.",
    verification: "On-disk compressed bytes, exact decompressed bytes/SHA256, deep-equal parsed fields and latency sample count verified before summary publication.",
  };
}

export function summarizeEvidence(evidence: any, rawArtifact: any) {
  const { phases, provenance, ...rest } = evidence;
  const { diff, sourceInventory, ...provenanceRest } = provenance ?? {};
  const range = (values: number[]) => values.length ? { min: Math.min(...values), max: Math.max(...values) } : { min: null, max: null };
  return {
    schema: evidence.metricSchema === "perf01-metrics-v2" ? "perf01-summary-v3" : "perf01-summary-v2",
    ...rest,
    validity: {
      campaignFailure: evidence.failure,
      cleanupExitCode: evidence.cleanup.exitCode,
      completedPhaseCount: phases.length,
      acceptance: "Not accepted: characterization only; no numerical acceptance budgets exist.",
      meaning: "Original failures/validation and cleanup are preserved; artifact verification does not assert performance acceptance or absence of leaks.",
    },
    rawArtifact,
    provenance: {
      ...provenanceRest,
      sourceInventory: sourceInventory?.map(({ source, ...entry }: any) => entry),
      retainedDetails: "Original dirty diff and source text remain unchanged in rawArtifact at provenance.diff and provenance.sourceInventory[].source; hashes describe campaign-time source, not later artifact tooling.",
      dirtyDiffBytes: diff === undefined ? null : Buffer.byteLength(diff),
      dirtyDiffSha256: diff === undefined ? null : sha256(Buffer.from(diff)),
    },
    phases: phases.map((phase: any, index: number) => {
      const { rawLatencySamples, telemetry, ...metrics } = phase;
      return {
        ...metrics,
        rawReference: { phaseIndex: index, latencySampleCount: rawLatencySamples.length, telemetrySampleCount: telemetry.length },
        sampledResources: {
          rssUnit: "bytes", observation: "Periodic telemetry only; not continuous process peaks. CPU deltas remain in serverCpuDelta/driverCpuDelta.",
          serverRSS: range(telemetry.map((t: any) => t.server.rss)),
          driverRSS: range(telemetry.map((t: any) => t.driver.rss)),
          activeHTTP: range(telemetry.map((t: any) => t.server.activeHTTP)),
          handlerActive: range(telemetry.map((t: any) => t.server.handlerActive)),
          rawDependency: range(telemetry.map((t: any) => t.server.rawDependency)),
        },
      };
    }),
  };
}

export async function writeEvidence(artifacts: Awaited<ReturnType<typeof reserveEvidence>>, evidence: any, displayRawPath: string) {
  try {
    const bytes = Buffer.from(JSON.stringify(evidence) + "\n");
    const raw = await writeVerifiedRaw(artifacts.raw, artifacts.rawPath, bytes, evidence);
    const summary = summarizeEvidence(evidence, { ...raw, path: displayRawPath });
    await artifacts.summary.writeFile(JSON.stringify(summary, null, 2) + "\n");
    await artifacts.summary.sync();
    return summary;
  } finally {
    // Never erase raw evidence on serialization, summary, or cleanup failure.
    await Promise.all([artifacts.raw.close(), artifacts.summary.close()]);
  }
}
