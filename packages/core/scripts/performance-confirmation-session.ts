import { join } from "node:path";
import { config } from "./performance-confirmation-metrics";
import { FrozenEpochClock, type SignalIssuance } from "./performance-confirmation-clock";
import { requireEnvironment, type Environment } from "./performance-confirmation-environment";
import { OwnedChildren, type ChildReport } from "./performance-confirmation-supervision";

export class ServerSession {
  private readonly clock = new FrozenEpochClock();
    private readonly owner = new OwnedChildren(undefined, sample => this.clock.observe(sample, true));
  private readonly servers: { generation: string; pid: number }[] = [];
  private readonly old;
  private restarting: Promise<ReturnType<ServerSession["metadata"]>> | null = null;
  private finishing: Promise<any[]> | null = null;
  private closing = false;
  private signalIssuance: SignalIssuance | null = null;
  private readonly clockTimer;
  readonly environmentBefore: Environment;
  constructor(readonly trial: number, readonly port: number, cwd: string, scriptsDir: string, expected?: Environment) {
    this.environmentBefore = requireEnvironment(undefined, expected);
    const contract = expected ? [JSON.stringify(expected)] : [];
    const generation = `trial-${trial}-old`;
    this.old = this.owner.spawn(generation, [process.execPath, join(scriptsDir,"performance-confirmation-server.ts"), String(port), generation, ...contract], cwd);
    this.clockTimer = setInterval(() => this.clock.capture(), config.clock.samplingMs);
    this.servers.push({ generation, pid: this.old.pid });
    this.spawnReplacement = () => {
      const replacement = `trial-${trial}-replacement`;
      this.clock.capture(true);
      const child = this.owner.spawn(replacement, [process.execPath, join(scriptsDir,"performance-confirmation-server.ts"), String(port), replacement, ...contract], cwd);
      this.servers.push({ generation: replacement, pid: child.pid });
    };
  }
  private readonly spawnReplacement: () => void;
  metadata() {
    return { trial: this.trial, port: this.port, parentPid: process.pid, ownership: "direct-parent-child-handle", generations: [...this.servers], signalIssuance: this.signalIssuance, parentClock: this.clock.report(), environmentBefore: this.environmentBefore };
  }
  restart() {
    if (this.closing) return Promise.reject(new Error("Server session is closing"));
    this.restarting ??= (async () => {
      const result = await this.owner.stop(this.old, config.signals[this.trial-1] as "SIGTERM" | "SIGINT");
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
