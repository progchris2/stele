import { isIPv4 } from "node:net";

export interface DatagramFrame {
  v: 1;
  type: "datagram";
  operation: string;
  input: unknown;
  proof?: string;
}

export function isLoopback(hostname: unknown): hostname is string {
  return (
    typeof hostname === "string" &&
    (hostname === "::1" || (isIPv4(hostname) && hostname.startsWith("127.")))
  );
}

const encoder = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function invalid(): never {
  // Syntax errors and user-defined objects can include credentials or input.
  throw new TypeError("Invalid UDP datagram");
}

function identifier(value: unknown, limit: number) {
  return (
    typeof value === "string" &&
    value.length <= limit &&
    value.trim().length > 0 &&
    value.isWellFormed() &&
    encoder.encode(value).byteLength <= limit
  );
}

function envelope(value: unknown): DatagramFrame {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const frame = value as Record<string, unknown>;
  const proof = Object.hasOwn(frame, "proof");
  if (
    Object.keys(frame).length !== (proof ? 5 : 4) ||
    !Object.hasOwn(frame, "v") ||
    frame.v !== 1 ||
    !Object.hasOwn(frame, "type") ||
    frame.type !== "datagram" ||
    !Object.hasOwn(frame, "operation") ||
    !identifier(frame.operation, 128) ||
    !Object.hasOwn(frame, "input") ||
    (proof && !identifier(frame.proof, 512))
  )
    invalid();
  return value as DatagramFrame;
}

function jsonValue(_key: string, value: unknown) {
  if (
    typeof value === "undefined" ||
    typeof value === "function" ||
    typeof value === "symbol" ||
    typeof value === "bigint" ||
    (typeof value === "number" &&
      (!Number.isFinite(value) || Object.is(value, -0)))
  )
    invalid();
  return value;
}

// Snapshot plain data before stringify can invoke toJSON or omit fields.
// Charge at least one byte per child, including repeated references, so a
// small graph cannot expand into an unbounded allocation before the size check.
function snapshot(frame: DatagramFrame, remaining: number): unknown {
  const ancestors = new Set<object>();
  function copy(value: unknown): unknown {
    if (typeof value === "string") remaining -= value.length + 1;
    if (remaining < 0) invalid();
    if (value === null || typeof value !== "object")
      return jsonValue("", value);
    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    if (
      ancestors.has(value) ||
      (array
        ? proto !== Array.prototype || value.length > remaining
        : proto !== Object.prototype && proto !== null)
    )
      invalid();
    ancestors.add(value);
    const keys = Reflect.ownKeys(value);
    if (array && keys.length !== value.length + 1) invalid();
    remaining -= array ? value.length : keys.length;
    if (remaining < 0) invalid();
    const result: Record<string, unknown> = array ? [] : Object.create(null);
    for (const [index, key] of keys.entries()) {
      if (array && key === "length") continue;
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (
        typeof key !== "string" ||
        !field?.enumerable ||
        !("value" in field) ||
        (array && key !== String(index))
      )
        invalid();
      if (!array) remaining -= key.length;
      result[key] = copy(field.value);
    }
    ancestors.delete(value);
    return result;
  }

  return copy(frame);
}

export function createProtocol({
  maxDatagramBytes = 1200,
}: { maxDatagramBytes?: number } = {}) {
  // Conservative UDP payload ceiling for both IPv4 and IPv6.
  if (
    !Number.isInteger(maxDatagramBytes) ||
    maxDatagramBytes < 1 ||
    maxDatagramBytes > 65_507
  )
    throw new RangeError("Invalid UDP datagram limit");

  return {
    maxDatagramBytes,
    encode(frame: DatagramFrame): Uint8Array {
      try {
        const text = JSON.stringify(
          envelope(snapshot(frame, maxDatagramBytes)),
        );
        if (text.length > maxDatagramBytes) invalid();
        const body = encoder.encode(text);
        if (body.byteLength > maxDatagramBytes) invalid();
        return body;
      } catch {
        invalid();
      }
    },
    decode(body: Uint8Array): DatagramFrame {
      if (!body.byteLength || body.byteLength > maxDatagramBytes) invalid();
      try {
        return envelope(JSON.parse(utf8.decode(body), jsonValue));
      } catch {
        invalid();
      }
    },
  };
}
