import { readdir, readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir, cpus, totalmem, arch, platform } from "node:os";
import { resolve, relative, join } from "node:path";
import { createHash } from "node:crypto";
import { admitArrivals, arrivalsDue, cpuDelta, latencyDistributions, offerWindowYields, scheduledArrivals, sleep, validateResponse } from "./performance-helpers";
import { reserveEvidence, writeEvidence } from "./performance-evidence";

const root = resolve(import.meta.dir, "../../..");
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== "--evidence") throw new Error("Usage: bun packages/core/scripts/characterize-performance.ts --evidence docs/evidence/perf-01-local-characterization-2026-10-07.json");
const evidencePath = resolve(root, args[1]!);
const artifacts = await reserveEvidence(evidencePath);
const temp = await mkdtemp(join(tmpdir(), "stele-perf01-"));
const reserve = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const port = reserve.port; await reserve.stop(true);
const base = `http://127.0.0.1:${port}`;
const child = Bun.spawn([process.execPath, join(import.meta.dir, "performance-server.ts"), String(port)], { cwd: root, stdout: "pipe", stderr: "pipe" });
const stdout = new Response(child.stdout).text(), stderr = new Response(child.stderr).text();
const outer = setTimeout(() => { child.kill("SIGKILL"); }, 118000);
const payload = JSON.stringify({data: "x".repeat(1013)});
const phases: any[] = [], validation: any[] = [], recovery: any[] = [];
let failure: string | null = null;
const cleanup = { sigterm: 0, sigkill: 0, reaped: 0, tempRemoved: 0, exitCode: null as number | null };
async function request(path: string, init: RequestInit = {}) {
  const response = await fetch(base + path, {...init, signal: init.signal ?? AbortSignal.timeout(1000)});
  const bytes = await response.arrayBuffer();
  return {status: response.status, bytes: bytes.byteLength, body: new TextDecoder().decode(bytes)};
}
async function sample() { return JSON.parse((await request("/sample")).body); }
async function control(mode: string) { const r = await request("/control", {method:"POST",body:mode}); if (r.status !== 200) throw new Error(`control ${r.status}`); }
async function ready(label: string) {
  const start = performance.now(), polls: any[] = [];
  while (performance.now() - start < 2000) {
    const r = await request("/ready").catch(e => ({status:0,error:String(e)})); polls.push({elapsedMs:performance.now()-start,...r});
    if (r.status === 200) { recovery.push({label, elapsedMs:performance.now()-start,polls}); return; }
    await sleep(20);
  }
  throw new Error(`readiness did not recover: ${label}`);
}
async function phase(label: string, mode: string, concurrency: number, durationMs: number, rate: number, repeat: number) {
  await control(mode);
  const serverStart = await sample();
  const samples: any[] = [], telemetry: any[] = [], pending = new Set<Promise<void>>();
  const driverStart = {at:performance.now(),cpu:process.cpuUsage(),rss:process.memoryUsage().rss};
  const start = driverStart.at;
  let processedArrivals = 0, capOverflow = 0, deadlineOverdue = 0, lagMax = 0, nextSample = 0, previous = start;
  const total = scheduledArrivals(durationMs, rate);
  function launch() {
    const at = performance.now();
    const operation = (async () => {
      try {
        const r = await request("/work", {method:"POST",headers:{"content-type":"application/json"},body:payload});
        const completedAtMs = performance.now() - start;
        samples.push({atMs:at-start, completedAtMs, latencyMs:completedAtMs-(at-start),status:r.status,bytes:r.bytes,
          ...validateResponse(r.status, r.body)});
      } catch (e) { const completedAtMs = performance.now()-start; samples.push({atMs:at-start,completedAtMs,latencyMs:completedAtMs-(at-start),status:0,validatedSuccess:false,error:String(e)}); }
    })();
    pending.add(operation); void operation.finally(() => pending.delete(operation));
  }
  while (performance.now() - start < durationMs) {
    const now = performance.now(); lagMax = Math.max(lagMax, now - previous - 2); previous = now;
    if (now - start >= durationMs) break;
    const due = arrivalsDue(now-start,rate,processedArrivals,total); processedArrivals += due;
    // Catch up only into available slots, never queue; no launches after deadline.
    const admitted = admitArrivals(due, concurrency - pending.size);
    capOverflow += admitted.capOverflow;
    for (let i = 0; i < admitted.launched; i++) {
      if (performance.now() - start >= durationMs) { deadlineOverdue += admitted.launched - i; break; }
      launch();
    }
    if (now - start >= nextSample) {
      const s = await sample(); telemetry.push({elapsedMs:performance.now()-start,server:s,driver:{rss:process.memoryUsage().rss,cpu:process.cpuUsage()},driverTickLagProxyMaxMs:lagMax}); nextSample += 250;
    }
    await sleep(2);
  }
  const offerLoopEndMs = performance.now() - start;
  deadlineOverdue += total - processedArrivals;
  const offered = total, dropped = capOverflow + deadlineOverdue;
  await Promise.all(pending);
  const driverEnd = {at:performance.now(),cpu:process.cpuUsage()};
  const end = driverEnd.at, serverEnd = await sample();
  await sleep(130); const postIdle = await sample();
  const statuses: Record<string,number> = {}, errors: Record<string,number> = {};
  for (const s of samples) { statuses[s.status] = (statuses[s.status] ?? 0) + 1; if (s.error) errors[s.error] = (errors[s.error] ?? 0) + 1; }
  const latency = latencyDistributions(samples);
  const success = samples.filter(s=>s.validatedSuccess).length;
  const completedWithinOfferWindow = samples.filter(s=>s.completedAtMs < durationMs).length;
  const yields = offerWindowYields(samples.length, success, durationMs);
  phases.push({label,mode,repeat,concurrency,rate,durationMs,offerLoopEndMs,elapsedIncludingDrainMs:end-start,tailDrainMs:Math.max(0,end-start-durationMs),offered,dropped,drops:{capOverflow,overdueAtPhaseEnd:deadlineOverdue},completed:samples.length,completedWithinOfferWindow,completedInTailDrain:samples.length-completedWithinOfferWindow,success,offeredRPS:offered/(durationMs/1000),...yields,yieldNormalization:"All completions/validated successes, including tail drain, divided by configured offer-window seconds; NOT completion-window throughput.",statuses,errors,latencyMs:latency,serverStart,serverEnd,postIdle,serverCpuDelta:cpuDelta(serverStart,serverEnd),driverCpuDelta:cpuDelta(driverStart,driverEnd),driverStart,driverEnd,driverTickLagProxyMaxMs:lagMax,telemetry,rawLatencySamples:samples});
  console.log(JSON.stringify({label,repeat,concurrency,...yields,statuses,drops:{capOverflow,overdueAtPhaseEnd:deadlineOverdue},p95:latency.success!.p95,rawMax:serverEnd.rawMax,postIdleRaw:postIdle.rawDependency}));
}
const evidence: any = {metricSchema:"perf01-metrics-v2",historicalEvidence:{path:"docs/evidence/perf-01-local-characterization-2026-10-07.json",limitations:["Historical v1 arrivals used an end-inclusive schedule and manufactured a terminal dropped arrival.","Historical success latency selected status-only while counts excluded body-validation errors; body validation checked length, not exact content.","Historical CPU percentages used phase elapsed instead of each process CPU-snapshot interval.","Historical logging sink counted/discarded without parsed unexpected-event diagnostics."],interpretation:"Historical artifacts are preserved unchanged; use this corrected run for metrics, not retroactively adjusted v1 claims."},criterion:"PERF01 reproducible latency/memory/saturation/recovery",decision:"characterization only; not accepted: numerical acceptance budgets do not exist",scope:"short controlled local source characterization, not soak/capacity/production or isolated packed qualification",startedAt:new Date().toISOString(),config:{admissionCap:32,healthyDelayMs:2,slowDelayMs:100,callerBudgetMs:20,bodyLimitBytes:2048,requestBytes:Buffer.byteLength(payload),successResponseBytes:1024,driverCap:128,requestTimeoutMs:1000,outerMs:118000,repeats:3,warmupMs:2000,steadyMs:5000,nominalRate:400,saturationRate:20000,slowRate:4000,pacing:"half-open independent arrival schedule i*1000/rate, beginning at 0, last arrival strictly before duration; available slots admit due arrivals without queue; cap overflow and arrivals overdue at phase end counted separately",yieldNormalization:"Completed/validated-success counts include tail-drain completions and are divided by configured offer-window duration, NOT completion-window RPS",successValidation:"HTTP 200 AND full decoded body exactly x.repeat(1024); success counts and latency share validatedSuccess; status-class distributions remain status-only",repeatDesign:"Three sequential repeats in one server process, fixed scenario order; not independent/randomized trials",samplingMs:250,cpu:"Cumulative process.cpuUsage microsecond deltas; percent normalized to one core using matching process snapshot clocks. Server interval serverEnd.at-serverStart.at; driver interval driverEnd.at-driverStart.at; intervalMs retained.",lag:"driver 2ms tick lateness proxy, not server event-loop lag",activeHTTP:"Kernel metrics sampled by /sample includes the sampling request itself",logging:"Production-safe Pino synchronous parsed summary sink; fixed level/event counters, parse failures, at most 16 diagnostic records, partial line capped at 8192 characters; not disk/collector benchmark"},host:{platform:platform(),arch:arch(),cpuCount:cpus().length,cpuModel:cpus()[0]?.model,totalmem:totalmem(),runtime:process.versions,bun:Bun.version},phases,validation,recovery,cleanup,limitations:["No numerical acceptance budgets; PERF01 remains unaccepted.","No restart-under-load experiment; explicitly deferred.","Synthetic dependency is controlled sleep, no external service or stalled gate.","Bounded driver pacing is limited by timer resolution; dropped arrivals are part of results.","Two-second sweep is exploratory; five-second phases are short, not soak.","Safe logs parsed into bounded summaries synchronously, not durable sink/collector qualification.","Client abort is observed on the client; raw synthetic work settles naturally. This is NOT cooperative cancellation.","Repeats are sequential, fixed-order, in one server process; allocator/warm-state/order effects can carry over.","Yields include tail-drain completions normalized by the offer window; they are NOT completion-window throughput.","Ephemeral port reservation has a small release/bind race; failures are reported.","Driver retains finite raw samples across phases; its RSS includes evidence retention and must not be interpreted as server memory.","Each repeat has a two-second warmup; individual scenarios are five seconds, with 130ms raw-settlement observation between phases."]};
try {
  const git = (argv: string[]) => Bun.spawnSync(["git","--no-pager",...argv],{cwd:root}).stdout.toString().trim();
  evidence.provenance = {head:git(["rev-parse","HEAD"]),dirty:git(["status","--short"]),diff:git(["diff","--binary"]),sourceInventory:[]};
  async function inventory(dir: string) {
    for (const entry of await readdir(dir,{withFileTypes:true})) {
      if (["node_modules",".git"].includes(entry.name)) continue;
      const path = join(dir,entry.name);
      if (entry.isDirectory()) await inventory(path);
      else if (/\.(ts|json|yaml|yml)$/.test(path)) { const bytes = await readFile(path); evidence.provenance.sourceInventory.push({path:relative(root,path),bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),...(path.includes("/scripts/performance-") || path.endsWith("characterize-performance.ts") ? {source:bytes.toString()} : {})}); }
    }
  }
  await inventory(join(root,"packages/core"));
  const lock = await readFile(join(root,"bun.lock")); evidence.provenance.lock={path:"bun.lock",sha256:createHash("sha256").update(lock).digest("hex")};
  evidence.host.osVersion = Bun.spawnSync(["sw_vers"],{cwd:root}).stdout.toString();
  await ready("startup");
  for (const [label,body,expected] of [["oversized","x".repeat(4096),413],["invalid-json","{",400]] as const) {
    const result = await request("/work",{method:"POST",body}); validation.push({label,expected,result,matched:result.status===expected});
    if (result.status !== expected) throw new Error(`${label}: expected ${expected}, got ${result.status}`);
  }
  await control("slow");
  const held = Array.from({length:32},()=>request("/work",{method:"POST",body:payload})); await sleep(10);
  const quota = await request("/work",{method:"POST",body:payload}); validation.push({label:"application-quota",expected:429,result:quota,matched:quota.status===429}); await Promise.all(held);
  if (quota.status !== 429) throw new Error(`quota got ${quota.status}`);
  await sleep(130);
  const slowReadiness = await request("/ready"); validation.push({label:"slow-readiness",expected:503,result:slowReadiness});
  if (slowReadiness.status !== 503) throw new Error("slow readiness should reject");
  const abort = new AbortController(); const aborted = request("/work",{method:"POST",body:payload,signal:abort.signal}).then(r=>({result:r}),e=>({error:String(e)})); await sleep(5); abort.abort();
  const abortObserved = await aborted;
    validation.push({label:"client-abort",expected:"client cancellation; no guaranteed server status",observed:abortObserved,during:await sample()});
    if (!("error" in abortObserved)) throw new Error("client abort completed before cancellation"); await sleep(130); validation.push({label:"abort-post-idle",observed:await sample()});
  await control("cut"); const cutReadiness = await request("/ready"); validation.push({label:"cut-readiness",expected:503,result:cutReadiness});
    if (cutReadiness.status !== 503) throw new Error("cut readiness should reject");
    await control("healthy"); await ready("validation-restored");
  for (const c of [1,8,32,128]) await phase("concurrency-sweep","healthy",c,2000,400,0);
  for (let repeat=1;repeat<=3;repeat++) {
    await phase("warmup","healthy",8,2000,400,repeat);
    for (const [label,mode,c] of [["nominal","healthy",8],["saturation","healthy",128],["cut","cut",128],["slow","slow",128],["restored","healthy",8],["idle","healthy",0]] as const) {
      if (label === "restored") { await control("healthy"); await ready(`repeat-${repeat}-restored`); }
      await phase(label,mode,c,5000,label === "idle" ? 0 : label === "saturation" ? 20000 : label === "slow" ? 4000 : 400,repeat);
    }
  }
} catch (e) { failure = String(e); console.error(e); }
finally {
  try {
  cleanup.sigterm++; child.kill("SIGTERM");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const exited = await Promise.race([child.exited,new Promise<null>(r=>{timer=setTimeout(()=>r(null),2000);})]); clearTimeout(timer);
  if (exited === null) { cleanup.sigkill++; child.kill("SIGKILL"); }
  cleanup.exitCode = await child.exited; cleanup.reaped++; clearTimeout(outer);
  try { await rm(temp,{recursive:true,force:true}); cleanup.tempRemoved++; }
    catch (error) { failure = [failure, `Temporary cleanup failed: ${String(error)}`].filter(Boolean).join("; "); }
    } catch (error) {
    failure = [failure, `Process cleanup failed: ${String(error)}`].filter(Boolean).join("; ");
    child.kill("SIGKILL"); cleanup.sigkill++;
    cleanup.exitCode = await child.exited; cleanup.reaped++; clearTimeout(outer);
  }
  evidence.serverOutput={stdout:await stdout,stderr:await stderr}; evidence.failure=failure; evidence.finishedAt=new Date().toISOString();
  await writeEvidence(artifacts, evidence, relative(root, artifacts.rawPath));
}
if (failure || cleanup.exitCode !== 0) process.exitCode=1;
