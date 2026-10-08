import { RestartProtocol } from "./performance-confirmation-protocol-r5";
import { join } from "node:path";
import { config } from "./performance-confirmation-metrics-r6";
import { FrozenEpochClock, type SignalIssuance } from "./performance-confirmation-clock-r5";
import { requireEnvironment } from "./performance-confirmation-environment-r5";
import { OwnedChildren, type ChildReport } from "./performance-confirmation-supervision-r5";

export class ServerSession {
  readonly protocol = new RestartProtocol();
  private readonly clock = new FrozenEpochClock();
    private readonly owner = new OwnedChildren(undefined, sample => this.clock.observe(sample, true));
  private readonly servers: { generation: string; pid: number }[] = [];
  private readonly old;
  private restarting: Promise<ReturnType<ServerSession["metadata"]>> | null = null;
  private finishing: Promise<any[]> | null = null;
  private closing = false;
  private signalIssuance: SignalIssuance | null = null;
  private readonly clockTimer = setInterval(() => this.clock.capture(), config.clock.samplingMs);
  readonly environmentBefore = requireEnvironment();
  constructor(readonly trial: number, readonly port: number, cwd: string, scriptsDir: string) {
    const generation = `trial-${trial}-old`;
    this.old = this.owner.spawn(generation, [process.execPath, join(scriptsDir,"performance-confirmation-server-r5.ts"), String(port), generation], cwd);
    this.servers.push({ generation, pid: this.old.pid });
    this.spawnReplacement = () => {
      const replacement = `trial-${trial}-replacement`;
      this.clock.capture(true);
      const child = this.owner.spawn(replacement, [process.execPath, join(scriptsDir,"performance-confirmation-server-r5.ts"), String(port), replacement], cwd);
      this.servers.push({ generation: replacement, pid: child.pid });
    };
  }
  private readonly spawnReplacement: () => void;
  metadata() {
    return { trial: this.trial, port: this.port, parentPid: process.pid, ownership: "direct-parent-child-handle", generations: [...this.servers], signalIssuance: this.signalIssuance, restartProtocol:this.protocol.record, parentClock: this.clock.report(), environmentBefore: this.environmentBefore };
  }
  restart(token:string, acknowledge:(ack:unknown)=>void) {
    this.protocol.begin(token);
    if (this.closing) return Promise.reject(new Error("Server session is closing"));
    this.restarting ??= (async () => {
      const result = await this.owner.stop(this.old, config.signals[this.trial-1] as "SIGTERM" | "SIGINT", event => {
        this.signalIssuance=event;
        acknowledge(this.protocol.issued(token,event.delivered));
      });
      this.signalIssuance = result.signalEvents[0] ?? null;
            this.clock.capture(true);
      if (!this.closing) this.spawnReplacement();
      return this.metadata();
    })();
    return this.restarting;
  }
  finish() {
    this.closing = true;
    clearInterval(this.clockTimer);
        this.clock.capture(true);
        this.finishing ??= this.owner.cleanup().then(reports => reports.map((report: ChildReport) => {
      const lines = report.stdout.trim().split("\n").map(line => { try { return JSON.parse(line); } catch { return null; } });
      const started = lines.find(row => row?.started), final = lines.find(row => row?.stopped);
      return { ...report, generation: report.role, started, final };
    }));
    return this.finishing;
  }
}
