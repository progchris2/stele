export type AbortReason = "scheduled-deadline" | "tail-abort" | "explicit-abort";
export type RequestResult = {
  outcome: "success" | "invalid-body" | "http-status" | "deadline" | "tail-abort" | "aborted" | "transport" | "body-error";
  settledMs: number;
  bodyCompletedMs?: number;
  bodyComplete: boolean;
  validatedSuccess: boolean;
  status?: number;
  bytes: number;
  expectedBytes: number;
  validation: { statusOk: boolean | null; lengthExact: boolean | null; contentExact: boolean | null };
  handlerMs?: number;
  abortReason?: AbortReason;
  exception?: { stage: "fetch" | "body"; name: string; category: "fetch-exception" | "body-exception" };
};
export function abortRequest(controller: AbortController, reason: AbortReason) {
  controller.abort(reason);
}
function recordAbort(result: RequestResult, signal: AbortSignal) {
  result.abortReason = signal.reason === "scheduled-deadline" || signal.reason === "tail-abort" ? signal.reason : "explicit-abort";
  result.outcome = result.abortReason === "scheduled-deadline" ? "deadline" : result.abortReason === "tail-abort" ? "tail-abort" : "aborted";
}
function exceptionName(error: unknown) {
  // Never retain exception messages, URLs, headers or payloads, even from a synthetic fixture.
  const allowed = new Set(["Error", "TypeError", "AbortError", "TimeoutError", "NetworkError", "SyntaxError", "RangeError"]);
  return error instanceof Error && allowed.has(error.name) ? error.name : "OtherError";
}
export async function fullBodyRequest(url: string, controller: AbortController, deadlineAtMs: number, now: () => number, payloadBytes: number, transport: typeof fetch = fetch): Promise<RequestResult> {
  const result: RequestResult = { outcome: "transport", settledMs: 0, bodyComplete: false, validatedSuccess: false, bytes: 0, expectedBytes: payloadBytes, validation: { statusOk: null, lengthExact: null, contentExact: null } };
  const timer = setTimeout(() => abortRequest(controller, "scheduled-deadline"), Math.max(0, deadlineAtMs-now()));
  let stage: "fetch" | "body" = "fetch";
  let reader: { read(): Promise<{ done: true; value?: Uint8Array } | { done: false; value: Uint8Array }>; releaseLock(): void } | undefined;
  try {
    if (now() >= deadlineAtMs) abortRequest(controller, "scheduled-deadline");
    if (controller.signal.aborted) { recordAbort(result, controller.signal); return result; }
    const response = await transport(url, { signal: controller.signal });
    result.status = response.status; result.validation.statusOk = response.status === 200;
    const header = response.headers.get("x-control-handler-ms");
    const handlerMs = header === null || header.trim() === "" ? NaN : Number(header);
    if (Number.isFinite(handlerMs) && handlerMs >= 0 && handlerMs <= 60000) result.handlerMs = handlerMs;
    stage = "body";
    let contentExact = true;
    reader = response.body?.getReader();
    if (reader) {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        result.bytes = Math.min(Number.MAX_SAFE_INTEGER, result.bytes + chunk.value.byteLength);
        if (!chunk.value.every(byte => byte === 120)) contentExact = false;
      }
    }
    result.bodyComplete = true; result.bodyCompletedMs = now();
    result.validation.lengthExact = result.bytes === payloadBytes; result.validation.contentExact = contentExact;
    if (now() >= deadlineAtMs) abortRequest(controller, "scheduled-deadline");
    if (controller.signal.aborted) recordAbort(result, controller.signal);
    else if (!result.validation.statusOk) result.outcome = "http-status";
    else if (!result.validation.lengthExact || !contentExact) result.outcome = "invalid-body";
    else { result.outcome = "success"; result.validatedSuccess = true; }
  } catch (error) {
    result.exception = { stage, name: exceptionName(error), category: stage === "fetch" ? "fetch-exception" : "body-exception" };
    if (controller.signal.aborted) recordAbort(result, controller.signal);
    else result.outcome = stage === "fetch" ? "transport" : "body-error";
  } finally {
    reader?.releaseLock(); clearTimeout(timer); result.settledMs = now();
  }
  return result;
}
