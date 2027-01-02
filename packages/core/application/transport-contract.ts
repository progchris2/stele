import { Service, type Component, type HttpContext } from "./components";
import type { ExtensionManifest } from "./extension";

export type Principal = Readonly<{ tenant: string; subject: string }>;

export type SessionGrant = Readonly<{
  principal: Principal;
  expiresAtMs: number;
}>;

export abstract class UpgradeHandshake extends Service {
  abstract accept(ctx: HttpContext): Promise<SessionGrant>;
}

export type UpgradeOptions = Readonly<{
  handshake: Component<UpgradeHandshake>;
  origins: readonly string[];
  allowMissingOrigin?: boolean;
}>;

export type OperationErrorCode =
  | "invalid"
  | "denied"
  | "overloaded"
  | "unavailable"
  | "cancelled"
  | "internal";

/** The only failure exposed to callers. Never attach the original cause. */
export class OperationError extends Error {
  constructor(readonly code: OperationErrorCode) {
    super(`Operation ${code}`);
    this.name = "OperationError";
    delete this.stack;
  }
}

export type OperationContext = Readonly<{
  id: string;
  transport: string;
  operation: string;
  correlationId: string;
  principal?: Principal;
  commandId?: string;
  /** Absolute Unix time in milliseconds. */
  deadlineMs?: number;
  signal: AbortSignal;
  draining: AbortSignal;
}>;

export type OperationMeta = Partial<
  Pick<
    OperationContext,
    "principal" | "commandId" | "correlationId" | "deadlineMs" | "signal"
  >
>;

export abstract class OperationHandler<I, O> extends Service {
  abstract handle(input: I, ctx: OperationContext): Promise<O>;
}

export interface OperationStream<I, O> {
  readonly input: AsyncIterable<I>;
  readonly send: (output: O) => Promise<void>;
}

export abstract class StreamHandler<I, O> extends Service {
  abstract handle(
    call: OperationStream<I, O>,
    ctx: OperationContext,
  ): Promise<void>;
}

export abstract class OperationPolicy<I> extends Service {
  abstract allows(input: I, ctx: OperationContext): Promise<boolean>;
}

export type Access<I> = "public" | Component<OperationPolicy<I>>;

// Methods are bivariant even in strict mode. Check the concrete components
// as function properties at declaration time, keeping method overrides valid.
type StreamPolicyComponent<I> = Component<
  OperationPolicy<I> & {
    allows: (input: I, ctx: OperationContext) => Promise<boolean>;
  }
>;

type StreamHandlerComponent<I, O> = Component<
  StreamHandler<NoInfer<I>, O> & {
    handle: (call: OperationStream<I, O>, ctx: OperationContext) => Promise<void>;
  }
>;

export type StreamAccess<I> =
  | "public"
  | Readonly<{
      open: StreamPolicyComponent<void>;
      message: StreamPolicyComponent<I>;
    }>;

declare const bindingTypes: unique symbol;
export interface OperationBinding<I = unknown, O = unknown> {
  readonly name: string;
  readonly [bindingTypes]: readonly [I, O];
}

export interface StreamBinding<
  I = unknown,
  O = unknown,
> extends OperationBinding<I, O> {
  readonly stream: true;
}

type OperationSpec<I, O> = {
  name: string;
  parse(raw: unknown): I;
  handler: Component<OperationHandler<I, O>>;
  access: Access<I>;
};

type StreamSpec<I, O> = {
  name: string;
  parse(raw: unknown): I;
  handler: StreamHandlerComponent<I, O>;
  access: StreamAccess<NoInfer<I>>;
};

// Each parser is stored with its own consumers. No single input type is
// safe to pass to every consumer in the registry.
type StoredStreamSpec = Omit<StreamSpec<never, unknown>, "parse"> & {
  stream: true;
  parse(raw: unknown): unknown;
};

