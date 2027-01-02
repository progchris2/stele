import { deserialize, serialize } from "node:v8";
import type { Metrics, TransportMetrics } from "../services/metrics-registry";
import type { Injection } from "./injection";
import { runStream } from "./stream-dispatch";
import {
  getOperationSpec,
  OperationError,
  type OperationBinding,
  type OperationContext,
  type OperationErrorCode,
  type OperationMeta,
  type OperationPolicy,
  type OperationStream,
  type TransportDefinition,
} from "./transport-contract";

function prepare(binding: OperationBinding, graph: Injection) {
  const { parse, access, handler, stream } = getOperationSpec(binding);
  if (stream)
    return {
      stream,
      parse,
      policy:
        access === "public" ? undefined : graph.prepareOperation(access.open),
      message:
        access === "public"
          ? undefined
          : graph.prepareOperation(access.message),
      handler: graph.prepareOperation(handler),
    } as const;
  return {
    stream,
    parse,
    policy: access === "public" ? undefined : graph.prepareOperation(access),
    handler: graph.prepareOperation(handler),
  } as const;
}

type Prepared = ReturnType<typeof prepare>;
type Result = { value: unknown } | { code: OperationErrorCode };

function validId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function snapshotPrincipal(meta: OperationMeta) {
  const identity = Object.hasOwn(meta, "principal")
    ? meta.principal
    : undefined;
  if (identity === undefined) return undefined;
  if (
    !identity ||
    !Object.hasOwn(identity, "tenant") ||
    !Object.hasOwn(identity, "subject")
  )
    return null;
  const { tenant, subject } = identity;
  return validId(tenant) && validId(subject)
    ? Object.freeze({ tenant, subject })
    : null;
}

// A long Unix deadline can exceed the platform's signed 32-bit timer range.
function expireAt(deadline: number, controller: AbortController) {
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    const remaining = deadline - Date.now();
    if (remaining <= 0) controller.abort();
    else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
  }
  schedule();
  return () => clearTimeout(timer);
}

export class OperationDispatcher {
  private readonly operations = new Map<string, Prepared>();
  private readonly pending = new Set<Promise<void>>();
  private readonly drain = new AbortController();
  private readonly shutdown = new AbortController();
  private readonly metrics: TransportMetrics;
  readonly draining = this.drain.signal;

  constructor(
    private readonly definition: TransportDefinition,
    private readonly graph: Injection,
    metrics: Metrics,
  ) {
    for (const binding of definition.operations)
      this.operations.set(binding.name, prepare(binding, graph));
    this.metrics = metrics.registerTransport(definition.name);
  }

  withdraw(): void {
    this.drain.abort();
  }

  get sessionMetrics() {
    return this.metrics.sessions;
  }

  abort(reason: Error): void {
    this.withdraw();
    this.shutdown.abort(reason);
  }

  hasPendingWork(): boolean {
    return this.pending.size !== 0;
  }

  async settled(): Promise<void> {
    await Promise.all(this.pending);
  }

  dispatch(
    name: string,
    raw: unknown,
    meta: OperationMeta = {},
  ): Promise<unknown> {
    return this.admit(name, raw, meta, false);
  }

  async dispatchStream(
    name: string,
    io: OperationStream<unknown, unknown>,
    meta: OperationMeta = {},
  ): Promise<void> {
    await this.admit(name, io, meta, true);
  }

