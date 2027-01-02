import {
  OperationError,
  STELE_EXTENSION_API_VERSION,
  type OperationBinding,
  type TransportDefinition,
  type TransportHost,
} from "stele-core";
import pkg from "../package.json";

export function local(
  operations: readonly OperationBinding[],
  maxInFlight: number | undefined,
) {
  // Withdrawal stops new calls. Ownership lasts until Core has drained the
  // dispatcher and its operation scopes, even if a stop() attempt times out.
  let owner: symbol | undefined;
  let active: TransportHost | undefined;
  const transport = Object.freeze<TransportDefinition>({
    name: "cqrs",
    manifest: Object.freeze({
      name: pkg.name,
      version: pkg.version,
      coreRange: pkg.peerDependencies["stele-core"],
      apiVersion: STELE_EXTENSION_API_VERSION,
    }),
    endpoint: Object.freeze({ kind: "local" }),
    operations: Object.freeze(operations),
    ...(maxInFlight !== undefined && { maxInFlight }),
    create(host) {
      const generation = Symbol("cqrs");
      return {
        async open() {
          if (owner !== undefined)
            throw new Error("CQRS catalogue already in use");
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
  function host(): TransportHost {
    if (!active?.accepting?.()) throw new OperationError("unavailable");
    return active;
  }
  return { transport, host };
}
