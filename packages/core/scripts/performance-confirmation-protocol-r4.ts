import { config, type Arrival } from "./performance-confirmation-metrics-r4";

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
// No signal operation is possible until an acknowledged token is committed.
export class RestartProtocol {
  record: { token:string; receivedMs:number; acknowledgedMs:number; committedMs:number|null } | null = null;
  prepare(token:string) {
    if (!/^[0-9a-f]{64}$/.test(token) || this.record) throw new Error("Invalid/duplicate restart prepare");
    this.record={token,receivedMs:performance.now(),acknowledgedMs:performance.now(),committedMs:null};
    return { restartToken:token, acknowledged:true as const };
  }
  commit(token:string) {
    const r=this.record;
    if (!r || r.token!==token || r.committedMs!==null) throw new Error("Restart causal token/order mismatch");
    r.committedMs=performance.now();
    if (r.committedMs < r.acknowledgedMs || r.committedMs-r.receivedMs > config.protocol.maximumRequestToIssuanceMs) throw new Error("Restart handoff exceeded predeclared bound");
  }
}
