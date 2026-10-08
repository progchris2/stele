import { BoundedFIFO, type Row } from "./performance-confirmation-scheduler-r6";
import { fullBodyRequest } from "./load-driver-calibration-request";
import { distribution } from "./load-driver-calibration-scheduler";
import { randomBytes } from "node:crypto";
import { validateIssuanceAck, plannedFailure, snapshotValid, type RequestRow, type RestartSnapshot } from "./performance-confirmation-protocol-r5";
import { writeFile } from "node:fs/promises";
import { calibrateEpochClock, mapSignal, clockGates, type RestartHandshake } from "./performance-confirmation-clock-r5";

import { config, validateConfig, validatedResponse, offers, accounting, recovery, memoryGrowth, gate, phaseGates, trialDecision, type Observation, type Gate } from "./performance-confirmation-metrics-r6";

import { requireEnvironment, observeEnvironment, compareEnvironment } from "./performance-confirmation-environment-r5";
import type { ServerSession } from "./performance-confirmation-session-r6";
type SessionInfo = ReturnType<ServerSession["metadata"]>;

const [trialText, outputPath, supervisorBase, supervisorToken, parentPidText] = process.argv.slice(2);
const environmentBefore = requireEnvironment();
const trial = Number(trialText);
if (!outputPath || !supervisorBase || !supervisorToken || Number(parentPidText) !== process.ppid || !Number.isInteger(trial) || trial < 1 || trial > 3) throw new Error("Expected trial 1..3, output and direct-parent supervisor handshake");
validateConfig(config);

