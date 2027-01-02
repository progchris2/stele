import {
  OperationError,
  type OperationBinding,
  type OperationMeta,
  type SessionGrant,
  type TransportDefinition,
} from "stele-core";
import {
  bindingOf,
  outputParserOf,
  type Command,
  type Message,
  type Query,
} from "./contract";
import { local } from "./local";

export type ReadOptions = {
  credential?: string;
  correlationId?: string;
  signal?: AbortSignal;
  deadlineMs?: number;
  principal?: never;
};
export type WriteOptions = ReadOptions & { commandId?: string };

export interface CqrsBus {
  execute<I, O>(
    message: Command<I, O>,
    input: NoInfer<I>,
    options?: WriteOptions,
  ): Promise<O>;
  ask<I, O>(
    message: Query<I, O>,
    input: NoInfer<I>,
    options?: ReadOptions & { commandId?: never },
  ): Promise<O>;
}

type Resolver = (credential: string) => SessionGrant | undefined;

function validId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function snapshot(options: WriteOptions, kind: Message["kind"]): WriteOptions {
  const result: WriteOptions = Object.create(null);
  try {
    const prototype = Object.getPrototypeOf(options);
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError();
    for (const key of Reflect.ownKeys(options)) {
      // Do not invoke accessors, overlook symbols or drop hidden options.
      const value: unknown = Object.getOwnPropertyDescriptor(
        options,
        key,
      )?.value;
      switch (key) {
        case "commandId":
        case "correlationId":
        case "credential":
          if ((key === "commandId" && kind !== "command") || !validId(value))
            throw new TypeError();
          result[key] = value;
          break;
        case "deadlineMs":
          if (typeof value !== "number" || !Number.isSafeInteger(value))
            throw new TypeError();
          result.deadlineMs = value;
          break;
        case "signal":
          if (!(value instanceof AbortSignal)) throw new TypeError();
          // Check the native brand too, before passing the signal to Core.
          Reflect.get(AbortSignal.prototype, "aborted", value);
          result.signal = value;
          break;
        default:
          throw new TypeError();
      }
    }
  } catch {
    throw new OperationError("invalid");
  }
  return result;
}

function session(
  resolve: Resolver | undefined,
  credential: string,
): SessionGrant {
  try {
    const grant = resolve?.(credential);
    if (!grant || typeof grant !== "object" || Array.isArray(grant))
      throw new TypeError();
    if ("then" in grant && typeof grant.then === "function") {
      // Untyped async callbacks may have returned a rejected promise.
      void Promise.resolve(grant).catch(() => {});
      throw new TypeError();
    }
    if (
      !Object.hasOwn(grant, "principal") ||
      !Object.hasOwn(grant, "expiresAtMs")
    )
      throw new TypeError();
    const { principal, expiresAtMs } = grant;
    if (
      !Number.isSafeInteger(expiresAtMs) ||
      expiresAtMs <= Date.now() ||
      !principal ||
      typeof principal !== "object" ||
      Array.isArray(principal) ||
      !Object.hasOwn(principal, "tenant") ||
      !Object.hasOwn(principal, "subject")
    )
      throw new TypeError();
    const { tenant, subject } = principal;
    if (!validId(tenant) || !validId(subject)) throw new TypeError();
    return { principal: { tenant, subject }, expiresAtMs };
  } catch {
    throw new OperationError("denied");
  }
}

function metadata(
  options: WriteOptions,
  resolve: Resolver | undefined,
): OperationMeta {
  const { credential, ...meta } = options;
  if (credential === undefined) return meta;
  const { principal, expiresAtMs } = session(resolve, credential);
  return {
    ...meta,
    principal,
    deadlineMs: Math.min(meta.deadlineMs ?? expiresAtMs, expiresAtMs),
  };
}

export function cqrs({
  messages,
  resolveSession,
  maxInFlight,
}: {
  messages: readonly Message[];
  resolveSession?: Resolver;
  maxInFlight?: number;
}): {
  readonly transport: TransportDefinition;
  readonly bus: CqrsBus;
  binding<I, O>(message: Command<I, O> | Query<I, O>): OperationBinding<I, O>;
} {
  const entries = [...messages];
  const registered = new Set(entries);
  // Preserve duplicate entries for Core's catalogue checks.
  const { transport, host } = local(entries.map(bindingOf), maxInFlight);

  function binding<I, O>(message: Command<I, O> | Query<I, O>) {
    if (!registered.has(message)) throw new OperationError("invalid");
    return bindingOf(message);
  }

  async function dispatch<I, O>(
    kind: Message["kind"],
    message: Command<I, O> | Query<I, O>,
    input: I,
    options: WriteOptions = {},
  ): Promise<O> {
    const current = host();
    const operation = binding(message);
    if (message.kind !== kind) throw new OperationError("invalid");
    const meta = metadata(snapshot(options, kind), resolveSession);
    const raw = await current.dispatch(operation.name, input, meta);
    try {
      return outputParserOf(message)(raw);
    } catch {
      throw new OperationError("internal");
    }
  }

  const bus: CqrsBus = {
    execute: (message, input, options) =>
      dispatch("command", message, input, options),
    ask: (message, input, options) =>
      dispatch("query", message, input, options),
  };
  return { transport, bus, binding };
}
