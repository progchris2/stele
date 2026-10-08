import { describe, expect, it, vi } from "vitest";
import { plannedFailure, snapshotValid, RestartProtocol, type RequestRow, type RestartSnapshot } from "./performance-confirmation-protocol-r4";
import { config } from "./performance-confirmation-metrics-r4";
import prior from "./performance-confirmation-config-r3.json";
const row:RequestRow={requestId:"a",phase:"restart-fault",scheduledMs:90,launchedMs:99,completedMs:101,status:0,outcomeKind:"transport",validatedSuccess:false};
const snapshot:RestartSnapshot={token:"a".repeat(64),requestAnchorMs:100,pending:[{requestId:"a",scheduledMs:90,launchedMs:99}]};
describe("R4 driver-local declared fault protocol",()=>{
  it("retains every original numeric metric limit and continuous schedule",()=>{
    for(const [key,value] of Object.entries(prior)) if(typeof value==="number") expect(config[key as keyof typeof config]).toEqual(value);
    expect(config.phases).toEqual(prior.phases);expect(config.signals).toEqual(prior.signals);
    expect(config.protocol.maximumRequestToIssuanceMs).toBe(20);
  });
  it("accepts only correlated inflight or post-request non-timeout transport completions",()=>{
    expect(plannedFailure(row,snapshot)).toBe(true);
    expect(plannedFailure({...row,launchedMs:100,completedMs:100},snapshot)).toBe(true);
    expect(plannedFailure({...row,launchedMs:100.1,completedMs:101},snapshot)).toBe(true);
    expect(plannedFailure({...row,completedMs:2099.999},snapshot)).toBe(true);
  });
  it("never masks pre-request completed failures, deadline, timeout, HTTP or malformed/unknown identity outcomes",()=>{
    for(const change of [{completedMs:99.999},{completedMs:2100},{completedMs:2100.001},{status:500,outcomeKind:"http"},{status:503,outcomeKind:"http"},{status:200,bodyExact:false,outcomeKind:"http"},{status:200,bodyExact:true,generation:"unknown",outcomeKind:"http"},{outcomeKind:"timeout"},{completedMs:NaN},{launchedMs:102,completedMs:101},{requestId:"uncorrelated"},{scheduledMs:91}]) expect(plannedFailure({...row,...change} as RequestRow,snapshot)).toBe(false);
    expect(plannedFailure(row,null)).toBe(false);
  });
  it("requires the exact entire same-owner pending snapshot including raw schedule IDs",()=>{
    expect(snapshotValid(snapshot,[row])).toBe(true);
    for(const pending of [[],[...snapshot.pending,...snapshot.pending],[{requestId:"unknown",scheduledMs:90,launchedMs:99}],[{requestId:"a",scheduledMs:91,launchedMs:99}]]) expect(snapshotValid({...snapshot,pending},[row])).toBe(false);
    expect(snapshotValid(snapshot,[{...row,completedMs:99}])).toBe(false);
  });
  it("rejects missing/duplicate/mismatched causal acknowledgement and excessive handoff",()=>{
    const p=new RestartProtocol();expect(()=>p.commit(snapshot.token)).toThrow();
    expect(p.prepare(snapshot.token)).toEqual({restartToken:snapshot.token,acknowledged:true});
    expect(()=>p.commit("b".repeat(64))).toThrow();p.commit(snapshot.token);
    expect(()=>p.commit(snapshot.token)).toThrow();expect(()=>p.prepare(snapshot.token)).toThrow();
    const q=new RestartProtocol();q.prepare(snapshot.token);
    const spy=vi.spyOn(performance,"now").mockReturnValue(q.record!.receivedMs+20.001);
    try { expect(()=>q.commit(snapshot.token)).toThrow(); } finally { spy.mockRestore(); }
  });
});
