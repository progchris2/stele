import { open, readFile, rename, unlink } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { rawEvidencePath, sha256, summarizeEvidence, writeVerifiedRaw } from "./performance-evidence";

// Explicit one-time conversion of owned v1 evidence. Normal campaigns stay wx-only.
const root = resolve(import.meta.dir, "../../..");
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== "--owned-evidence") throw new Error("Usage: bun packages/core/scripts/compact-performance-evidence.ts --owned-evidence <owned-v1.json>");
const path = resolve(root, args[1]!);
const original = await readFile(path);
const evidence = JSON.parse(original.toString());
if (evidence.schema || !Array.isArray(evidence.phases) || !evidence.phases.every((p: any) => Array.isArray(p.rawLatencySamples))) throw new Error("Conversion requires original full v1 evidence, not an existing summary");
const rawPath = rawEvidencePath(path);
const raw = await open(rawPath, "wx");
let descriptor;
try { descriptor = await writeVerifiedRaw(raw, rawPath, original, evidence); }
finally { await raw.close(); }
const summary: any = summarizeEvidence(evidence, { ...descriptor, path: relative(root, rawPath) });
const tooling = ["compact-performance-evidence.ts", "performance-evidence.ts"];
summary.conversion = {
  performedAt: new Date().toISOString(), rerun: false,
  originalBytes: original.length, originalSha256: sha256(original),
  method: "Original byte-exact evidence retained in verified gzip; summary atomically replaces original only after verification. Campaign-time source hashes are unchanged.",
  tooling: await Promise.all(tooling.map(async name => {
    const path = resolve(import.meta.dir, name), bytes = await readFile(path);
    return { path: relative(root, path), bytes: bytes.length, sha256: sha256(bytes) };
  })),
};
const stagingPath = path + ".compact-staging";
const staging = await open(stagingPath, "wx");
try {
  await staging.writeFile(JSON.stringify(summary, null, 2) + "\n"); await staging.sync();
  const decoded = JSON.parse((await readFile(stagingPath)).toString());
  if (!isDeepStrictEqual(decoded, summary)) throw new Error("Summary fields verification failed");
  if (!(await readFile(path)).equals(original)) throw new Error("Original evidence changed during conversion; refusing replacement");
  await staging.close();
  // Readers see either the complete original or the complete summary, never a gap.
  await rename(stagingPath, path);
} catch (error) {
  await staging.close(); await unlink(stagingPath);
  // Original and verified raw remain available after failed conversion.
  throw error;
}
console.log(JSON.stringify({ summaryPath: relative(root, path), summaryBytes: (await readFile(path)).length, rawArtifact: summary.rawArtifact, originalSha256: summary.conversion.originalSha256 }, null, 2));
