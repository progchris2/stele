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
  const frame: unknown = JSON.parse(text);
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
export function encodeResult(frame: ResultFrame | EventFrame): string {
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
