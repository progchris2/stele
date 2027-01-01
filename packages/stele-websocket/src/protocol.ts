export type CallFrame = {
  v: 1;
  type: "call";
  id: string;
  operation: string;
  input: unknown;
  commandId?: string;
};

export type GroupFrame = {
  v: 1;
  type: "join" | "leave";
  id: string;
  group: string;
};

export type EventFrame<T = unknown> = {
  v: 1;
  type: "event";
  group: string;
  data: T;
};

const codes = [
  "invalid",
  "denied",
  "overloaded",
  "unavailable",
  "cancelled",
  "internal",
] as const;
export type ResultCode = (typeof codes)[number];
export type ResultFrame = { v: 1; type: "result"; id: string } & (
  { ok: true; value: unknown } | { ok: false; code: ResultCode }
);

export function isResultCode(value: unknown): value is ResultCode {
  return codes.some((code) => code === value);
}

const encoder = new TextEncoder();
export function isIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    value.trim().length > 0 &&
    value.isWellFormed() &&
    encoder.encode(value).byteLength <= 128
  );
}

const callKeys = new Set([
  "v",
  "type",
  "id",
  "operation",
  "input",
  "commandId",
]);

export function decodeRequest(text: string): CallFrame | GroupFrame {
  const frame: unknown = parseFrame(text);
  if (!frame || typeof frame !== "object" || Array.isArray(frame))
    throw new TypeError("Invalid call");
  const call = frame as Record<string, unknown>;
  if (call.type === "join" || call.type === "leave") {
    if (
      call.v !== 1 ||
      !isIdentifier(call.id) ||
      !isIdentifier(call.group) ||
      Object.keys(call).length !== 4
    )
      throw new TypeError("Invalid group action");
    return call as GroupFrame;
  }
  if (
    Object.keys(call).some((key) => !callKeys.has(key)) ||
    call.v !== 1 ||
    call.type !== "call" ||
    !isIdentifier(call.id) ||
    !isIdentifier(call.operation) ||
    !Object.hasOwn(call, "input") ||
    (Object.hasOwn(call, "commandId") && !isIdentifier(call.commandId))
  )
    throw new TypeError("Invalid call");
  return call as CallFrame;
}

export function decodeCall(text: string): CallFrame {
  const frame = decodeRequest(text);
  if (frame.type !== "call") throw new TypeError("Expected a call");
  return frame;
}

// Do not let JSON.stringify silently remove a missing value or turn NaN into null.
export function encodeFrame(
  frame: ResultFrame | EventFrame | CallFrame | GroupFrame,
): string {
  return JSON.stringify(frame, (_, value: unknown) => {
    if (
      value === undefined ||
      typeof value === "symbol" ||
      typeof value === "function" ||
      (typeof value === "number" && !Number.isFinite(value))
    )
      throw new TypeError("Invalid JSON result");
    return value;
  });
}

export { encodeFrame as encodeResult };

function parseFrame(text: unknown): unknown {
  if (typeof text !== "string") throw new TypeError("Expected text");
  return JSON.parse(text, (_, value: unknown) => {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new TypeError("Non-finite JSON number");
    return value;
  });
}

export function decodeResponse(
  text: unknown,
  maxBytes = 65_536,
): ResultFrame | EventFrame {
  if (
    typeof text === "string" &&
    (text.length > maxBytes || encoder.encode(text).byteLength > maxBytes)
  )
    throw new RangeError("WebSocket response exceeds maxResponseBytes");
  const raw = parseFrame(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new TypeError("Invalid response");
  const frame = raw as Record<string, unknown>;
  const size = Object.keys(frame).length;
  if (
    frame.v === 1 &&
    frame.type === "event" &&
    size === 4 &&
    isIdentifier(frame.group) &&
    Object.hasOwn(frame, "data")
  )
    return frame as EventFrame;
  if (
    frame.v === 1 &&
    frame.type === "result" &&
    size === 5 &&
    isIdentifier(frame.id) &&
    ((frame.ok === true && Object.hasOwn(frame, "value")) ||
      (frame.ok === false && isResultCode(frame.code)))
  )
    return frame as ResultFrame;
  throw new TypeError("Invalid response");
}
