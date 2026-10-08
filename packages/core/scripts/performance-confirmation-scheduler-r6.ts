import type { RequestRow } from "./performance-confirmation-protocol-r5";
export type Row = RequestRow & { observedMs?:number; queueWaitMs?:number; bytes?:number; category?:string; expired?:boolean };
export function validQueueProof(value:unknown):boolean {
  if(!value || typeof value!=="object") return false;
  const p=value as Record<string,unknown>;
  return p.conserved===true && typeof p.maxQueue==="number" && p.maxQueue>=0 && p.maxQueue<=64 && typeof p.maxActive==="number" && p.maxActive>=0 && p.maxActive<=8 && p.remaining===0 && p.queued===0 && p.active===0 && !!p.cut;
}
export class BoundedFIFO {
  readonly queue:Row[]=[]; readonly active=new Set<Row>(); next=0; maxQueue=0; maxActive=0;
  cut:unknown=null;
  constructor(readonly rows:Row[], readonly dispatch:(row:Row)=>void, readonly now:()=>number, readonly queueCap=64, readonly activeCap=8, readonly deadlineMs=2000) {
    for(const row of rows) Object.defineProperty(row,"scheduledMs",{writable:false});
  }
  private drop(row:Row, at:number, expired:boolean) { row.observedMs??=at; row.latenessMs=at-row.scheduledMs; row.drop="capOverflow"; row.expired=expired; row.category=expired?"scheduled-deadline":"queue-overflow"; }
  pump() {
    while(this.queue.length && this.active.size<this.activeCap) {
      const row=this.queue.shift()!, at=this.now();
      if(at>=row.scheduledMs+this.deadlineMs) this.drop(row,at,true);
      else { row.queueWaitMs=at-row.observedMs!; this.active.add(row); this.maxActive=Math.max(this.maxActive,this.active.size); this.dispatch(row); }
    }
  }
  tick() {
    this.pump();
    // Fixed inventory, bounded queue and finite due traversal: never manufacture arrivals after the half-open offer window.
    while(this.next<this.rows.length && this.rows[this.next]!.scheduledMs<=this.now()) {
      const row=this.rows[this.next++]!, at=this.now(); row.observedMs=at;
      if(at>=row.scheduledMs+this.deadlineMs) this.drop(row,at,true);
      else if(this.queue.length>=this.queueCap) this.drop(row,at,false);
      else {this.queue.push(row);this.maxQueue=Math.max(this.maxQueue,this.queue.length);this.pump();}
    }
    this.pump();
  }
  complete(row:Row) { if(!this.active.delete(row)) throw new Error("Completion without owned slot"); this.pump(); }
  markCut() { this.cut={offered:this.rows.length,observed:this.next,remaining:this.rows.length-this.next,queued:this.queue.length,active:this.active.size,drops:this.rows.filter(r=>r.drop).length,completed:this.rows.filter(r=>r.completedMs!==undefined).length}; }
  proof() { return {cut:this.cut,maxQueue:this.maxQueue,maxActive:this.maxActive,remaining:this.rows.length-this.next,queued:this.queue.length,active:this.active.size,expired:this.rows.filter(r=>r.expired || r.category==="deadline").length,conserved:this.rows.every(r=>!!r.drop !== (r.completedMs!==undefined)),queueWaiting:this.rows.filter(r=>r.queueWaitMs!==undefined).map(r=>r.queueWaitMs!)}; }
}
