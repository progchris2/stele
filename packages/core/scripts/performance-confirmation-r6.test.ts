import { describe,it,expect } from "vitest";
import { BoundedFIFO, validQueueProof, type Row } from "./performance-confirmation-scheduler-r6";
import { config,validateConfig,phaseGates } from "./performance-confirmation-metrics-r6";
import { fullBodyRequest } from "./load-driver-calibration-request";
const rows=(n:number):Row[]=>Array.from({length:n},(_,i)=>({requestId:String(i),phase:"nominal",scheduledMs:i*2.5}));
describe("R6 actual bounded FIFO preregistration",()=>{
 it("replays actual FIFO with owned slots, immutable offers and finite tail",()=>{
  let now=0;const offered=rows(100),launched:Row[]=[];const s=new BoundedFIFO(offered,r=>{r.launchedMs=now;launched.push(r);},()=>now);
  s.tick();now=162.5;s.tick();expect(s.active.size).toBe(8);expect(s.queue.length).toBe(58);
  const first=launched[0]!;first.completedMs=now;s.complete(first);expect(launched.at(-1)!.scheduledMs).toBe(20);
  now=250;s.tick();s.markCut();expect(s.maxQueue).toBe(64);expect(offered.filter(r=>r.drop).length).toBeGreaterThan(0);
  while(s.active.size){const r=[...s.active][0]!;r.completedMs=now;s.complete(r);}
  expect(s.proof().conserved).toBe(true);expect(s.proof().remaining).toBe(0);expect(s.proof().active).toBe(0);
  expect(Object.getOwnPropertyDescriptor(first,"scheduledMs")!.writable).toBe(false);
 });
 it("retains due offers beyond half-open end and expires from scheduled time",()=>{
  let now=3000;const r=rows(2),s=new BoundedFIFO(r,()=>{throw Error("expired dispatched");},()=>now);s.tick();expect(s.proof().expired).toBe(2);expect(s.proof().conserved).toBe(true);
 });
 it("rejects missing or invalid queue proof",()=>{expect(validQueueProof(undefined)).toBe(false);expect(validQueueProof({conserved:true,maxQueue:65,maxActive:8,remaining:0,queued:0,active:0,cut:{}})).toBe(false);});
 it("rejects altered config and charges all-offered drops and scheduled latency",()=>{
  expect(()=>validateConfig({...config,queueCap:65})).toThrow();
  const r=rows(1);Object.assign(r[0]!,{validatedSuccess:true,completedMs:25,latencyMs:25,latenessMs:15});
  expect(phaseGates("nominal",r,0).find(g=>g.name==="nominal.p95Ms")!.status).toBe("fail");
  r.push({...rows(1)[0]!,drop:"capOverflow",latenessMs:150});expect(phaseGates("nominal",r,0).filter(g=>g.status==="fail").length).toBeGreaterThan(2);
 });
 it("fails missing and bad bodies and never accepts a full body after deadline",async()=>{
  for(const body of [null,"bad","x".repeat(1024)]) {
   let now=0;const fake=Object.assign(async()=>{now=body?.length===1024?2001:1;return new Response(body);},{preconnect:fetch.preconnect});
   const result=await fullBodyRequest("http://fixture",new AbortController(),2000,()=>now,1024,fake);
   expect(result.validatedSuccess).toBe(false);expect(result.bytes).toBe(body?.length??0);
  }
 });
});