  private admit(
    name: string,
    raw: unknown,
    meta: OperationMeta,
    stream: boolean,
  ): Promise<unknown> {
    const started = performance.now();
    const refuse = (code: OperationErrorCode) => {
      this.metrics.observe(code, started);
      return Promise.reject(new OperationError(code));
    };
    if (this.draining.aborted) return refuse("unavailable");
    if (this.pending.size >= (this.definition.maxInFlight ?? 64))
      return refuse("overloaded");
    const operation = this.operations.get(name);
    if (!operation || operation.stream !== stream) return refuse("invalid");

    // Reserve before any user code runs. Cancellation ends the caller's wait,
    // but only the owner's cleanup can release the slot.
    const done = Promise.withResolvers<void>();
    this.pending.add(done.promise);
    this.metrics.active++;
    const caller = Promise.withResolvers<unknown>();
    const cancel = () => caller.reject(new OperationError("cancelled"));
    const finish = (result: Result) => {
      this.metrics.active--;
      this.metrics.observe("code" in result ? result.code : "success", started);
      this.pending.delete(done.promise);
      done.resolve();
      if ("code" in result) caller.reject(new OperationError(result.code));
      else caller.resolve(result.value);
    };
    this.execute(operation, name, raw, meta, cancel).then(finish, () =>
      finish({ code: "internal" }),
    );
    return caller.promise;
  }

  private async execute(
    operation: Prepared,
    name: string,
    raw: unknown,
    meta: OperationMeta,
    cancel: () => void,
  ): Promise<Result> {
    const { commandId, correlationId, deadlineMs, signal: source } = meta;
    if (
      (commandId !== undefined && !validId(commandId)) ||
      (correlationId !== undefined && !validId(correlationId)) ||
      (deadlineMs !== undefined && !Number.isSafeInteger(deadlineMs)) ||
      (source !== undefined && !(source instanceof AbortSignal))
    )
      return { code: "invalid" };

    const principal = snapshotPrincipal(meta);
    if (principal === null) return { code: "denied" };

    const expiry = new AbortController();
    const signals = [this.shutdown.signal, expiry.signal];
    if (source) signals.push(source);
    const signal = AbortSignal.any(signals);
    const clear =
      deadlineMs === undefined ? undefined : expireAt(deadlineMs, expiry);
    const cancelled = () => {
      if (deadlineMs !== undefined && deadlineMs <= Date.now()) expiry.abort();
      return signal.aborted;
    };
    const onAbort = () => {
      clear?.();
      cancel();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      if (cancelled()) return { code: "cancelled" };
      let input: unknown;
      if (!operation.stream) {
        try {
          // Snapshot synchronously, before parsing or yielding to the caller.
          // On Bun this also copies shared bytes that structuredClone aliases.
          input = await operation.parse(deserialize(serialize(raw)));
        } catch {
          return { code: "invalid" };
        }
      }
      if (cancelled()) return { code: "cancelled" };
      if (!principal && (operation.policy || commandId !== undefined))
        return { code: "denied" };

      const id = crypto.randomUUID();
      const ctx: OperationContext = Object.freeze({
        id,
        operation: name,
        transport: this.definition.name,
        correlationId: correlationId ?? id,
        ...(principal && { principal }),
        ...(commandId !== undefined && { commandId }),
        ...(deadlineMs !== undefined && { deadlineMs }),
        signal,
        draining: this.draining,
      });
      const scope = this.graph.operation();
      const result = await scope.run<Result>(async () => {
        if (operation.policy) {
          const policy: OperationPolicy<unknown> = await scope.get(
            operation.policy,
          );
          if (cancelled()) return { code: "cancelled" };
          try {
            if ((await policy.allows(input, ctx)) !== true)
              return { code: "denied" };
          } catch {
            return { code: "denied" };
          }
          if (cancelled()) return { code: "cancelled" };
        }
        if (operation.stream)
          return runStream(
            operation,
            raw as OperationStream<unknown, unknown>,
            scope,
            ctx,
            cancelled,
          );
        const handler = await scope.get(operation.handler);
        if (cancelled()) return { code: "cancelled" };
        try {
          return { value: await handler.handle(input, ctx) };
        } catch (error) {
          if (signal.aborted && Object.is(error, signal.reason))
            return { code: "cancelled" };
          throw error;
        }
      });
      return cancelled() ? { code: "cancelled" } : result;
    } finally {
      clear?.();
      signal.removeEventListener("abort", onAbort);
    }
  }
}
