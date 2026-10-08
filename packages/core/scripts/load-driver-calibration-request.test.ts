import { afterEach, expect, it, vi } from "vitest";
import { abortRequest, fullBodyRequest } from "./load-driver-calibration-request";
import { Scheduler } from "./load-driver-calibration-scheduler";
const url = "http://fixture/control";
const bytes = (length = 1024, value = 120) => new Uint8Array(length).fill(value);
const transportFor = (response: Response) => vi.fn(async () => response) as unknown as typeof fetch;
function partialBody(controller: AbortController, fail = false) {
  let sent = false;
  return new Response(new ReadableStream<Uint8Array>({
    start(stream) { controller.signal.addEventListener("abort", () => stream.error(new Error("fixture abort")), { once: true }); },
    pull(stream) {
      if (!sent) { sent = true; stream.enqueue(bytes(16)); }
      else if (fail) stream.error(new TypeError("sensitive fixture URL/token must not be retained"));
    },
  }), { headers: { "x-control-handler-ms": "2" } });
}
afterEach(() => vi.useRealTimers());
it("holds ownership past headers until full consumption and records actual body completion", async () => {
  vi.useFakeTimers(); let time = 10;
  let finish!: () => void;
  const response = new Response(new ReadableStream<Uint8Array>({ start(stream) {
    stream.enqueue(bytes()); finish = () => stream.close();
  } }));
  let completed = false;
  const pending = fullBodyRequest(url, new AbortController(), 2000, () => time, 1024, transportFor(response)).then(result => { completed = true; return result; });
  await vi.advanceTimersByTimeAsync(0);
  expect(completed).toBe(false); expect(vi.getTimerCount()).toBe(1);
  time = 30; finish(); const result = await pending;
  expect(result).toMatchObject({ outcome: "success", settledMs: 30, bodyCompletedMs: 30, bodyComplete: true, validatedSuccess: true, status: 200, bytes: 1024, expectedBytes: 1024, validation: { statusOk: true, lengthExact: true, contentExact: true } });
  expect(vi.getTimerCount()).toBe(0);
});
it("retains bounded fetch failure diagnostics without body completion or secret messages", async () => {
  vi.useFakeTimers();
  const transport = vi.fn(async () => { throw new TypeError("secret URL header token"); }) as unknown as typeof fetch;
  const result = await fullBodyRequest(url, new AbortController(), 2000, () => 5, 1024, transport);
  expect(result).toMatchObject({ outcome: "transport", settledMs: 5, bodyComplete: false, validatedSuccess: false, bytes: 0, exception: { stage: "fetch", name: "TypeError", category: "fetch-exception" } });
  expect(result.status).toBeUndefined(); expect(result.bodyCompletedMs).toBeUndefined();
  expect(JSON.stringify(result)).not.toMatch(/secret|URL|header|token/); expect(vi.getTimerCount()).toBe(0);
});
it("distinguishes a partial body-read exception from a fetch exception", async () => {
  vi.useFakeTimers(); const controller = new AbortController();
  const result = await fullBodyRequest(url, controller, 2000, () => 10, 1024, transportFor(partialBody(controller, true)));
  expect(result).toMatchObject({ outcome: "body-error", status: 200, bytes: 16, bodyComplete: false, validatedSuccess: false, validation: { statusOk: true, lengthExact: null, contentExact: null }, exception: { stage: "body", name: "TypeError", category: "body-exception" } });
  expect(result.bodyCompletedMs).toBeUndefined(); expect(JSON.stringify(result)).not.toContain("sensitive"); expect(vi.getTimerCount()).toBe(0);
});
it("enforces the arrival deadline during partial-body consumption", async () => {
  vi.useFakeTimers(); vi.setSystemTime(0); const controller = new AbortController();
  const pending = fullBodyRequest(url, controller, 20, () => Date.now(), 1024, transportFor(partialBody(controller)));
  await vi.advanceTimersByTimeAsync(20); const result = await pending;
  expect(result).toMatchObject({ outcome: "deadline", abortReason: "scheduled-deadline", settledMs: 20, status: 200, bytes: 16, bodyComplete: false, validatedSuccess: false, exception: { stage: "body" } });
  expect(result.bodyCompletedMs).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
});
it.each([
  ["tail-abort", "tail-abort"],
  ["explicit-abort", "aborted"],
] as const)("propagates %s independently of deadline during body cleanup", async (reason, outcome) => {
  vi.useFakeTimers(); const controller = new AbortController();
  const pending = fullBodyRequest(url, controller, 2000, () => 10, 1024, transportFor(partialBody(controller)));
  await vi.advanceTimersByTimeAsync(0); abortRequest(controller, reason);
  const result = await pending;
  expect(result).toMatchObject({ outcome, abortReason: reason, bytes: 16, bodyComplete: false, validatedSuccess: false });
  expect(result.bodyCompletedMs).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
});
it("labels untyped explicit aborts without inventing a scheduled deadline", async () => {
  vi.useFakeTimers(); const controller = new AbortController(); controller.abort();
  const transport = transportFor(new Response(bytes()));
  const result = await fullBodyRequest(url, controller, 2000, () => 0, 1024, transport);
  expect(result).toMatchObject({ outcome: "aborted", abortReason: "explicit-abort", bodyComplete: false });
  expect(transport).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
});
it("does not launch an expired offer and preserves the first abort reason", async () => {
  vi.useFakeTimers(); const transport = transportFor(new Response(bytes()));
  const result = await fullBodyRequest(url, new AbortController(), 20, () => 30, 1024, transport);
  expect(result).toMatchObject({ outcome: "deadline", abortReason: "scheduled-deadline", bodyComplete: false });
  expect(transport).not.toHaveBeenCalled();
  const controller = new AbortController(); abortRequest(controller, "tail-abort");
  expect((await fullBodyRequest(url, controller, 20, () => 30, 1024, transport)).outcome).toBe("tail-abort");
  expect(vi.getTimerCount()).toBe(0);
});
it.each([
  [1023, 120, false, true],
  [1024, 121, true, false],
  [1025, 121, false, false],
])("keeps complete invalid payload diagnostics separate (%i bytes, value %i)", async (length, value, lengthExact, contentExact) => {
  vi.useFakeTimers();
  const result = await fullBodyRequest(url, new AbortController(), 2000, () => 30, 1024, transportFor(new Response(bytes(length, value))));
  expect(result).toMatchObject({ outcome: "invalid-body", status: 200, bytes: length, bodyComplete: true, bodyCompletedMs: 30, validatedSuccess: false, validation: { statusOk: true, lengthExact, contentExact } });
  expect(vi.getTimerCount()).toBe(0);
});
it("distinguishes full-body wrong HTTP status from invalid payload", async () => {
  vi.useFakeTimers();
  const result = await fullBodyRequest(url, new AbortController(), 2000, () => 10, 1024, transportFor(new Response(bytes(), { status: 503 })));
  expect(result).toMatchObject({ outcome: "http-status", status: 503, bodyComplete: true, validatedSuccess: false, validation: { statusOk: false, lengthExact: true, contentExact: true } });
  expect(vi.getTimerCount()).toBe(0);
});
it("retains full-body completion that occurs after deadline without validating success", async () => {
  vi.useFakeTimers(); let time = 0;
  const transport = vi.fn(async () => { time = 30; return new Response(bytes()); }) as unknown as typeof fetch;
  const result = await fullBodyRequest(url, new AbortController(), 20, () => time, 1024, transport);
  expect(result).toMatchObject({ outcome: "deadline", abortReason: "scheduled-deadline", bodyComplete: true, bodyCompletedMs: 30, validatedSuccess: false });
  expect(vi.getTimerCount()).toBe(0);
});
it("propagates real partial-body cleanup to the scheduler without fabricating completion or losing counts", async () => {
  vi.useFakeTimers(); const controller = new AbortController();
  let pending!: Promise<void>;
  const scheduler = new Scheduler("bounded-fifo-open-loop",10,400,64,1,2000,row => {
    pending = fullBodyRequest(url,controller,2000,()=>10,1024,transportFor(partialBody(controller)))
      .then(result => scheduler.complete(row.id,result));
  });
  scheduler.tick(9); await vi.advanceTimersByTimeAsync(0);
  scheduler.cleanup(10); expect(scheduler.active.size).toBe(1);
  abortRequest(controller,"tail-abort"); await pending;
  expect(scheduler.rows[0]).toMatchObject({ outcome: "tail-abort", abortReason: "tail-abort", status: 200, bytes: 16, settledMs: 10, bodyComplete: false, validatedSuccess: false });
  expect(scheduler.rows[0]!.endToEndMs).toBeUndefined(); expect(scheduler.bodyMetrics().successfulBody.endToEnd.count).toBe(0);
  expect(scheduler.active.size).toBe(0); expect(scheduler.queue.length).toBe(0);
  expect(scheduler.counts().cutConservation).toBe(true); expect(scheduler.counts().finalConservation).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
it("reduces unrecognized exception names to a fixed category", async () => {
  vi.useFakeTimers(); const error = new Error("private payload"); error.name = "private-token";
  const transport = vi.fn(async () => { throw error; }) as unknown as typeof fetch;
  const result = await fullBodyRequest(url, new AbortController(), 2000, () => 0, 1024, transport);
  expect(result.exception).toEqual({ stage: "fetch", name: "OtherError", category: "fetch-exception" });
  expect(JSON.stringify(result)).not.toContain("private");
});
