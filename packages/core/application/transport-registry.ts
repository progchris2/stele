import type { Router as HttpRouter } from "../router/router";
import { assertCoreCompatibility, type ExtensionManifest } from "./extension";
import { Injection } from "./injection";
import {
  getOperationSpec,
  OperationHandler,
  OperationPolicy,
  StreamHandler,
  UpgradeHandshake,
  type OperationBinding,
  type TransportDefinition,
  type UpgradeOptions,
} from "./transport-contract";

export interface TransportRegistry {
  readonly definitions: readonly TransportDefinition[];
  operation(transport: string, name: string): OperationBinding | undefined;
}

function assertName(name: string, kind: string) {
  if (typeof name !== "string" || !name || name !== name.trim())
    throw new TypeError(`Invalid ${kind} name`);
}

function snapshotManifest({
  name,
  version,
  coreRange,
  apiVersion,
}: ExtensionManifest) {
  assertName(name, "extension");
  if (typeof version !== "string" || !version.trim())
    throw new TypeError(`Invalid version for extension "${name}"`);
  const manifest = Object.freeze({
    name,
    version,
    coreRange,
    ...(apiVersion === undefined ? {} : { apiVersion }),
  });
  assertCoreCompatibility(manifest);
  return manifest;
}

function assertPolicy(policy: unknown, name: string) {
  if (
    typeof policy !== "function" ||
    !(policy.prototype instanceof OperationPolicy)
  )
    throw new TypeError(`Invalid access policy for operation "${name}"`);
  Injection.method(Object.create(policy.prototype), "allows");
}

function indexOperations(operations: readonly OperationBinding[]) {
  const index = new Map<string, OperationBinding>();
  for (const binding of operations) {
    const { name, parse, handler, access, stream } = getOperationSpec(binding);
    assertName(name, "operation");
    if (index.has(name)) throw new Error(`Duplicate operation "${name}"`);
    if (typeof parse !== "function")
      throw new TypeError(`Invalid parser for operation "${name}"`);
    if (
      typeof handler !== "function" ||
      !(
        handler.prototype instanceof (stream ? StreamHandler : OperationHandler)
      )
    )
      throw new TypeError(`Invalid handler for operation "${name}"`);
    Injection.method(Object.create(handler.prototype), "handle");
    if (access !== "public") {
      if (stream) {
        assertPolicy(access.open, name);
        assertPolicy(access.message, name);
      } else assertPolicy(access, name);
    }
    index.set(name, binding);
  }
  return index;
}

function reservationPath(path: string) {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    /[{}?#\s\\]|\/[:*]/.test(path) ||
    new URL(path, "http://localhost").pathname !== path
  )
    throw new TypeError("Expected a literal absolute HTTP path");
  // The HTTP router ignores empty segments, including a trailing slash.
  return "/" + path.split("/").filter(Boolean).join("/");
}

function snapshotUpgrade(options: UpgradeOptions): UpgradeOptions {
  const { handshake, origins, allowMissingOrigin } = options;
  if (
    typeof handshake !== "function" ||
    !(handshake.prototype instanceof UpgradeHandshake)
  )
    throw new TypeError("Invalid upgrade handshake");
  Injection.method(Object.create(handshake.prototype), "accept");
  if (
    !Array.isArray(origins) ||
    (allowMissingOrigin !== undefined &&
      typeof allowMissingOrigin !== "boolean")
  )
    throw new TypeError("Invalid upgrade origin policy");
  const copy = [...origins];
  for (const origin of copy) {
    if (
      typeof origin !== "string" ||
      !/^https?:\/\/[^*]+$/.test(origin) ||
      new URL(origin).origin !== origin
    )
      throw new TypeError("Expected an exact HTTP upgrade origin");
  }
  return Object.freeze({
    handshake,
    origins: Object.freeze(copy),
    ...(allowMissingOrigin !== undefined && { allowMissingOrigin }),
  });
}

export function compileTransports(
  defs: readonly TransportDefinition[],
  router: HttpRouter,
): TransportRegistry {
  const definitions: TransportDefinition[] = [];
  const index = new Map<string, Map<string, OperationBinding>>();
  const ports = new Set<number>();
  const paths = new Set<string>();

  for (const def of defs) {
    const { name, create, operations } = def;
    assertName(name, "transport");
    if (index.has(name)) throw new Error(`Duplicate transport "${name}"`);
    if (typeof create !== "function" || !Array.isArray(operations))
      throw new TypeError(`Invalid declaration for transport "${name}"`);
    const { maxInFlight = 64 } = def;
    if (!Number.isSafeInteger(maxInFlight) || maxInFlight < 1)
      throw new RangeError(`Invalid maxInFlight for transport "${name}"`);

    const manifest = snapshotManifest(def.manifest);
    const source = def.endpoint;
    const { kind } = source;
    let endpoint: TransportDefinition["endpoint"];
    switch (kind) {
      case "local":
        endpoint = { kind };
        break;
      case "listener": {
        const { port } = source;
        if (!Number.isInteger(port) || port < 0 || port > 65535)
          throw new RangeError(`Invalid port for transport "${name}"`);
        if (port !== 0 && ports.has(port))
          throw new Error(`Duplicate transport port ${port}`);
        ports.add(port);
        endpoint = { kind, port };
        break;
      }
      case "http": {
        const declaredPath = source.path;
        const path = reservationPath(declaredPath);
        if (
          paths.has(path) ||
          router.matches("GET", path) ||
          router.matches("HEAD", path)
        )
          throw new Error(`Conflicting HTTP path "${path}"`);
        // The listener admits only exact paths, unlike the HTTP router.
        const { upgrade } = source;
        if (upgrade !== undefined && declaredPath !== path)
          throw new TypeError(
            `Expected a canonical HTTP upgrade path "${path}"`,
          );
        paths.add(path);
        endpoint =
          upgrade === undefined
            ? { kind, path }
            : { kind, path, upgrade: snapshotUpgrade(upgrade) };
        break;
      }
      default:
        throw new TypeError(`Invalid endpoint for transport "${name}"`);
    }
    const bindings = Object.freeze([...operations]);
    index.set(name, indexOperations(bindings));
    definitions.push(
      Object.freeze({
        name,
        maxInFlight,
        manifest,
        endpoint: Object.freeze(endpoint),
        operations: bindings,
        create: create.bind(def),
      }),
    );
  }

  return Object.freeze({
    definitions: Object.freeze(definitions),
    operation: (transport: string, name: string) =>
      index.get(transport)?.get(name),
  });
}
