import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { FrozenEpochClock, mapSignal, classifyRestartFailure } from "./performance-confirmation-clock";
const sample=(local:number,epoch=1700000000000+local)=>({localBeforeMs:local,localAfterMs:local+.01,epochMs:epoch});
describe("R3 immutable epoch clock proof",()=>{
  it("detects drift, epoch steps and regressions without refitting",()=>{
    for(const next of [sample(100,1700000000110),sample(100,1699999999000),sample(-1)]) {
      const clock=new FrozenEpochClock(()=>0,[sample(0)]),before=clock.report().offsetBounds;
      clock.observe(next);
      expect(clock.report().valid).toBe(false);
      expect(clock.report().offsetBounds).toEqual(before);
      expect(clock.report().adjustmentCount).toBe(0);
    }
  });
  it("maps actual kill epoch bracket despite a real child with radically different hrtime origin",()=>{
    const result=spawnSync(process.execPath,["-e",'process.hrtime.bigint=()=>9000000000000000000n; const child=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"}); const before={localBeforeMs:performance.now(),epochMs:Date.now(),localAfterMs:performance.now()}; const delivered=child.kill("SIGTERM"); const after={localBeforeMs:performance.now(),epochMs:Date.now(),localAfterMs:performance.now()}; child.on("exit",()=>console.log(JSON.stringify({signal:"SIGTERM",before,after,delivered,hrtime:process.hrtime.bigint().toString()})));'],{encoding:"utf8",timeout:5000});
    expect(result.status).toBe(0);
    const issuance=JSON.parse(result.stdout);
    expect(issuance.hrtime).toBe("9000000000000000000");
    const clock=new FrozenEpochClock(()=>0,[sample(0,issuance.before.epochMs-100)]);
    // The mapping is independent of the child's local monotonic/ hrtime origin.
    const mapping=mapSignal(clock,clock.report(),issuance,{requestAnchorMs:90,responseEndMs:200});
    expect(mapping.interval!.lowerMs).toBeGreaterThan(98);
    expect(mapping.interval!.upperMs).toBeLessThan(200);
  });
  it("retains ambiguous boundaries but never masks 500, bad body or proven out-of-window failure",()=>{
    const clock=new FrozenEpochClock(()=>0,[sample(0)]);
    const mapping=mapSignal(clock,clock.report(),{signal:"SIGTERM",before:sample(100),after:sample(100.02,1700000000100),delivered:true},{requestAnchorMs:90,responseEndMs:110});
    expect(mapping.valid).toBe(true);
    const row={phase:"restart-fault",scheduledMs:100,status:0,launchedMs:110,completedMs:200,launchedEpochMs:1700000000110,completedEpochMs:1700000000200};
    expect(classifyRestartFailure(row,mapping)).toBe("expected");
    expect(classifyRestartFailure({...row,launchedMs:100,launchedEpochMs:1700000000100},mapping)).toBe("inconclusive");
    for(const extra of [{status:500},{status:200,bodyExact:false},{completedMs:2200,completedEpochMs:1700000002200},{launchedMs:90}]) expect(classifyRestartFailure({...row,...extra},mapping)).toBe("unexpected");
  });
});
