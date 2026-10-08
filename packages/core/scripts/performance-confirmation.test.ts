import { describe, expect, it } from "vitest";
import { config, validateConfig, validatedResponse, offers, accounting, expectedRestartFailure, recovery, memoryGrowth, phaseGates, trialDecision, gate, type Arrival, type Observation } from "./performance-confirmation-metrics";
const success=(extra:Partial<Arrival>={}):Arrival=>({phase:"nominal",scheduledMs:0,launchedMs:1,completedMs:4,latencyMs:3,latenessMs:1,status:200,bodyExact:true,validatedSuccess:true,...extra});
describe("PERF01 independent frozen confirmation",()=>{
  it("freezes exact configuration and 225s schedule, rejecting weakening or additions",()=>{
    expect(()=>validateConfig(structuredClone(config))).not.toThrow();
    expect(config.phases.reduce((n,p)=>n+p.durationMs,0)*3).toBe(225000);
    for(const change of [{healthyP95Ms:21},{restartWindowMs:2100},{clientCap:9},{watchdogMs:360000},{extra:1}]) expect(()=>validateConfig({...config,...change})).toThrow();
  });
  it("half-open offers have no endpoint arrival, and retain each separate drop",()=>{
    const scheduled=offers("nominal",5000,30000,400);
    expect(scheduled).toHaveLength(12000);
    expect(scheduled[0]!.scheduledMs).toBe(5000);
    expect(scheduled.at(-1)!.scheduledMs).toBe(34997.5);
    expect(offers("idle",0,10000,0)).toEqual([]);
    const a=accounting([success(),{phase:"nominal",scheduledMs:2,drop:"capOverflow"},{phase:"nominal",scheduledMs:4,drop:"overdueAtPhaseEnd"}]);
    expect(a).toMatchObject({offered:3,launched:1,completed:1,success:1,capOverflow:1,overdueAtPhaseEnd:1});
    expect(a.offered).toBe(a.completed+a.capOverflow+a.overdueAtPhaseEnd);
  });
  it("validates exact consumed payload and generation/pid, not length or status alone",()=>{
    const known=[{generation:"new",pid:42}],body="x".repeat(1024);
    expect(validatedResponse(200,body,"new",42,known)).toBe(true);
    expect(validatedResponse(200,"y".repeat(1024),"new",42,known)).toBe(false);
    expect(validatedResponse(200,body,"old",42,known)).toBe(false);
    expect(validatedResponse(200,body,"new",43,known)).toBe(false);
    expect(validatedResponse(500,body,"new",42,known)).toBe(false);
  });
  it("success latency excludes bad payload 200 and includes tail completion",()=>{
    const a=accounting([success({completedMs:30001,latencyMs:4}),success({bodyExact:false,validatedSuccess:false,latencyMs:999})]);
    expect(a).toMatchObject({success:1,unexpected:1,p95Ms:4,p99Ms:4});
  });
  it("never masks 500, bad-body, pre-signal or deadline failures",()=>{
    const row=success({validatedSuccess:false,status:0,launchedMs:100,completedMs:200});
    expect(expectedRestartFailure(row,100)).toBe(true);
    expect(expectedRestartFailure({...row,status:503,emptyBody:true},100)).toBe(true);
    for(const changed of [{status:500},{status:200},{status:503,emptyBody:false},{completedMs:2100},{launchedMs:99}]) expect(expectedRestartFailure({...row,...changed},100)).toBe(false);
    expect(expectedRestartFailure(row,null)).toBe(false);
  });
  it("measures sustained ready AND validated replacement traffic, rejecting old identity",()=>{
    const rows:Observation[]=Array.from({length:121},(_,i)=>({atMs:100+i*2.5,kind:i%10===0?"ready":"work",ok:true,generation:"new"}));
    expect(recovery(rows,0,"new")?.elapsedFromSignalMs).toBe(350);
    expect(recovery(rows.map(r=>({...r,generation:"old"})),0,"new")).toBeNull();
    expect(recovery(rows.filter(r=>r.kind==="work"),0,"new")).toBeNull();
    expect(recovery([...rows.slice(0,80),{atMs:299,kind:"work",ok:false,generation:"new"},...rows.slice(80)],0,"new")).toBeNull();
  });
  it("compares replacement-specific healthy baseline with final idle median",()=>{
    const samples=[...Array.from({length:20},(_,i)=>({atMs:1000+i*250,server:{generation:"new",rss:60}})),...Array.from({length:8},(_,i)=>({atMs:73000+i*250,server:{generation:"new",rss:80}})),{atMs:1000,server:{generation:"old",rss:99999}}];
    expect(memoryGrowth(samples,"new",1000,75000)).toMatchObject({baselineCount:20,idleCount:8,growthBytes:20});
    expect(memoryGrowth(samples,"new",null,75000).growthBytes).toBeNull();
    expect(memoryGrowth(samples,"missing",1000,75000).growthBytes).toBeNull();
  });
  it("enforces latency, success, drops, CPU and lateness independently per phase/trial",()=>{
    expect(trialDecision(phaseGates("nominal",[success()],20))).toBe("pass");
    for(const row of [success({latencyMs:51}),success({latenessMs:101}),success({validatedSuccess:false}),{phase:"nominal",scheduledMs:0,drop:"capOverflow"} as Arrival]) expect(trialDecision(phaseGates("nominal",[row],20))).toBe("fail");
    expect(trialDecision(phaseGates("nominal",[success()],81))).toBe("fail");
    expect(trialDecision([gate("trial1",0,0,true),gate("trial2",1,0,true),gate("trial3",0,0,true)])).toBe("fail");
    expect(trialDecision([gate("baseline",null,32)])).toBe("inconclusive");
  });
});
