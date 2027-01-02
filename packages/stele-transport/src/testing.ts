import {
  OperationError,
  STELE_EXTENSION_API_VERSION,
  type OperationBinding,
  type OperationMeta,
  type OperationStream,
  type Principal,
  type StreamBinding,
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
export type StreamHarnessOptions<I, O> = Omit<
  HarnessOptions<I, O>,
  "operation"
> & {
  operation: StreamBinding<I, O>;
};
export type Call<I, O> = (input: I, options?: CallOptions) => Promise<O>;
export type Session<I, O> = { send: Call<I, O>; close(): Promise<void> };

function harness<I, O>(options: HarnessOptions<I, O>, stream = false) {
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
          const bindingStreams =
            "stream" in operation && operation.stream === true;
          if (bindingStreams !== stream)
            throw new TypeError("Stream bindings require a stream harness");
          if (bindingStreams && typeof host.dispatchStream !== "function")
            throw new TypeError("Stream harness requires host.dispatchStream");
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

  function metadata(meta: CallOptions): OperationMeta {
    const { commandId, correlationId, deadlineMs, signal } = meta;
    return {
      ...(identity !== undefined && { principal: identity }),
      ...(commandId !== undefined && { commandId }),
      ...(correlationId !== undefined && { correlationId }),
      ...(deadlineMs !== undefined && { deadlineMs }),
      ...(signal !== undefined && { signal }),
    };
  }

  const call: Call<I, O> = async (input, meta = {}) => {
    const host = active;
    if (!host) throw new OperationError("unavailable");
    const raw = await host.dispatch(operation.name, input, metadata(meta));
    return parseResponse.call(options, raw);
  };

  async function callStream(io: OperationStream<I, O>, meta: CallOptions = {}) {
    const host = active;
    if (!host?.dispatchStream) throw new OperationError("unavailable");
    await host.dispatchStream(
      operation.name,
      {
        get input() {
          return io.input;
        },
        async send(raw) {
          await io.send(parseResponse.call(options, raw));
        },
      },
      metadata(meta),
    );
  }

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
  return { definition, call, callStream, connect };
}

export function streamHarness<I, O>(options: StreamHarnessOptions<I, O>) {
  const { definition, callStream } = harness(options, true);
  return { definition, client: { call: callStream } };
}

export function unaryHarness<I, O>(options: HarnessOptions<I, O>) {
  const { definition, call } = harness(options);
  return { definition, client: { call } };
}

export function sessionHarness<I, O>(options: HarnessOptions<I, O>) {
  const { definition, connect } = harness(options);
  return { definition, client: { connect } };
}