// Only the original binding can recover its declaration inside Core. No
// callable or runtime symbol crosses the adapter/client boundary.
const specs = new WeakMap<
  OperationBinding,
  | Readonly<OperationSpec<unknown, unknown> & { stream: false }>
  | Readonly<StoredStreamSpec>
>();

export function operation<I, O>(
  spec: OperationSpec<I, O>,
): OperationBinding<I, O> {
  const { name, parse, handler, access } = spec;
  const binding = Object.freeze({ name }) as OperationBinding<I, O>;
  specs.set(
    binding,
    Object.freeze({
      stream: false,
      name,
      parse: typeof parse === "function" ? parse.bind(spec) : parse,
      handler,
      access,
    }),
  );
  return binding;
}

export function streamOperation<I, O>(
  spec: StreamSpec<I, O>,
): StreamBinding<I, O> {
  const { name, parse, handler, access } = spec;
  const binding = Object.freeze({ name, stream: true }) as StreamBinding<I, O>;
  specs.set(
    binding,
    Object.freeze({
      stream: true,
      name,
      parse: typeof parse === "function" ? parse.bind(spec) : parse,
      handler,
      access:
        access === "public"
          ? access
          : Object.freeze({
              open: access?.open,
              message: access?.message,
            }),
    }),
  );
  return binding;
}

/** @internal Used only while compiling the registry and dispatchers. */
export function getOperationSpec(binding: OperationBinding) {
  const spec = specs.get(binding);
  if (!spec)
    throw new TypeError(
      "Expected a binding created by operation() or streamOperation()",
    );
  return spec;
}

/** Per declared transport. Counters survive restarts, gauges track live work. */
export interface SessionMetrics {
  activeSessions: number;
  queuedMessages: number;
  queuedBytes: number;
  rejected: number;
  slowClosures: number;
  errors: number;
}

export interface TransportHost {
  readonly mode: "memory" | "network";
  readonly signal: AbortSignal;
  readonly draining: AbortSignal;
  /** True while this execution can admit operations. */
  accepting?(): boolean;
  readonly sessionMetrics?: SessionMetrics;
  /** Only the adapter may supply a principal, after authentication. */
  dispatch(
    operation: string,
    input: unknown,
    meta?: OperationMeta,
  ): Promise<unknown>;
  dispatchStream?(
    operation: string,
    io: OperationStream<unknown, unknown>,
    meta?: OperationMeta,
  ): Promise<void>;
  fatal(error: Error): void;
}

export interface Peer {
  /** Positive bytes written, -1 accepted under pressure, or 0 dropped. */
  send(frame: string): number;
  close(code: number): void;
  terminate(): void;
}

/**
 * All callbacks are synchronous. Start async work separately and track it
 * through TransportInstance.hasPendingWork() and close(). Core never awaits
 * a returned Promise, including during reservation and release.
 */
export interface UpgradeAdapter {
  /** Core pairs each true result with exactly one release, even if open never runs. */
  tryReserve(): boolean;
  releaseReservation(): void;
  open(peer: Peer, grant: SessionGrant): void;
  message(peer: Peer, frame: string | Uint8Array): void;
  drain(peer: Peer): void;
  close(peer: Peer, code: number): void;
}

export interface TransportInstance {
  readonly upgrade?: UpgradeAdapter;
  open(): Promise<void>;
  withdraw(): void;
  close(): Promise<void>;
  hasPendingWork(): boolean;
}

export interface TransportDefinition {
  readonly name: string;
  /** Maximum concurrent operations, including cleanup. Defaults to 64. */
  readonly maxInFlight?: number;
  readonly manifest: ExtensionManifest;
  readonly endpoint:
    | { kind: "local" }
    | { kind: "listener"; port: number }
    | { kind: "http"; path: string; upgrade?: UpgradeOptions };
  readonly operations: readonly OperationBinding[];
  create(host: TransportHost): TransportInstance;
}
