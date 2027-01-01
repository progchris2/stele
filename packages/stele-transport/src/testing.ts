import {
  OperationError,
  STELE_EXTENSION_API_VERSION,
  type OperationBinding,
  type OperationMeta,
  type Principal,
  type TransportHost,
} from "stele-core";
import pkg from "../package.json";
import { defineTransport } from "./index";

export type CallOptions = Omit<OperationMeta, "principal"> & {
  readonly principal?: never;
};
export type HarnessOptions<I, O> = {
  name: string;
  operation: OperationBinding<I, O>;
  parseResponse(raw: unknown): NoInfer<O>;
  principal?: Principal;
};
export type Call<I, O> = (input: I, options?: CallOptions) => Promise<O>;
export type Session<I, O> = { send: Call<I, O>; close(): Promise<void> };

function harness<I, O>(options: HarnessOptions<I, O>) {
  const { name, operation, parseResponse, principal } = options;
  const identity =
    principal === undefined
      ? undefined
      : Object.freeze({
          tenant: principal.tenant,
          subject: principal.subject,
        });
  // Keep ownership until close, even after withdrawal. Sessions hold only the
  // generation token, so a stale client cannot retain an old application.
  let owner: symbol | undefined;
  let active: TransportHost | undefined;
  const definition = defineTransport({
    name,
    manifest: {
      name: pkg.name,
      version: pkg.version,
      coreRange: pkg.peerDependencies["stele-core"],
      apiVersion: STELE_EXTENSION_API_VERSION,
    },
    endpoint: { kind: "local" },
    operations: [operation],
    create(host) {
      const generation = Symbol(name);
      return {
        async open() {
          if (owner !== undefined)
            throw new Error(`Harness "${name}" already in use`);
          owner = generation;
          active = host;
        },
        withdraw() {
          if (owner === generation) active = undefined;
        },
        async close() {
          if (owner !== generation) return;
          active = undefined;
          owner = undefined;
        },
        hasPendingWork: () => false,
      };
    },
  });

  const call: Call<I, O> = async (input, meta = {}) => {
    const host = active;
    if (!host) throw new OperationError("unavailable");
    const { commandId, correlationId, deadlineMs, signal } = meta;
    const raw = await host.dispatch(operation.name, input, {
      ...(identity !== undefined && { principal: identity }),
      ...(commandId !== undefined && { commandId }),
      ...(correlationId !== undefined && { correlationId }),
      ...(deadlineMs !== undefined && { deadlineMs }),
      ...(signal !== undefined && { signal }),
    });
    return parseResponse.call(options, raw);
  };

  function connect(): Session<I, O> {
    if (!active) throw new OperationError("unavailable");
    const generation = owner;
    let closed = false;
    return {
      async send(input, meta) {
        if (closed || generation !== owner)
          throw new OperationError("unavailable");
        return call(input, meta);
      },
      async close() {
        closed = true;
      },
    };
  }
  return { definition, call, connect };
}

export function unaryHarness<I, O>(options: HarnessOptions<I, O>) {
  const { definition, call } = harness(options);
  return { definition, client: { call } };
}

export function sessionHarness<I, O>(options: HarnessOptions<I, O>) {
  const { definition, connect } = harness(options);
  return { definition, client: { connect } };
}
