import { validQueueProof } from "./performance-confirmation-scheduler-r6";
import { createHash, randomBytes } from "node:crypto";
import { open, readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync, gunzipSync } from "node:zlib";
import { config, validateConfig, trialDecision, gate, type Gate } from "./performance-confirmation-metrics-r6";
import { observeEnvironment, requireEnvironment, compareEnvironment } from "./performance-confirmation-environment-r5";
import { OwnedChildren, bounded, type OwnedChild } from "./performance-confirmation-supervision-r5";
import { ServerSession } from "./performance-confirmation-session-r6";

const root=resolve(import.meta.dir,"../../..");
const hash=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");
const configPath=join(import.meta.dir,"performance-confirmation-config-r6.json");
const freezePath=join(import.meta.dir,"performance-confirmation-config-r6.freeze.json");
type InventoryEntry={path:string;sha256:string;bytes:number};
async function inventory(dir=join(root,"packages/core"), protectedDocs=false) {
  const entries:InventoryEntry[]=[];
  async function add(path:string) {const bytes=await readFile(path);entries.push({path:relative(root,path),sha256:hash(bytes),bytes:bytes.length});}
  async function visit(directory:string) {
    for(const entry of await readdir(directory,{withFileTypes:true})) {
      if(["node_modules",".git"].includes(entry.name)) continue;
      const path=join(directory,entry.name);
      if(entry.isDirectory()) await visit(path);
      else if((protectedDocs || /\.(ts|json)$/.test(path)) && path!==freezePath) await add(path);
    }
  }
  await visit(dir);
  if(!protectedDocs) for(const file of ["bun.lock","package.json","vitest.config.ts"]) await add(join(root,file));
  return entries.sort((a,b)=>a.path.localeCompare(b.path));
}
async function verifyInventory(entries:InventoryEntry[]) {
  return (await Promise.all(entries.map(async entry=>hash(await readFile(join(root,entry.path)))===entry.sha256))).every(Boolean);
}
const args=process.argv.slice(2),bytes=await readFile(configPath);
validateConfig(JSON.parse(bytes.toString()));
const environmentBefore=requireEnvironment();
if(args[0]==="--freeze" && args.length===1) {
  const historicalConfig=await readFile(join(import.meta.dir,"performance-confirmation-config.json"));
  const previous=JSON.parse(historicalConfig.toString());
  for(const key of Object.keys(previous)) if(!["schema","label","recoveryRule","expectedRestartStatuses","expectedRestartFailureRule","pacing","requestTimeoutMs","queueCap","deadlineRule"].includes(key) && JSON.stringify(previous[key])!==JSON.stringify(config[key as keyof typeof config])) throw new Error(`Historical budget/config changed: ${key}`);
  const freeze={baseline:{head:"adf4479735a98ab06ba84d1858840b65b6025b7f",cleanBeforeR6:true,priorValidation:{tests:423,files:47,status:"all pass (user-provided prior validation)"}},schema:"perf01-config-freeze-v6",frozenAt:new Date().toISOString(),configPath:relative(root,configPath),configSHA256:hash(bytes),config,environmentBefore,sourceInventory:await inventory(),protectedHistoricalFiles:await inventory(join(root,"docs"),true),historicalConfigSHA256:hash(historicalConfig)};
  const file=await open(freezePath,"wx");try{await file.writeFile(JSON.stringify(freeze,null,2)+"\n");
await file.sync();}finally{await file.close();}
  console.log(JSON.stringify({freeze:relative(root,freezePath),configSHA256:freeze.configSHA256,frozenAt:freeze.frozenAt,environmentBefore}));
} else {
  if(args.length!==2 || args[0]!=="--run" || !/^[0-9a-f]{64}$/.test(args[1]!)) throw new Error("Usage: --freeze OR --run EXPLICIT_R6_CONFIG_SHA256");
  const freezeBytes=await readFile(freezePath),freeze=JSON.parse(freezeBytes.toString());
  if(hash(bytes)!==args[1] || freeze.configSHA256!==args[1]) throw new Error("Explicit SHA does not match frozen R6 config");
  validateConfig(freeze.config);requireEnvironment(freeze.environmentBefore);
  const before=await inventory();if(JSON.stringify(before)!==JSON.stringify(freeze.sourceInventory)) throw new Error("Source changed after R6 freeze");
  if(!await verifyInventory(freeze.protectedHistoricalFiles)) throw new Error("Historical docs/evidence changed after freeze");
  const evidencePath=join(root,`docs/evidence/${config.label}.json`),rawPath=evidencePath+".gz";
  const summaryFile=await open(evidencePath,"wx");
  let rawFile;
  try{rawFile=await open(rawPath,"wx");}catch(error){await summaryFile.close();throw error;}
  const temp=await mkdtemp(join(tmpdir(),"stele-perf01-confirmation-r6-"));
  const trials:any[]=[],children:any[]=[],sessions:any[]=[],gates:Gate[]=[];
  const driverOwner=new OwnedChildren();
  let failure:string|null=null, active:OwnedChild|null=null, session:ServerSession|null=null, token="",watchdog=false,shuttingDown=false;
  let interrupt!:()=>void;
  const interrupted=new Promise<void>(resolve=>{interrupt=resolve;});
  let emergency:Promise<unknown>|null=null;
  const requestShutdown=(reason:string) => {
    if(shuttingDown) return;
    shuttingDown=true;failure=[failure,reason].filter(Boolean).join("; ");interrupt();
    emergency=Promise.all([driverOwner.cleanup(),session?.finish()??Promise.resolve([])]);
  };
  for(const signal of ["SIGTERM","SIGINT"] as const) process.on(signal,()=>requestShutdown(`Parent interrupted by ${signal}`));
  const control=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request) {
    const current=session;
    if(!current || !token || request.headers.get("x-performance-token")!==token) return new Response("Unauthorized",{status:403});
    const path=new URL(request.url).pathname;
    try {
      if(path==="/session" && request.method==="GET") return Response.json(current.metadata());
      if(path==="/restart" && request.method==="POST" && !shuttingDown) {
        const stream=new ReadableStream<Uint8Array>({start(controller) {
          const line=(value:unknown)=>controller.enqueue(new TextEncoder().encode(JSON.stringify(value)+"\n"));
          void current.restart(request.headers.get("x-restart-token")??"",line).then(value=>{line({kind:"done",session:value});controller.close();},error=>controller.error(error));
        }});
        return new Response(stream,{headers:{"content-type":"application/x-ndjson"}});
      }
      if(path==="/finish" && request.method==="POST") {const outputs=await current.finish();return Response.json({session:current.metadata(),outputs});}
      return new Response("Unsupported supervision operation",{status:400});
    } catch(error) {return new Response(String(error),{status:500});}
  }});
  const startedAt=new Date().toISOString(),startedClock=performance.now();
  const timer=setTimeout(()=>{watchdog=true;requestShutdown("Campaign watchdog expired");},config.watchdogMs);
  try {
    for(let trial=1;trial<=3;trial++) {
      if(shuttingDown) throw new Error("Campaign interrupted; no further trial spawned");
      const reserve=Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>new Response()});
      const port=reserve.port!;await reserve.stop(true);
      const current=new ServerSession(trial,port,root,import.meta.dir);session=current;token=randomBytes(32).toString("hex");
      const output=join(temp,`trial-${trial}.json`);
      try {
        const child=driverOwner.spawn(`driver-${trial}`,[process.execPath,join(import.meta.dir,"performance-confirmation-driver-r6.ts"),String(trial),output,`http://127.0.0.1:${control.port}`,token,String(process.pid)],root);active=child;
        // Interrupt wakes the parent immediately; servers remain its direct children
        // regardless of whether the driver can run finally or finish its handshake.
        await Promise.race([bounded(child.exited,config.driverTrialTimeoutMs),interrupted]);
        const report=await driverOwner.stop(child);children.push({...report,trial});active=null;
        gates.push(gate(`driver-${trial}.exitCode`,report.exitCode,0,true),gate(`driver-${trial}.forcedCleanup`,report.sigterm+report.sigint+report.sigkill,0,true),gate(`driver-${trial}.reaped`,Number(report.reaped),1,true),gate(`driver-${trial}.outputDrainTimeouts`,Number(report.streams.stdout.timedOut)+Number(report.streams.stderr.timedOut),0,true));
        try {
          const result=JSON.parse(await readFile(output,"utf8"));trials.push(result);
                    gates.push(gate(`driver-${trial}.queueProof`,Number(validQueueProof(result.queueProof)),1,true));
          console.log(JSON.stringify({trial,decision:result.decision,failed:result.gates.filter((g:Gate)=>g.status!=="pass")}));
        } catch(error) {failure=[failure,`trial ${trial} evidence missing: ${String(error)}`].filter(Boolean).join("; ");}
      } finally {
        const outputs=await current.finish();sessions.push({...current.metadata(),outputs});
        for(const owned of outputs) gates.push(gate(`owned-${owned.generation}.reaped`,Number(owned.reaped),1,true),gate(`owned-${owned.generation}.cleanupDeadlineMs`,owned.cleanupMs,config.supervision.parentCleanupDeadlineMs));
        session=null;token="";
      }
    }
  }catch(error){failure=[failure,String(error)].filter(Boolean).join("; ");}
  finally {
    // These promises are independently bounded: 2s TERM + 2s KILL + 0.5s
    // pipe drain, in parallel. Even an unreaped child has its pipes cancelled
    // and handle unref'ed, with the termination failure retained in evidence.
    const cleanupStart=performance.now();
    const cleanup=await Promise.all([driverOwner.cleanup(),session?.finish()??Promise.resolve([]),emergency??Promise.resolve(null)]);
    const cleanupMs=performance.now()-cleanupStart;
    if(session) sessions.push({...session.metadata(),outputs:cleanup[1]});
    active=null;token="";await control.stop(true);
    await rm(temp,{recursive:true,force:true});
    const after=await inventory(),environmentAfter=observeEnvironment();
    gates.push(gate("campaign.sourceStable",Number(JSON.stringify(before)===JSON.stringify(after)),1,true),gate("campaign.configStable",Number(hash(await readFile(configPath))===args[1] && hash(await readFile(freezePath))===hash(freezeBytes)),1,true),gate("campaign.historicalArtifactsStable",Number(await verifyInventory(freeze.protectedHistoricalFiles)),1,true),gate("campaign.environmentBefore",Number(compareEnvironment(environmentBefore).matches),1,true),gate("campaign.environmentAfter",Number(compareEnvironment(environmentAfter).matches),1,true),gate("campaign.cleanupDeadlineMs",cleanupMs,config.supervision.parentCleanupDeadlineMs),gate("campaign.trialCount",trials.length,3,true),gate("campaign.failure",failure||watchdog?1:0,0,true),gate("campaign.freshDriverPids",new Set(trials.map(t=>t.driverPid)).size,3,true));
    const rawRecordCount=trials.reduce((n,t)=>n+t.arrivals.length+t.telemetry.length+t.readiness.length,0);
    gates.push(gate("campaign.elapsedMs",performance.now()-startedClock,300000),gate("campaign.rawRecordCount",rawRecordCount,config.maximumRawRecords));
    const allGates=[...gates,...trials.flatMap(t=>t.gates.map((g:Gate)=>({...g,name:`trial-${t.trial}.${g.name}`})))];
    const evidence={schema:"perf01-local-confirmation-raw-v6",label:config.label,startedAt,finishedAt:new Date().toISOString(),elapsedMs:performance.now()-startedClock,scope:config.scope,decision:trialDecision(allGates),productionAcceptance:false,packedRedisClaim:false,config,configSHA256:args[1],freeze,freezeSHA256:hash(freezeBytes),environmentBefore,environmentAfter,provenance:{before,after},failure,watchdog,rawRecordCount,children,sessions,cleanupMs,trials,gates:allGates,limitations:["Source plus controlled synthetic 2ms dependency; no packed or Redis claim and no production acceptance.","Fixed order, shared local host; fresh driver children and server generations, not randomized or long soak.","Exact environment contract covers the explicitly frozen hardware/runtime fields, not host isolation, load, power state or thermals.","RSS periodic samples, not continuous peaks or proof of absence of leaks; sample request contributes active HTTP.","Safe parsed Pino counting/discard sink, not collector or disk throughput.","R6 changes traffic to bounded FIFO (64 queued, 8 active); it does not retroactively pass R5. Scheduled-to-validated-full-body latency includes queue and tail drain; rate is immutable offered 400/s, not completion throughput. Deadlines are 2s from scheduled arrival; failed settlement latency is excluded from success distributions.","Workload requests are not retried; only non-timeout transport failures completed within the predeclared driver-request 2s window, including exactly correlated already-inflight requests. Not a request-at-physical-signal guarantee or failure-free production transition SLO.","R2 evidence is preserved but its cross-process hrtime restart timing is invalid; it is not corroborating acceptance evidence.","R5 acceptance uses token-correlated post-delivery issuance ACK receipt on the driver clock, within 20ms of request; mapped epoch telemetry is diagnostic only. Recovery starts at the earlier driver-local request anchor.","Parent directly owns all workload servers; ownership handles are not reconstructed from driver-supplied PIDs.","Cleanup bounds TERM/KILL/reap and output drain, records rather than hides termination failure. Abrupt death of the campaign parent itself is not made crash-proof."]};
    const rawBytes=Buffer.from(JSON.stringify(evidence)+"\n"),compressed=gzipSync(rawBytes,{level:9});
    await rawFile.writeFile(compressed);await rawFile.sync();
    const retained=await readFile(rawPath);
    if(!retained.equals(compressed) || !gunzipSync(retained).equals(rawBytes)) throw new Error("Raw round-trip verification failed");
    const summary={...evidence,schema:"perf01-local-confirmation-summary-v6",trials:trials.map(({arrivals,telemetry,readiness,...rest})=>({...rest,rawCounts:{arrivals:arrivals.length,telemetry:telemetry.length,readiness:readiness.length}})),rawArtifact:{path:relative(root,rawPath),compressedBytes:compressed.length,compressedSHA256:hash(compressed),uncompressedBytes:rawBytes.length,uncompressedSHA256:hash(rawBytes),verification:"On-disk gzip bytes and exact decompressed bytes verified"}};
    await summaryFile.writeFile(JSON.stringify(summary,null,2)+"\n");await summaryFile.sync();await Promise.all([summaryFile.close(),rawFile.close()]);
    clearTimeout(timer);
    console.log(JSON.stringify({decision:evidence.decision,summary:relative(root,evidencePath),gateCount:allGates.length,rawRecordCount,failed:allGates.filter(g=>g.status!=="pass")}));
    if(evidence.decision!=="pass") process.exitCode=1;
  }
}
