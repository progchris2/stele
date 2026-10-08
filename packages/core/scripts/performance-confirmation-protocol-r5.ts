import { config, type Arrival } from "./performance-confirmation-metrics-r5";

export type RequestRow = Arrival & { requestId: string; outcomeKind?: "http" | "transport" | "timeout" };
export type RestartSnapshot = { token: string; requestAnchorMs: number; pending: { requestId: string; scheduledMs: number; launchedMs: number }[] };
export function snapshotValid(snapshot: RestartSnapshot, rows: RequestRow[]): boolean {
  if (!snapshot.token || !Number.isFinite(snapshot.requestAnchorMs)) return false;
  const expected = rows.filter(r => r.launchedMs !== undefined && r.launchedMs <= snapshot.requestAnchorMs && (r.completedMs === undefined || r.completedMs >= snapshot.requestAnchorMs));
  return new Set(rows.map(r=>r.requestId)).size === rows.length && new Set(snapshot.pending.map(r=>r.requestId)).size === snapshot.pending.length &&
    expected.length === snapshot.pending.length && expected.every(r=>snapshot.pending.some(p=>p.requestId===r.requestId && p.scheduledMs===r.scheduledMs && p.launchedMs===r.launchedMs));
}
export function plannedFailure(row: RequestRow, snapshot: RestartSnapshot | null): boolean {
  if (!snapshot || row.validatedSuccess || row.status !== 0 || row.outcomeKind !== "transport" || row.drop ||
      !Number.isFinite(row.launchedMs) || !Number.isFinite(row.completedMs) || !Number.isFinite(row.scheduledMs)) return false;
  const start=snapshot.requestAnchorMs, launch=row.launchedMs!, end=row.completedMs!;
  if (end < start || end >= start+config.restartWindowMs || end < launch || launch < row.scheduledMs) return false;
  return launch >= start || snapshot.pending.some(p=>p.requestId===row.requestId && p.scheduledMs===row.scheduledMs && p.launchedMs===launch);
}
export type IssuanceAck = { kind: "issuance-ack"; restartToken: string; delivered: true };
export class RestartProtocol {
  record: {token:string; receivedMs:number; issuedMs:number|null; acknowledgedMs:number|null} | null = null;
  begin(token:string) {
    if (!/^[0-9a-f]{64}$/.test(token) || this.record) throw new Error("Invalid/duplicate restart token");
    this.record={token,receivedMs:performance.now(),issuedMs:null,acknowledgedMs:null};
  }
  issued(token:string, delivered:boolean): IssuanceAck {
    const r=this.record;
    if (!r || r.token!==token || r.issuedMs!==null || !delivered) throw new Error("Missing/premature/duplicate/wrong-token/failed-delivery issuance");
    r.issuedMs=performance.now(); r.acknowledgedMs=performance.now();
    return {kind:"issuance-ack",restartToken:token,delivered:true};
  }
}
export function validateIssuanceAck(value:any, token:string, requestMs:number, receiptMs:number): IssuanceAck {
  if (value?.kind!=="issuance-ack" || value.restartToken!==token || value.delivered!==true ||
      !Number.isFinite(requestMs) || !Number.isFinite(receiptMs) || receiptMs<requestMs || receiptMs-requestMs>config.protocol.maximumRequestToIssuanceMs)
    throw new Error("Invalid issuance ACK or request-to-ACK exceeded 20ms");
  return value;
}
