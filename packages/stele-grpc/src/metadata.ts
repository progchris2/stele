import { Code } from "@connectrpc/connect";
import type { SessionGrant } from "stele-core";
import { fail } from "./status";

const units = {
  H: 3_600_000,
  M: 60_000,
  S: 1_000,
  m: 1,
  u: 0.001,
  n: 0.000001,
};

function timeout(value: string) {
  const match = /^(\d{1,8})([HMSmun])$/.exec(value);
  if (!match) fail(Code.InvalidArgument);
  return Math.ceil(Number(match[1]) * units[match[2] as keyof typeof units]);
}

const transportHeaders = new Set([
  "content-type",
  "content-length",
  "user-agent",
  "te",
  "host",
  "accept-encoding",
]);

// Node merges repeated fields, and can silently keep only the first credential.
// Read the unmerged HTTP/2 header block before constructing Fetch Headers.
export function metadata(raw: string[], limit: number, timeoutMs: number) {
  let bytes = 0;
  let credential: string | undefined;
  let commandId: string | undefined;
  let correlationId: string | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i]!.toLowerCase();
    const value = raw[i + 1]!;
    bytes += Buffer.byteLength(name) + Buffer.byteLength(value);
    if (bytes > limit) fail(Code.ResourceExhausted);
    if (name.startsWith(":") || transportHeaders.has(name)) continue;
    if (name.startsWith("grpc-") && name !== "grpc-timeout") continue;
    if (
      seen.has(name) ||
      !value.trim() ||
      value.includes(",") ||
      /[^\x20-\x7e]/.test(value)
    )
      fail(Code.InvalidArgument);
    seen.add(name);
    switch (name) {
      case "authorization":
        credential = value;
        break;
      case "x-command-id":
        commandId = value;
        break;
      case "x-correlation-id":
        correlationId = value;
        break;
      case "grpc-timeout":
        timeoutMs = Math.min(timeoutMs, timeout(value));
        break;
      default:
        fail(Code.InvalidArgument);
    }
  }
  return { credential, commandId, correlationId, timeoutMs };
}

export function snapshot(grant: SessionGrant): SessionGrant {
  if (
    !grant ||
    !Object.hasOwn(grant, "principal") ||
    !Object.hasOwn(grant, "expiresAtMs")
  )
    fail(Code.Unauthenticated);
  const { principal, expiresAtMs } = grant;
  if (
    !Number.isSafeInteger(expiresAtMs) ||
    expiresAtMs <= Date.now() ||
    !principal ||
    !Object.hasOwn(principal, "tenant") ||
    !Object.hasOwn(principal, "subject")
  )
    fail(Code.Unauthenticated);
  const { tenant, subject } = principal;
  if (
    typeof tenant !== "string" ||
    !tenant.trim() ||
    typeof subject !== "string" ||
    !subject.trim()
  )
    fail(Code.Unauthenticated);
  return { principal: Object.freeze({ tenant, subject }), expiresAtMs };
}
