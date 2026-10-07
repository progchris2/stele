import { describe, expect, it } from "vitest";
import { HttpErrorInterceptor } from "../http-error.interceptor";
import { getResponseWork, trackResponseWork, transferResponseWork } from "../response-work";
import { InMemoryLoggerAdapter, Logger } from "../../services/logger";

function gate() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function pending(work: Promise<void>) {
  let settled = false;
  void work.then(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(settled).toBe(false);
}

describe("response work", () => {
  it.each([false, true])("preserves multiple tasks through interceptor responses (bodyless=%s)", async (bodyless) => {
    const first = gate();
    const second = gate();
    const response = trackResponseWork(new Response(bodyless ? null : "body"), first.promise);
    const interceptor = new HttpErrorInterceptor(new Logger(new InMemoryLoggerAdapter()), () => "id");
    const clone = await interceptor.middleware(new Request("http://localhost/"), async () => response);
    trackResponseWork(clone, second.promise);
    const work = getResponseWork(response)!;
    expect(getResponseWork(clone)).toBe(work);
    expect(clone.headers.get("x-request-id")).toBe("id");
    first.resolve();
    await pending(work);
    second.reject(new Error("producer failed"));
    await work;
  });

  it("merges independently tracked tasks during transfer", async () => {
    const first = gate();
    const second = gate();
    const source = trackResponseWork(new Response(null), first.promise);
    const target = trackResponseWork(new Response(null), second.promise);
    transferResponseWork(source, target);
    const work = getResponseWork(target)!;
    first.resolve();
    await pending(work);
    second.resolve();
    await work;
  });

  it("finds registrations made through another response sharing the body", async () => {
    const first = gate();
    const second = gate();
    const source = trackResponseWork(new Response(new ReadableStream()), first.promise);
    const alias = new Response(source.body);
    trackResponseWork(alias, second.promise);
    first.resolve();
    await pending(getResponseWork(source)!);
    second.resolve();
    await getResponseWork(source);
  });
});
