export class CleanupDeadline {
  readonly started = Date.now();
  readonly expires: number;
  readonly signal: AbortSignal;
  private readonly controller = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;

  constructor(readonly budgetMs: number) {
    this.expires = this.started + budgetMs;
    this.signal = this.controller.signal;
    this.timer = setTimeout(() => this.controller.abort(new Error("Global cleanup deadline exceeded")), budgetMs);
  }

  async run<T>(label: string, capMs: number, operation: (signal: AbortSignal) => T | Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    const remaining = Math.min(capMs, this.expires - Date.now());
    if (remaining <= 0) throw new Error(`Cleanup deadline: ${label}`);
    const phase = new AbortController();
    const signal = AbortSignal.any([this.signal, phase.signal]);
    let rejectAbort!: (error: unknown) => void;
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    const onAbort = () => rejectAbort(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => phase.abort(new Error(`Cleanup phase deadline: ${label}`)), remaining);
    try {
      return await Promise.race([Promise.resolve().then(() => {
        signal.throwIfAborted();
        return operation(signal);
      }), aborted]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  close() { clearTimeout(this.timer); }
}

export function validatedOwnedID(value: unknown, owner: string, image: string): string {
  const info = value as { Id?: string; Name?: string; Image?: string; Config?: { Labels?: Record<string, string> } } | undefined;
  if (!info || !/^[a-f0-9]{64}$/.test(info.Id ?? "") || info.Name !== `/${owner}` ||
      info.Image !== image || info.Config?.Labels?.["stele.life02.owner"] !== owner) {
    throw new Error("Refusing container recovery: exact name, ownership label, image or ID mismatch");
  }
  return info.Id!;
}

export function isMissingContainer(error: unknown) {
  return /docker inspect failed \(1\):.*(?:no such object|no such container)/is.test(String(error));
}

export async function recoverCreatedContainer(
  owner: string, image: string,
  inspectExactName: (name: string, signal: AbortSignal) => Promise<unknown>,
  signal: AbortSignal, retryMs = 50,
): Promise<string> {
  while (true) {
    signal.throwIfAborted();
    let info: unknown;
    try { info = await inspectExactName(owner, signal); }
    catch (error) {
      if (!isMissingContainer(error)) throw error;
      await Bun.sleep(retryMs);
      continue;
    }
    signal.throwIfAborted();
    return validatedOwnedID(info, owner, image);
  }
}

export async function guardedCleanup(
  deadline: CleanupDeadline,
  phases: readonly { name: string; capMs: number; run: (signal: AbortSignal) => unknown | Promise<unknown> }[],
): Promise<Record<string, string>> {
  const errors: Record<string, string> = {};
  for (const phase of phases) {
    try { await deadline.run(phase.name, phase.capMs, phase.run); }
    catch (error) { errors[phase.name] = String(error); }
  }
  return errors;
}