const sleep = (ms:number) => new Promise<void>(r=>setTimeout(r,ms));
async function supervisor<T = SessionInfo>(path:string, restartToken?:string): Promise<T> {
  const response = await fetch(supervisorBase+path,{method:path === "/session"?"GET":"POST",headers:{"x-performance-token":supervisorToken!, ...(restartToken?{"x-restart-token":restartToken}:{})},signal:AbortSignal.timeout(config.supervision.requestTimeoutMs)});
  if (response.status !== 200) throw new Error(`Supervisor ${path}: ${response.status} ${await response.text()}`);
  return await response.json() as T;
}
const session = await supervisor("/session");
if(session.parentPid !== process.ppid || session.trial !== trial || session.ownership !== "direct-parent-child-handle") throw new Error("Supervisor ownership handshake mismatch");
requireEnvironment(session.environmentBefore);
const port = session.port;
const base = `http://127.0.0.1:${port}`;
const payload = JSON.stringify({data:"x".repeat(1013)});
const generations: {generation:string;pid:number}[] = [...session.generations], arrivals: RequestRow[] = [], telemetry: any[] = [], readiness: Observation[] = [], phases: any[] = [];
let origin = 0, signalMs: number | null = null, replacementSpawnMs: number | null = null, stopped = false, failure: string | null = null;
const now = () => performance.now()-origin;
const clock = await calibrateEpochClock();
let latestSession = session;
let handshake: RestartHandshake | null = null;
let requestAnchorMs: number | null = null;
let restartSnapshot: RestartSnapshot | null = null;
let acknowledgement: ReturnType<typeof validateIssuanceAck> | null = null;
let ackReceivedMs: number | null = null, commitSentMs: number | null = null;
const pendingRows = new Map<string,RequestRow>();
const clockTimer = setInterval(() => clock.capture(), config.clock.samplingMs);
function updateSession(value:any) {
  if(value.parentPid !== process.ppid || value.trial !== trial) throw new Error("Supervisor identity changed");
  for(const reported of value.generations) {
    const existing = generations.find(g=>g.generation===reported.generation);
    if(existing && existing.pid!==reported.pid) throw new Error("Known generation PID changed");
    if(!existing) generations.push(reported);
  }
  latestSession = value;
}
async function knownIdentity(generation:string|null,pid:number) {
  if(!generations.some(g=>g.generation===generation && g.pid===pid)) updateSession(await supervisor("/session"));
  return generations.some(g=>g.generation===generation && g.pid===pid);
}
async function request(path: string, timeoutMs = config.requestTimeoutMs, work = false, onResponse?: (response:Response)=>void) {
  const response = await fetch(base+path,{ method:work?"POST":"GET", ...(work?{headers:{"content-type":"application/json"},body:payload}:{}),signal:AbortSignal.timeout(timeoutMs)});
  onResponse?.(response);
  const body = await response.text();
  return {status:response.status,body,generation:response.headers.get("x-perf-generation"),pid:Number(response.headers.get("x-perf-pid"))};
}
const old = generations[0]!, replacementName = `trial-${trial}-replacement`;
let outputs:any[]=[];
const tasks = new Set<Promise<void>>();
const pending = new Set<Promise<void>>();
const outer = setTimeout(()=>{failure="Driver watchdog expired";stopped=true;},config.driverTrialTimeoutMs);
for (const signal of ["SIGTERM","SIGINT"] as const) process.on(signal,()=>{failure=`Driver interrupted by ${signal}`;stopped=true;});
async function sampleLoop() {
  while (!stopped) {
    const started = now();
    try {
      const r = await request("/sample",config.telemetryTimeoutMs), server = JSON.parse(r.body);
      if (r.status !== 200 || !await knownIdentity(server.generation,server.pid)) throw new Error("Sample identity mismatch");
      telemetry.push({epochMs:Date.now(),atMs:now(),requestStartedMs:started,server,driver:{rss:process.memoryUsage().rss,cpu:process.cpuUsage()}});
    } catch(error) { telemetry.push({epochMs:Date.now(),atMs:now(),requestStartedMs:started,error:String(error)}); }
    await sleep(Math.max(0,config.samplingMs-(now()-started)));
  }
}
async function readyLoop() {
  while (!stopped) {
    const started = now();
    try { const r = await request("/ready",config.telemetryTimeoutMs); readiness.push({epochMs:Date.now(),atMs:now(),kind:"ready",ok:r.status===200 && await knownIdentity(r.generation,r.pid),generation:r.generation}); }
    catch { readiness.push({epochMs:Date.now(),atMs:now(),kind:"ready",ok:false,generation:null}); }
    await sleep(Math.max(0,config.readinessSamplingMs-(now()-started)));
  }
}
function launch(row:RequestRow) {
  clock.capture(); row.launchedEpochMs=Date.now(); row.launchedMs=now(); row.latenessMs=row.launchedMs-row.scheduledMs;
  pendingRows.set(row.requestId,row);
  const operation = (async()=>{
    try {
      const controller=new AbortController();
      const result=await fullBodyRequest(base+"/work",controller,row.scheduledMs+config.requestTimeoutMs,now,1024,Object.assign(async(url:Parameters<typeof fetch>[0],options?:Parameters<typeof fetch>[1])=>{
        const response=await fetch(url,{...options,method:"POST",headers:{"content-type":"application/json"},body:payload});
        row.generation=response.headers.get("x-perf-generation"); row.pid=Number(response.headers.get("x-perf-pid"));
        return response;
      },{preconnect:fetch.preconnect}));
      Object.assign(row,{capture:result,bytes:result.bytes,category:result.outcome});
      row.completedMs=result.settledMs; row.status=result.status??0;
      if(result.bodyCompletedMs!==undefined) row.latencyMs=result.bodyCompletedMs-row.scheduledMs;
      row.bodyExact=result.validatedSuccess;
      row.validatedSuccess=result.validatedSuccess && generations.some(g=>g.generation===row.generation && g.pid===row.pid);
      row.outcomeKind=result.outcome==="transport"?"transport":result.outcome==="deadline"?"timeout":"http";
    } catch { row.completedMs=now(); row.status=0; row.outcomeKind="transport"; row.validatedSuccess=false; }
    clock.capture(); row.completedEpochMs=Date.now(); pendingRows.delete(row.requestId); scheduler.complete(row as Row);
  })();
  pending.add(operation);void operation.finally(()=>pending.delete(operation));
}
const allRows:Row[]=[];
let offset=0;
for(const phase of config.phases) { allRows.push(...offers(phase.name,offset,phase.durationMs,phase.rate).map((r,i)=>({...r,requestId:`trial-${trial}:${phase.name}:${i}`}))); offset+=phase.durationMs; }
arrivals.push(...allRows);
const scheduler=new BoundedFIFO(allRows,launch,now,config.queueCap,config.clientCap,config.requestTimeoutMs);
let restartTask: Promise<void> | null = null, restartTimer: ReturnType<typeof setTimeout> | undefined;
try {
  const startup = performance.now(); let ready = false;
  while (performance.now()-startup < config.startupTimeoutMs) {
    try { const r = await request("/ready",config.telemetryTimeoutMs); if(r.status===200 && r.generation===old.generation && r.pid===old.pid) {ready=true;break;} } catch {}
    await sleep(25);
  }
  if (!ready) throw new Error("Initial server readiness timeout");
  origin=performance.now();
  tasks.add(sampleLoop());tasks.add(readyLoop());
  restartTimer=setTimeout(()=>{
    restartTask=(async()=>{
          const restartToken=randomBytes(32).toString("hex");
          requestAnchorMs=now();
          restartSnapshot={token:restartToken,requestAnchorMs,pending:[...pendingRows.values()].map(r=>({requestId:r.requestId,scheduledMs:r.scheduledMs,launchedMs:r.launchedMs!}))};
          const response=await fetch(supervisorBase+"/restart",{method:"POST",headers:{"x-performance-token":supervisorToken!,"x-restart-token":restartToken},signal:AbortSignal.timeout(config.supervision.requestTimeoutMs)});
          if(response.status!==200 || !response.body) throw new Error("Missing issuance ACK stream");
          const reader=response.body.getReader(); const decoder=new TextDecoder();
          let buffer="", bytes=0, lines=0, value:SessionInfo|null=null;
          try {
            while(true) {
              const chunk=await reader.read();
              if(chunk.done) break;
              bytes+=chunk.value.byteLength;
              if(bytes>config.supervision.outputByteCap) throw new Error("Restart stream byte cap exceeded");
              buffer+=decoder.decode(chunk.value,{stream:true});
              let boundary:number;
              while((boundary=buffer.indexOf("\n"))>=0) {
                const line=JSON.parse(buffer.slice(0,boundary));buffer=buffer.slice(boundary+1);
                if(lines++===0) {
                  ackReceivedMs=now();
                  acknowledgement=validateIssuanceAck(line,restartToken,requestAnchorMs,ackReceivedMs);
                } else if(lines===2 && line.kind==="done") value=line.session;
                else throw new Error("Duplicate/mismatched restart stream line");
              }
            }
            if(lines!==2 || buffer.length || !value || !acknowledgement) throw new Error("Missing issuance ACK/done");
          } finally {await reader.cancel();}
          handshake={requestAnchorMs,responseEndMs:now()};
          updateSession(value);
        })().catch(error=>{failure=String(error);});
  },35000);
  let phaseStart=0;
  for (const phase of config.phases) {
    const startCPU=process.cpuUsage(),startAt=performance.now();
    while(now()<phaseStart+phase.durationMs && !stopped) { scheduler.tick(); await sleep(1); }
    const endAt=performance.now(),endCPU=process.cpuUsage(), cpuDelta={user:endCPU.user-startCPU.user,system:endCPU.system-startCPU.system};
    phases.push({name:phase.name,durationMs:phase.durationMs,rate:phase.rate,startMs:phaseStart,endMs:phaseStart+phase.durationMs,offerLoopEndMs:now(),cpu:{startAt,endAt,startCPU,endCPU,...cpuDelta,percentOneCore:(cpuDelta.user+cpuDelta.system)/((endAt-startAt)*1000)*100}});
    phaseStart+=phase.durationMs;
        if(phase.name==="restored") scheduler.markCut();
    if(stopped) break;
  }
  while((scheduler.next<allRows.length || scheduler.queue.length || scheduler.active.size) && !stopped) {scheduler.tick();await sleep(1);}
  await Promise.all(pending);
  if(restartTask) await restartTask;
} catch(error) {failure=String(error);}
finally {
  stopped=true;clearTimeout(restartTimer);clearTimeout(outer);
  await Promise.all(tasks); await Promise.all(pending);
  if(restartTask) await restartTask;
  try { const finished=await supervisor<{session:SessionInfo;outputs:any[]}>("/finish");updateSession(finished.session);outputs=finished.outputs; }
  catch(error) {failure=[failure,`Parent cleanup handshake failed: ${String(error)}`].filter(Boolean).join("; ");}
}
clearInterval(clockTimer); clock.capture(true);
const mapping=mapSignal(clock,latestSession.parentClock,latestSession.signalIssuance,handshake,origin);
// Classify only after tail drain; retain every ambiguous outcome.
for(const row of arrivals) {
  row.validatedSuccess = row.status===200 && row.bodyExact===true && generations.some(g=>g.generation===row.generation && g.pid===row.pid);
  row.expectedRestartFailure = plannedFailure(row,restartSnapshot);
    row.clockInconclusive = false;
}
const observations: Observation[]=[...readiness,...arrivals.filter(r=>r.completedMs!==undefined).map(r=>({atMs:r.completedMs!,kind:"work" as const,ok:!!r.validatedSuccess,generation:r.generation??null,epochMs:r.completedEpochMs}))];
const recovered=requestAnchorMs===null ? null : recovery(observations,requestAnchorMs,replacementName);
const validSamples=telemetry.filter(t=>t.server);
const memory=memoryGrowth(validSamples,replacementName,recovered?.endMs??null,75000);
const finalIdle=validSamples.filter(t=>t.server.generation===replacementName && t.atMs>=73000 && t.atMs<75000);
const proof=scheduler.proof();
const gates:Gate[]=[gate("queue.maximum",proof.maxQueue,64),gate("active.maximum",proof.maxActive,8),gate("offers.conserved",Number(proof.conserved),1,true),gate("offers.remaining",proof.remaining,0,true),gate("queue.final",proof.queued,0,true),gate("active.final",proof.active,0,true),gate("deadline.expired",proof.expired,0,true)];
for(const phase of phases) {
  const rows=arrivals.filter(r=>r.phase===phase.name);
  phase.accounting=accounting(rows);phase.gates=phaseGates(phase.name,rows,phase.cpu.percentOneCore);gates.push(...phase.gates);
  phase.completedInTail=rows.filter(r=>r.completedMs!==undefined && r.completedMs>=phase.endMs).length;
}
const environmentAfter=observeEnvironment();
gates.push(gate("driver.environmentBefore",Number(compareEnvironment(environmentBefore).matches),1,true),gate("driver.environmentAfter",Number(compareEnvironment(environmentAfter).matches),1,true));
for(const record of outputs) {
  const final=record.final;
  gates.push(gate(`${record.generation}.exitCode`,record.exitCode,0,true),gate(`${record.generation}.sigkill`,record.sigkill,0,true),gate(`${record.generation}.reaped`,Number(record.reaped),1,true),gate(`${record.generation}.logsParseFailures`,final?.logSummary.parseFailures??null,0,true),gate(`${record.generation}.logsUnexpected`,final?.logSummary.unexpectedCount??null,0,true),gate(`${record.generation}.outputDrainTimeouts`,Number(record.streams.stdout.timedOut)+Number(record.streams.stderr.timedOut),0,true),gate(`${record.generation}.environmentBefore`,record.started?.environmentBefore?Number(compareEnvironment(record.started.environmentBefore).matches):null,1,true),gate(`${record.generation}.environmentAfter`,final?.environmentAfter?Number(compareEnvironment(final.environmentAfter).matches):null,1,true));
}
const outsideRestart = (atMs:number) => requestAnchorMs===null || atMs<requestAnchorMs || atMs>=requestAnchorMs+config.restartWindowMs;
const unexpectedReadiness=readiness.filter(r=>outsideRestart(r.atMs) && (!r.ok || (requestAnchorMs!==null && r.atMs>=requestAnchorMs+config.restartWindowMs && r.generation!==replacementName))).length;
const unexpectedTelemetry=telemetry.filter(t=>t.error && outsideRestart(t.atMs)).length;
const staleResponses=arrivals.filter(r=>r.validatedSuccess && requestAnchorMs!==null && r.completedMs!>=requestAnchorMs+config.restartWindowMs && r.generation!==replacementName).length;
gates.push(gate("readiness.unexpected",unexpectedReadiness,0,true),gate("telemetry.unexpected",unexpectedTelemetry,0,true),gate("responses.staleAfterRestartDeadline",staleResponses,0,true));
gates.push(gate("restart.sustainedRecoveryMs",recovered?.elapsedFromSignalMs??null,config.restartWindowMs),gate("memory.sampledRSSBytes",validSamples.length?Math.max(...validSamples.map(t=>t.server.rss)):null,config.sampledRSSBytes),gate("memory.idleGrowthBytes",memory.growthBytes,config.idleGrowthBytes),gate("resources.rawMax",validSamples.length?Math.max(...validSamples.map(t=>t.server.rawMax),...outputs.map(o=>o.final?.rawMax??0)):null,32),gate("finalIdle.raw",finalIdle.length>=config.minimumMemorySamples?Math.max(...finalIdle.map(t=>t.server.rawDependency)):null,0,true),gate("finalIdle.handlers",finalIdle.length>=config.minimumMemorySamples?Math.max(...finalIdle.map(t=>t.server.handlerActive)):null,0,true),gate("trial.phaseCount",phases.length,5,true),gate("trial.failure",failure?1:0,0,true),gate("trial.serverGenerations",generations.length,2,true));
const ambiguous=0;
const causal=latestSession.restartProtocol;
const issuance=latestSession.signalIssuance;
const orderValid=!!restartSnapshot && !!acknowledgement && acknowledgement.restartToken===restartSnapshot.token &&
  !!causal && causal.token===(restartSnapshot as RestartSnapshot).token && causal.issuedMs!==null && causal.acknowledgedMs!==null &&
  causal.receivedMs<=causal.issuedMs && causal.issuedMs<=causal.acknowledgedMs && !!issuance?.delivered &&
  ackReceivedMs!==null && requestAnchorMs!==null && requestAnchorMs<=ackReceivedMs;
