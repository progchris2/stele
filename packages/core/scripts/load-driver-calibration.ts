import { readFile, readdir } from "node:fs/promises";
import { resolve, relative } from "node:path";
import config from "./load-driver-calibration-config.freeze.json";
import { reserveEvidence, sha256, writeVerifiedRaw } from "./performance-evidence";
const root = resolve(import.meta.dir, "../../..");
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== "--evidence" || !args[1]!.endsWith(".json")) throw new Error("Usage: bun packages/core/scripts/load-driver-calibration.ts --evidence <new.json>");
const path = resolve(root, args[1]!);
const artifacts = await reserveEvidence(path);
const files = (await readdir(import.meta.dir)).filter(name => name.startsWith("load-driver-calibration") || /performance-confirmation-.*r5/.test(name));
const inventory = async () => Promise.all(files.map(async name => { const bytes = await readFile(resolve(import.meta.dir,name)); return { path: relative(root,resolve(import.meta.dir,name)), sha256: sha256(bytes), source: bytes.toString() }; }));
const before = await inventory();
const children: ReturnType<typeof Bun.spawn>[] = [];
let failure: string | null = null;
let serverExit: number | null = null;
const trials: any[] = [];
const started = performance.now();
const watchdog = setTimeout(() => { for (const child of children) child.kill("SIGKILL"); }, config.campaignTimeoutMs);
try {
  const server = Bun.spawn([process.execPath, resolve(import.meta.dir,"load-driver-calibration-server.ts")], { stdout: "pipe", stderr: "pipe" }); children.push(server);
  const reader = server.stdout.getReader();
  const first = await reader.read();
  const info = JSON.parse(new TextDecoder().decode(first.value).trim()); reader.releaseLock();
  for (let trial = 1; trial <= config.trials; trial++) {
    const child = Bun.spawn([process.execPath, resolve(import.meta.dir,"load-driver-calibration-driver.ts"), `http://127.0.0.1:${info.port}`, String(trial)], { stdout: "pipe", stderr: "pipe" }); children.push(child);
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (exitCode !== 0) throw new Error(`Driver ${trial} exit ${exitCode}: ${stderr}`);
    trials.push({ ...JSON.parse(stdout), exitCode, stderr });
  }
} catch (error) { failure = String(error); }
finally {
  clearTimeout(watchdog);
  for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
  const deadline = setTimeout(() => { for (const child of children) if (child.exitCode === null) child.kill("SIGKILL"); }, 500);
  await Promise.all(children.map(child => child.exited)); clearTimeout(deadline);
  serverExit = children[0]?.exitCode ?? null;
}
const after = await inventory();
const phases = trials.flatMap(t => t.phases);
const evidence = { schema: "driver-calibration-full-v2", purpose: config.purpose, acceptance: "No PERF confirmation or business SLO acceptance claim; frozen R5 failure remains unchanged", config, configFrozenBeforeRun: true, startedAt: new Date(Date.now()-(performance.now()-started)).toISOString(), elapsedMs: performance.now()-started, runtime: { bun: Bun.version, platform: process.platform, arch: process.arch }, provenance: { before, sourcesUnchanged: before.every((entry,i)=>entry.sha256===after[i]?.sha256) }, failure, cleanup: { serverExit, driverExitCodes: trials.map(t=>t.exitCode), allChildrenExited: children.every(c=>c.exitCode!==null) }, trials: trials.map(({phases,...rest})=>rest), phases,
  interpretation: "Bounded FIFO is recommended only for explicitly buffered open-loop driver offers. Scheduled-to-body includes event-loop lateness and queue wait. Dispatch-to-body is not the same metric. Tail drains existing offers only: 400 offers/s is offer-window rate, not capacity. Concurrent policies share server contention; handler timing excludes transport. RSS is sampled observation, not a leak verdict. Primary body distributions include validated successes only; failed full-body responses are separate, and fetch/body failures without full consumption have settlement timestamps but no body latency. Status, partial-byte count, validation flags and fixed-category exceptions are retained without messages or payloads. Tail abort and scheduled deadline reasons remain distinct. Queue expiry is checked only when a slot is available, so expired entries can occupy the queue while all slots are busy; this unchanged behavior can cause later overflow. Historical v1 evidence and its source hashes describe its original run, not the current v2 source. Distributions must be read with counts. No framework admission or retroactive R5 acceptance." };
try {
  const raw = await writeVerifiedRaw(artifacts.raw, artifacts.rawPath, Buffer.from(JSON.stringify(evidence)+"\n"), evidence);
  const summary = { ...evidence, provenance: { sourcesUnchanged: evidence.provenance.sourcesUnchanged, before: before.map(({source,...rest})=>rest) }, phases: phases.map(({rawLatencySamples,...rest}: any)=>({ ...rest, rawSampleCount: rawLatencySamples.length })), rawArtifact: { ...raw, schema: "driver-calibration-full-v2", contents: "Complete calibration evidence including all immutable offer timestamps, outcomes, dispatch/completion times and telemetry", path: relative(root,artifacts.rawPath) } };
  await artifacts.summary.writeFile(JSON.stringify(summary,null,2)+"\n"); await artifacts.summary.sync();
  console.log(JSON.stringify({ evidence: relative(root,path), failure, elapsedMs: evidence.elapsedMs, sourcesUnchanged: evidence.provenance.sourcesUnchanged, cleanup: evidence.cleanup, phases: phases.map((p:any)=>({trial:p.trial,policy:p.policy,stallMs:p.stallMs,stall:p.artificialEventLoopStall,counts:p.counts,bodyMetrics:p.bodyMetrics,queueWait:p.queueWait})) },null,2));
} finally { await Promise.all([artifacts.raw.close(),artifacts.summary.close()]); }
if (failure) process.exitCode = 1;
