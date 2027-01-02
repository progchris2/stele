import { deserialize, serialize } from "node:v8";
import type { OperationScope, RouteBinding } from "./injection";
import {
  OperationError,
  type OperationContext,
  type OperationErrorCode,
  type OperationPolicy,
  type OperationStream,
  type StreamHandler,
} from "./transport-contract";

type PreparedStream = {
  parse(raw: unknown): unknown;
  message: RouteBinding<OperationPolicy<unknown>> | undefined;
  handler: RouteBinding<StreamHandler<unknown, unknown>>;
};

function publicCode(error: unknown): OperationErrorCode {
  const code = error instanceof OperationError ? error.code : undefined;
  switch (code) {
    case "cancelled":
    case "denied":
    case "invalid":
    case "overloaded":
    case "unavailable":
      return code;
    default:
      return "internal";
  }
}

// Called inside scope.run, after the opening policy has accepted the RPC.
export async function runStream(
  operation: PreparedStream,
  io: OperationStream<unknown, unknown>,
  scope: OperationScope,
  ctx: OperationContext,
  cancelled: () => boolean,
): Promise<{ value: void } | { code: OperationErrorCode }> {
  const handler = await scope.get(operation.handler);
  if (cancelled()) return { code: "cancelled" };
  const source = io.input[Symbol.asyncIterator]();
  const pending = new Set<Promise<void>>();
  let failure: OperationErrorCode | undefined;
  let finished = false;
  let ended = false;
  let authorized = false;
  let reading = false;
  let writing = false;
  let closing: Promise<void> | undefined;

  function fail(code: OperationErrorCode) {
    // Keep the terminal result independent of the error exposed to the handler.
    return new OperationError((failure ??= code));
  }

  function check() {
    if (cancelled()) throw fail("cancelled");
    if (failure) throw new OperationError(failure);
    if (finished) throw fail("cancelled");
  }

  function close() {
    return (closing ??= Promise.resolve()
      .then(async () => {
        if (ended) return;
        // A generator can yield from finally. Resume cleanup without exposing
        // those values or interrupting the rest of finally with another return.
        let step = await source.return?.();
        while (step && !step.done) step = await source.next();
      })
      .catch(() => {
        failure = "internal";
      }));
  }

  // Wake the handler on cancellation even if the driver ignores it. The real
  // read/write promise, including validation and policy work, still owns a slot.
  function track<T>(start: () => Promise<T>): Promise<T> {
    if (finished) return Promise.reject(new OperationError("cancelled"));
    const work = start();
    const caller = Promise.withResolvers<T>();
    const abort = () => caller.reject(fail("cancelled"));
    ctx.signal.addEventListener("abort", abort, { once: true });
    if (ctx.signal.aborted) abort();
    const done = work
      .then(caller.resolve, () => {
        caller.reject(fail(cancelled() ? "cancelled" : "internal"));
      })
      .finally(() => {
        ctx.signal.removeEventListener("abort", abort);
        pending.delete(done);
      });
    pending.add(done);
    // Detached calls are joined below and their failures are terminal too.
    void caller.promise.catch(() => {});
    return caller.promise;
  }

  async function read(): Promise<IteratorResult<unknown>> {
    check();
    if (reading) throw fail("overloaded");
    if (ended || closing) return { done: true, value: undefined };
    reading = true;
    try {
      const item = await source.next();
      check();
      if (item.done) {
        ended = true;
        return { done: true, value: undefined };
      }
      let input: unknown;
      try {
        input = await operation.parse(deserialize(serialize(item.value)));
      } catch {
        throw fail("invalid");
      }
      check();
      if (operation.message) {
        const policy = await scope.get(operation.message);
        check();
        try {
          if ((await policy.allows(input, ctx)) !== true) throw fail("denied");
        } catch {
          throw fail("denied");
        }
        check();
      }
      authorized = true;
      return { done: false, value: input };
    } finally {
      reading = false;
    }
  }

  async function write(output: unknown) {
    check();
    // A client stream can legitimately produce a total after an empty input.
    if (!authorized && !ended) throw fail("denied");
    if (writing) throw fail("overloaded");
    writing = true;
    try {
      await io.send(deserialize(serialize(output)));
    } finally {
      writing = false;
    }
  }

  const input: AsyncIterableIterator<unknown> = {
    [Symbol.asyncIterator]() {
      return this;
    },
    next: () => track(read),
    async return() {
      await track(close);
      return { done: true, value: undefined };
    },
  };
  const abort = () => {
    void close();
  };
  ctx.signal.addEventListener("abort", abort, { once: true });
  try {
    check();
    await handler.handle(
      { input, send: (output) => track(() => write(output)) },
      ctx,
    );
  } catch (error) {
    if (ctx.signal.aborted && Object.is(error, ctx.signal.reason))
      fail("cancelled");
    else fail(publicCode(error));
  } finally {
    finished = true;
    ctx.signal.removeEventListener("abort", abort);
    await Promise.all([close(), ...pending]);
  }
  if (failure === "internal") throw new OperationError("internal");
  return failure ? { code: failure } : { value: undefined };
}
