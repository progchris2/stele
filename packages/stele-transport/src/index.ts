import type { TransportDefinition } from "stele-core";

function validName(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value === value.trim()
  );
}

type Endpoint = TransportDefinition["endpoint"];

function copyEndpoint(source: Endpoint): Endpoint {
  const { kind } = source;
  switch (kind) {
    case "local":
      return { kind };
    case "listener": {
      const { port } = source;
      if (Number.isInteger(port) && port >= 0 && port <= 65535)
        return { kind, port };
      break;
    }
    case "http": {
      const { path } = source;
      if (typeof path === "string" && path.startsWith("/"))
        return { kind, path };
    }
  }
  throw new TypeError("Invalid transport endpoint");
}

/** Copy the public declaration. Core checks binding provenance, compatibility and conflicts. */
export function defineTransport(
  definition: TransportDefinition,
): TransportDefinition {
  const { name, create, operations, endpoint, manifest, maxInFlight } =
    definition;
  if (
    !validName(name) ||
    typeof create !== "function" ||
    !Array.isArray(operations)
  )
    throw new TypeError("Invalid transport declaration");
  if (
    maxInFlight !== undefined &&
    (!Number.isSafeInteger(maxInFlight) || maxInFlight < 1)
  )
    throw new RangeError("Invalid transport maxInFlight");
  const { name: extension, version, coreRange, apiVersion } = manifest;
  if (
    !validName(extension) ||
    !validName(version) ||
    !validName(coreRange) ||
    (apiVersion !== undefined && !Number.isSafeInteger(apiVersion))
  )
    throw new TypeError("Invalid extension manifest");
  const bindings = [...operations];
  if (bindings.some((binding) => !validName(binding?.name)))
    throw new TypeError("Invalid transport operation");
  return Object.freeze({
    name,
    ...(maxInFlight !== undefined && { maxInFlight }),
    manifest: Object.freeze({
      name: extension,
      version,
      coreRange,
      ...(apiVersion !== undefined && { apiVersion }),
    }),
    endpoint: Object.freeze(copyEndpoint(endpoint)),
    operations: Object.freeze(bindings),
    create: create.bind(definition),
  });
}
