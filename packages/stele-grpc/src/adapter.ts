import { isIPv4 } from "node:net";
import type { SecureServerOptions } from "node:http2";
import {
  STELE_EXTENSION_API_VERSION,
  type SessionGrant,
  type TransportDefinition,
} from "stele-core";
import { defineTransport } from "stele-transport";
import pkg from "../package.json";
import { indexRoutes, type GrpcRoute } from "./method";
import { GrpcServer } from "./server";

export type GrpcOptions = {
  name: string;
  port: number;
  routes: readonly GrpcRoute[];
  authenticate:
    | "public"
    | ((credential: string, signal: AbortSignal) => Promise<SessionGrant>);
  hostname?: string;
  tls?: Pick<
    SecureServerOptions,
    "cert" | "key" | "ca" | "passphrase" | "rejectUnauthorized"
  >;
  onBound?(port: number): void;
  maxInFlight?: number;
  maxMessageBytes?: number;
  maxMetadataBytes?: number;
  timeoutMs?: number;
  streamTimeoutMs?: number;
  maxQueuedMessages?: number;
  maxQueuedBytes?: number;
};

function configure(options: GrpcOptions) {
  const {
    port,
    hostname = "127.0.0.1",
    authenticate,
    onBound,
    maxInFlight = 64,
    maxMessageBytes = 65_536,
    maxMetadataBytes = 8_192,
    timeoutMs = 5_000,
    streamTimeoutMs = options.timeoutMs ?? 60_000,
    maxQueuedMessages = 32,
    maxQueuedBytes = 256 * 1024,
  } = options;
  const limits = {
    maxInFlight,
    maxMessageBytes,
    maxMetadataBytes,
    timeoutMs,
    streamTimeoutMs,
    maxQueuedMessages,
    maxQueuedBytes,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (
      !Number.isSafeInteger(value) ||
      value < 1 ||
      ((name === "timeoutMs" || name === "streamTimeoutMs") &&
        value > 0x7fff_ffff) ||
      (name === "maxMessageBytes" && value > 0xffff_ffff)
    )
      throw new RangeError(`Invalid gRPC ${name}`);
  }
  if (typeof hostname !== "string" || !hostname || hostname.trim() !== hostname)
    throw new TypeError("Invalid gRPC hostname");
  const loopback =
    hostname === "::1" || (isIPv4(hostname) && hostname.startsWith("127."));
  const tls = options.tls === undefined ? undefined : { ...options.tls };
  if (
    (!loopback && !tls) ||
    (tls && (!tls.cert || !tls.key || tls.rejectUnauthorized === false))
  )
    throw new TypeError("Expected gRPC server TLS credentials");
  if (authenticate !== "public" && typeof authenticate !== "function")
    throw new TypeError("Invalid gRPC authentication");
  if (onBound !== undefined && typeof onBound !== "function")
    throw new TypeError("Invalid gRPC binding callback");
  return {
    ...limits,
    port,
    hostname,
    authenticate,
    onBound,
    tls,
    routes: indexRoutes(options.routes),
  };
}

export type Settings = ReturnType<typeof configure>;

export function grpc(options: GrpcOptions): TransportDefinition {
  const snapshot = { ...options };
  const settings = configure(snapshot);
  return defineTransport({
    name: snapshot.name,
    endpoint: { kind: "listener", port: settings.port },
    operations: Array.from(settings.routes.values(), (route) => route.binding),
    maxInFlight: settings.maxInFlight,
    manifest: {
      name: pkg.name,
      version: pkg.version,
      coreRange: pkg.peerDependencies["stele-core"],
      apiVersion: STELE_EXTENSION_API_VERSION,
    },
    create: (host) => new GrpcServer(host, settings),
  });
}
