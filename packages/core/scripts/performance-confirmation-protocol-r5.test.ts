import { describe, it, expect } from "vitest";
import { RestartProtocol, validateIssuanceAck, plannedFailure, snapshotValid } from "./performance-confirmation-protocol-r5";
import * as r4 from "./performance-confirmation-protocol-r4";
import { OwnedChildren } from "./performance-confirmation-supervision-r5";
import { readFileSync } from "node:fs";
const token="a".repeat(64);
describe("R5 post-delivery issuance ACK",()=>{
  it("rejects premature, duplicate, wrong token and failed delivery",()=>{
    const p=new RestartProtocol(); expect(()=>p.issued(token,true)).toThrow();
    p.begin(token); expect(()=>p.begin(token)).toThrow();
    expect(()=>p.issued("b".repeat(64),true)).toThrow(); expect(()=>p.issued(token,false)).toThrow();
    expect(p.record?.issuedMs).toBeNull(); p.issued(token,true); expect(()=>p.issued(token,true)).toThrow();
  });
  it("requires ACK and enforces inclusive 20ms same-clock bound",()=>{
    const ack={kind:"issuance-ack",restartToken:token,delivered:true};
    expect(validateIssuanceAck(ack,token,100,120)).toEqual(ack);
    for(const [value,start,end] of [[null,100,101],[{...ack,restartToken:"wrong"},100,101],[{...ack,delivered:false},100,101],[ack,100,99],[ack,100,120.001],[ack,100,NaN]] as const)
      expect(()=>validateIssuanceAck(value,token,start,end)).toThrow();
  });
  it("actual child kill returns true before ACK, before exit wait completes",async()=>{
    const owner=new OwnedChildren();
    const child=owner.spawn("ack-test",[process.execPath,"-e","setInterval(()=>{},1000)"],process.cwd());
    const original=child.child.kill.bind(child.child); let delivered=false, ack=false, completed=false;
    child.child.kill=((signal:any)=>{const result=original(signal);delivered=result;return result;}) as typeof child.child.kill;
    try {
      const protocol=new RestartProtocol();protocol.begin(token);
      const stopping=owner.stop(child,"SIGTERM",event=>{
        expect(delivered).toBe(true);expect(event.delivered).toBe(true);expect(completed).toBe(false);expect(child.exit).toBeNull();
        protocol.issued(token,event.delivered);ack=true;
      });
      expect(ack).toBe(true);await stopping;completed=true;
    } finally {await owner.cleanup();}
  });
  it("never ACKs actual kill failure and retains bounded cleanup",async()=>{
    const owner=new OwnedChildren({termMs:5,killMs:1000,outputMs:100});
    const child=owner.spawn("kill-failure",[process.execPath,"-e","setInterval(()=>{},1000)"],process.cwd());
    const original=child.child.kill.bind(child.child);let ack=false;
    child.child.kill=((signal:any)=>signal==="SIGTERM"?false:original(signal)) as typeof child.child.kill;
    try {const result=await owner.stop(child,"SIGTERM",()=>{ack=true;});expect(ack).toBe(false);expect(result.errors).toContain("Signal SIGTERM not delivered");expect(result.reaped).toBe(true);} finally {await owner.cleanup();}
  });
  it("preserves R4 exact eligibility and pending tuple implementation",()=>{
    expect(plannedFailure.toString()).toBe(r4.plannedFailure.toString());expect(snapshotValid.toString()).toBe(r4.snapshotValid.toString());
    const evidence=JSON.parse(readFileSync(new URL("../../../docs/evidence/perf-01-local-confirmation-2026-10-08-r4.json",import.meta.url),"utf8"));
    expect(evidence.gates.length).toBe(253);expect(evidence.gates.filter((g:any)=>g.status==="pass").length).toBe(251);expect(evidence.gates.filter((g:any)=>g.status==="inconclusive").length).toBe(2);
  });
});