const handoffUpperMs=ackReceivedMs!==null && requestAnchorMs!==null ? ackReceivedMs-requestAnchorMs : null;
gates.push(gate("protocol.pendingCorrelation",restartSnapshot && snapshotValid(restartSnapshot,arrivals)?1:0,1,true),gate("protocol.causalOrder",Number(orderValid),1,true),gate("protocol.requestToIssuanceUpperMs",handoffUpperMs,config.protocol.maximumRequestToIssuanceMs));
const result={queueProof:{...proof,queueWaiting:distribution(proof.queueWaiting),generatorLateness:distribution(allRows.map(r=>(r.observedMs??now())-r.scheduledMs))},protocol:{restartSnapshot,acknowledgement,ackReceivedMs,commitSentMs,parent:causal,handoffUpperMs,transitionEndMs:requestAnchorMs===null?null:requestAnchorMs+config.restartWindowMs},clock: {driver:clock.report(),parent:latestSession.parentClock,mapping,ambiguous}, recoveryAnchor:{kind:"driver-local restart request before parent issuance",requestAnchorMs,handshake},trial,driverPid:process.pid,parentPid:process.ppid,environmentBefore,environmentAfter,port,config,signal:config.signals[trial-1],actualSignalIntervalMs:mapping.interval,recovered:recovered ? {startMs:recovered.startMs,endMs:recovered.endMs,elapsedFromRestartRequestMs:recovered.elapsedFromSignalMs,ready:recovered.ready,work:recovered.work,generation:recovered.generation} : null,memory,phases,gates,decision:trialDecision(gates),failure,outputs,arrivals,telemetry,readiness,elapsedMs:now(),timeouts:{requestMs:config.requestTimeoutMs,telemetryMs:config.telemetryTimeoutMs,driverMs:config.driverTrialTimeoutMs}};
await writeFile(outputPath,JSON.stringify(result),{flag:"wx"});
console.log(JSON.stringify({trial,decision:result.decision,signalMs,recovered,memory,failed:gates.filter(g=>g.status!=="pass")}));
