import type { OperationErrorCode } from "stele-core";
import {
  checkSize,
  lengthPrefixed,
  type TcpDecoder,
  type TcpFraming,
} from "./framing";

export type CallFrame = {
  v: 1;
  type: "call";
  id: string;
  operation: string;
  input: unknown;
  commandId?: string;
  deadlineMs?: number;
};

export type RequestFrame =
  | { v: 1; type: "hello"; credential?: string }
  | CallFrame
  | { v: 1; type: "cancel"; id: string };

export type ResultFrame = { v: 1; type: "result"; id: string } & (
  { ok: true; value: unknown } | { ok: false; code: OperationErrorCode }
);

export type ResponseFrame = { v: 1; type: "ready" } | ResultFrame;

const codes: Record<OperationErrorCode, true> = {
  invalid: true,
  denied: true,
  overloaded: true,
  unavailable: true,
  cancelled: true,
  internal: true,
};

const callKeys = new Set([
  "v",
  "type",
  "id",
  "operation",
  "input",
  "commandId",
  "deadlineMs",
]);
const encoder = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function identifier(value: unknown, limit = 128): value is string {
  return (
    typeof value === "string" &&
    value.length <= limit &&
    value.trim().length > 0 &&
    value.isWellFormed() &&
    encoder.encode(value).byteLength <= limit
  );
}

function envelope(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.hasOwn(value, "v") &&
    Object.hasOwn(value, "type") &&
    "v" in value &&
    value.v === 1
  );
}

function isRequest(frame: unknown): frame is RequestFrame {
  if (!envelope(frame)) return false;
  const keys = Object.keys(frame);
  switch (frame.type) {
    case "hello":
      return (
        keys.length === 2 ||
        (keys.length === 3 &&
          Object.hasOwn(frame, "credential") &&
          identifier(frame.credential, 1024))
      );
    case "cancel":
      return (
        keys.length === 3 && Object.hasOwn(frame, "id") && identifier(frame.id)
      );
    case "call":
      return (
        keys.every((key) => callKeys.has(key)) &&
        Object.hasOwn(frame, "id") &&
        identifier(frame.id) &&
        Object.hasOwn(frame, "operation") &&
        identifier(frame.operation) &&
        Object.hasOwn(frame, "input") &&
        (!Object.hasOwn(frame, "commandId") || identifier(frame.commandId)) &&
        (!Object.hasOwn(frame, "deadlineMs") ||
          (typeof frame.deadlineMs === "number" &&
            Number.isSafeInteger(frame.deadlineMs) &&
            frame.deadlineMs > 0))
      );
    default:
      return false;
  }
}

function isResponse(frame: unknown): frame is ResponseFrame {
  if (!envelope(frame)) return false;
  const size = Object.keys(frame).length;
  if (frame.type === "ready") return size === 2;
  return (
    frame.type === "result" &&
    size === 5 &&
    Object.hasOwn(frame, "id") &&
    identifier(frame.id) &&
    Object.hasOwn(frame, "ok") &&
    ((frame.ok === true && Object.hasOwn(frame, "value")) ||
      (frame.ok === false &&
        Object.hasOwn(frame, "code") &&
        typeof frame.code === "string" &&
        Object.hasOwn(codes, frame.code)))
  );
}

function jsonValue(_key: string, value: unknown) {
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol" ||
    typeof value === "bigint" ||
    (typeof value === "number" && !Number.isFinite(value))
  )
    throw new TypeError("Invalid TCP JSON value");
  return value;
}

// A stringify replacer runs after toJSON. Snapshot only plain JSON data first,
// and charge a lower bound as we expand shared subtrees, before allocating text.
function stringify(frame: unknown, remaining: number): string {
  const ancestors = new Set<object>();

  function copy(value: unknown): unknown {
    if (typeof value === "string") remaining -= value.length + 1;
    if (remaining < 0) throw new RangeError("Invalid TCP frame size");
    if (value === null || typeof value !== "object")
      return jsonValue("", value);

    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    if (
      ancestors.has(value) ||
      (array
        ? proto !== Array.prototype
        : proto !== Object.prototype && proto !== null)
    )
      throw new TypeError("Invalid TCP JSON object");
    ancestors.add(value);
    if (array && value.length > remaining)
      throw new RangeError("Invalid TCP frame size");
    const keys = Reflect.ownKeys(value);
    // Reserve at least one byte per child before descending into the first.
    remaining -= array ? value.length : keys.length;
    if (remaining < 0) throw new RangeError("Invalid TCP frame size");
    const result: Record<string, unknown> = array ? [] : Object.create(null);
    if (array && keys.length !== value.length + 1)
      throw new TypeError("Invalid TCP JSON array");
    for (const [index, key] of keys.entries()) {
      if (array && key === "length") continue;
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (
        typeof key !== "string" ||
        !field?.enumerable ||
        !("value" in field) ||
        (array && key !== String(index))
      )
        throw new TypeError("Invalid TCP JSON field");
      if (!array) remaining -= key.length;
      result[key] = copy(field.value);
    }
    ancestors.delete(value);
    return result;
  }

  return JSON.stringify(copy(frame));
}

function parse(body: Uint8Array): unknown {
  try {
    return JSON.parse(utf8.decode(body), jsonValue);
  } catch {
    // Syntax errors can include credentials or application payloads.
    throw new TypeError("Invalid TCP JSON body");
  }
}

function codec<T>(
  framing: TcpFraming,
  maxFrameBytes: number,
  valid: (frame: unknown) => frame is T,
) {
  return {
    encode(frame: T): Uint8Array {
      // Read envelope fields once, even when supplied as accessors.
      const snapshot = { ...frame };
      if (Array.isArray(frame) || !valid(snapshot))
        throw new TypeError("Invalid TCP envelope");
      const text = stringify(snapshot, maxFrameBytes);
      checkSize(text.length, maxFrameBytes);
      const body = encoder.encode(text);
      checkSize(body.byteLength, maxFrameBytes);
      return framing.encode(body);
    },

    decoder(): TcpDecoder<T> {
      const decoder = framing.decoder(maxFrameBytes);
      return {
        get pending() {
          return decoder.pending;
        },
        push(chunk, emit) {
          decoder.push(chunk, (body) => {
            checkSize(body.byteLength, maxFrameBytes);
            const frame = parse(body);
            if (!valid(frame)) throw new TypeError("Invalid TCP envelope");
            emit(frame);
          });
        },
        finish() {
          decoder.finish();
        },
      };
    },
  };
}

export function createProtocol({
  framing = lengthPrefixed,
  maxFrameBytes = 65_536,
}: { framing?: TcpFraming; maxFrameBytes?: number } = {}) {
  checkSize(maxFrameBytes);
  return {
    request: codec(framing, maxFrameBytes, isRequest),
    response: codec(framing, maxFrameBytes, isResponse),
  };
}
