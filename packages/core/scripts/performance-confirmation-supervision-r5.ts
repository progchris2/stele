import { spawn, type ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";
import { config } from "./performance-confirmation-metrics-r5";
import { sampleEpoch, type SignalIssuance, type EpochSample } from "./performance-confirmation-clock-r5";

export async function bounded<T>(promise: Promise<T>, ms: number): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(value => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>(resolve => { timer = setTimeout(() => resolve({ timedOut: true }), ms); }),
    ]);
  } finally { clearTimeout(timer); }
}

// Consume continuously, retain only bounded bytes, and never await pipe close after
// the drain deadline. A descendant holding a writer cannot pin cleanup indefinitely.
export function captureOutput(stream: Readable, byteCap = config.supervision.outputByteCap) {
  const chunks: Buffer[] = [];
  let bytes = 0, retainedBytes = 0, closed = false, error: string | null = null;
  let complete!: () => void;
  const ended = new Promise<void>(resolve => { complete = resolve; });
  const onData = (chunk: Buffer | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    const retained = buffer.subarray(0, Math.max(0, byteCap - retainedBytes));
    if (retained.length) { chunks.push(Buffer.from(retained)); retainedBytes += retained.length; }
  };
  const onEnd = () => { closed = true; complete(); };
  const onError = (reason: Error) => { error = String(reason); onEnd(); };
  stream.on("data", onData); stream.on("end", onEnd); stream.on("close", onEnd); stream.on("error", onError);
  let draining: Promise<{ text: string; bytes: number; truncated: boolean; closed: boolean; timedOut: boolean; cancelled: boolean; error: string | null }> | undefined;
  return {
    finish(ms = config.supervision.outputDrainTimeoutMs) {
      draining ??= (async () => {
        const outcome = await bounded(ended, ms);
        if (outcome.timedOut) {
          // destroy() is synchronous; do not await a potentially stubborn close hook.
          try { stream.destroy(); } catch (reason) { error = String(reason); }
        }
        stream.off("data", onData); stream.off("end", onEnd); stream.off("close", onEnd);
        // Leave an error listener so asynchronous destruction cannot throw globally.
        return { text: Buffer.concat(chunks).toString(), bytes, truncated: bytes > retainedBytes, closed, timedOut: outcome.timedOut, cancelled: outcome.timedOut, error };
      })();
      return draining;
    },
  };
}

type Exit = { code: number | null; signal: NodeJS.Signals | null };
export type OwnedChild = {
  role: string; pid: number; child: ChildProcess;
  exited: Promise<Exit>; exit: Exit | null;
  stdout: ReturnType<typeof captureOutput>; stderr: ReturnType<typeof captureOutput>;
};
export type ChildReport = {
  role: string; pid: number; parentPid: number; ownership: "direct-parent-child-handle";
  exitCode: number | null; exitSignal: NodeJS.Signals | null; sigterm: number; sigint: number; sigkill: number; reaped: boolean;
  cleanupMs: number; errors: string[]; signalEvents: SignalIssuance[];
  stdout: string; stderr: string;
  streams: { stdout: Awaited<ReturnType<OwnedChild["stdout"]["finish"]>>; stderr: Awaited<ReturnType<OwnedChild["stderr"]["finish"]>> };
};

// Only objects created by this registry are accepted. Neither IPC nor cleanup
// accepts a PID, process-group ID, command, or reconstructed "ownership" record.
export class OwnedChildren {
  private readonly owned = new Set<OwnedChild>();
  private readonly stopping = new Map<OwnedChild, Promise<ChildReport>>();
  private closing = false;
  constructor(private readonly deadlines = { termMs: config.childDrainTimeoutMs, killMs: config.childKillReapTimeoutMs, outputMs: config.supervision.outputDrainTimeoutMs }, private readonly observeClock?: (sample: EpochSample) => void) {}
  spawn(role: string, argv: string[], cwd: string): OwnedChild {
    if (this.closing) throw new Error("Owned-child registry is closing");
    const [command, ...args] = argv;
    if (!command) throw new Error("Missing child executable");
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    if (!child.pid || !child.stdout || !child.stderr) throw new Error("Child failed to spawn");
    const record = { role, pid: child.pid, child, exit: null as Exit | null, stdout: captureOutput(child.stdout), stderr: captureOutput(child.stderr), exited: null as unknown as Promise<Exit> };
    record.exited = new Promise(resolve => {
      child.once("exit", (code, signal) => { record.exit = { code, signal }; resolve(record.exit); });
      child.once("error", () => {
        if (!record.exit) { record.exit = { code: null, signal: null }; resolve(record.exit); }
      });
    });
    this.owned.add(record);
    return record;
  }
  stop(record: OwnedChild, signal: "SIGTERM" | "SIGINT" = "SIGTERM", onIssued?: (event: SignalIssuance) => void): Promise<ChildReport> {
    if (!this.owned.has(record)) return Promise.reject(new Error("Refusing cleanup without this parent's owned child handle"));
    const existing = this.stopping.get(record);
    if (existing) return existing;
    const operation = (async (): Promise<ChildReport> => {
      const start = performance.now(), errors: string[] = [], signalEvents: SignalIssuance[] = [];
      let sigterm = 0, sigint = 0, sigkill = 0;
      const send = (value: "SIGTERM" | "SIGINT" | "SIGKILL") => {
        if (record.exit) return;
        if (value === "SIGTERM") sigterm++; else if (value === "SIGINT") sigint++; else sigkill++;
        const before = sampleEpoch();
        let delivered = false;
        try { delivered = record.child.kill(value); if (!delivered) errors.push(`Signal ${value} not delivered`); } catch (reason) { errors.push(String(reason)); }
        const after = sampleEpoch();
        signalEvents.push({ signal: value, before, after, delivered });
                this.observeClock?.(before); this.observeClock?.(after);
        if (value === signal && delivered) onIssued?.(signalEvents[signalEvents.length-1]!);
      };
      if (!record.exit) send(signal);
      let result = await bounded(record.exited, this.deadlines.termMs);
      if (result.timedOut) { send("SIGKILL"); result = await bounded(record.exited, this.deadlines.killMs); }
      if (result.timedOut) { errors.push("Owned child did not reap by kill deadline"); record.child.unref(); }
      const [stdout, stderr] = await Promise.all([record.stdout.finish(this.deadlines.outputMs), record.stderr.finish(this.deadlines.outputMs)]);
      return { role: record.role, pid: record.pid, parentPid: process.pid, ownership: "direct-parent-child-handle", exitCode: record.exit?.code ?? null, exitSignal: record.exit?.signal ?? null, sigterm, sigint, sigkill, reaped: !result.timedOut, cleanupMs: performance.now()-start, errors, signalEvents, stdout: stdout.text, stderr: stderr.text, streams: { stdout, stderr } };
    })();
    this.stopping.set(record, operation);
    return operation;
  }
  async cleanup() {
    this.closing = true;
    return Promise.all([...this.owned].map(record => this.stop(record)));
  }
}
