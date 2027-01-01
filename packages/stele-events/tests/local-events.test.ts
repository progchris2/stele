import { afterEach, beforeEach, expect, it } from "vitest";
import { event, LocalEvents } from "stele-events";

const message = event("message", (raw) => {
  if (typeof raw !== "string") throw new TypeError("Expected a string");
  return raw;
});
let events: LocalEvents;

beforeEach(async () => {
  events = new LocalEvents();
  await events.start();
});

afterEach(async () => {
  await events.stop();
});

it("awaits handlers in registration order", async () => {
  const gate = Promise.withResolvers<void>();
  const trace: string[] = [];
  events.subscribe(message, async () => {
    trace.push("A");
    await gate.promise;
  });
  events.subscribe(message, () => {
    trace.push("B");
  });
  events.subscribe(message, () => {
    trace.push("C");
  });

  let finished = false;
  const publication = events.publish(message, "first").then(() => {
    finished = true;
  });
  try {
    await Promise.resolve();
    expect(trace).toEqual(["A"]);
    expect(finished).toBe(false);
  } finally {
    gate.resolve();
    await publication;
  }
  expect(trace).toEqual(["A", "B", "C"]);
});

it("collects sync and async failures", async () => {
  const first = new Error("first");
  const second = new Error("second");
  let callsC = 0;
  events.subscribe(message, () => {
    throw first;
  });
  events.subscribe(message, () => Promise.reject(second));
  events.subscribe(message, () => {
    callsC++;
  });

  const error: unknown = await events
    .publish(message, "test")
    .catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(AggregateError);
  if (!(error instanceof AggregateError))
    throw new Error("Expected aggregated failures");
  expect(error.errors).toEqual([first, second]);
  expect(callsC).toBe(1);
});

it("snapshots handlers and values", async () => {
  const sample = event("sample", (raw) => raw as { nested: { count: number } });
  const caller = { nested: { count: 10 } };
  const gate = Promise.withResolvers<void>();
  const trace: string[] = [];
  const counts: number[] = [];
  events.subscribe(sample, async (value) => {
    trace.push("A");
    if (trace.length === 1) {
      removeB();
      removeB();
      events.subscribe(sample, () => {
        trace.push("C");
      });
    }
    await gate.promise;
    counts.push(value.nested.count);
    value.nested.count = 99;
  });
  const removeB = events.subscribe(sample, (value) => {
    trace.push("B");
    counts.push(value.nested.count);
  });

  const publication = events.publish(sample, caller);
  caller.nested.count = 11;
  gate.resolve();
  await publication;
  expect(trace).toEqual(["A", "B"]);
  expect(counts).toEqual([10, 10]);
  expect(caller.nested.count).toBe(11);
  await events.publish(sample, caller);
  expect(trace.slice(2)).toEqual(["A", "C"]);
});

it("keeps duplicate registrations independent", async () => {
  const seen: string[] = [];
  const handler = (value: string) => {
    seen.push(value);
  };
  const removeFirst = events.subscribe(message, handler);
  const removeSecond = events.subscribe(message, handler);
  await events.publish(message, "both");
  removeFirst();
  removeFirst();
  await events.publish(message, "one");
  removeSecond();
  await events.publish(message, "none");
  expect(seen).toEqual(["both", "both", "one"]);
});

it("uses contract identity and does not replay earlier publications", async () => {
  await events.publish(message, "before");
  const seen: string[] = [];
  events.subscribe(message, (value) => {
    seen.push(value);
  });
  await events.publish(event(message.name, message.parse), "other");
  await events.publish(message, "after");
  expect(seen).toEqual(["after"]);
});

it("allows another publication to finish during a pending handler", async () => {
  const gate = Promise.withResolvers<void>();
  const seen: string[] = [];
  events.subscribe(message, async (value) => {
    if (value === "first") await gate.promise;
    seen.push(value);
  });
  const first = events.publish(message, "first");
  try {
    await events.publish(message, "second");
    expect(seen).toEqual(["second"]);
  } finally {
    gate.resolve();
    await first;
  }
  expect(seen).toEqual(["second", "first"]);
});

it("defers registrations made by the parser until the next publication", async () => {
  const seen: string[] = [];
  const changing = event<string>("changing", (raw) => {
    if (raw === "first") {
      events.subscribe(changing, (value) => {
        seen.push("late:" + value);
      });
    }
    return String(raw);
  });
  events.subscribe(changing, (value) => {
    seen.push("existing:" + value);
  });
  await events.publish(changing, "first");
  expect(seen).toEqual(["existing:first"]);
  await events.publish(changing, "second");
  expect(seen).toEqual(["existing:first", "existing:second", "late:second"]);
});

it("parses once and delivers the parsed value to every handler", async () => {
  let parses = 0;
  const normalized = event("normalized", (raw) => {
    parses++;
    return String(raw) + "!";
  });
  const seen: string[] = [];
  for (let i = 0; i < 2; i++)
    events.subscribe(normalized, (value) => {
      seen.push(value);
    });
  await events.publish(normalized, "hello");
  expect(seen).toEqual(["hello!", "hello!"]);
  expect(parses).toBe(1);
});

it("rejects parser failures even without subscribers", async () => {
  const failure = new Error("Invalid reservation");
  const broken = event<string>("broken", () => {
    throw failure;
  });
  await expect(events.publish(broken, "bad")).rejects.toBe(failure);
});

it("rejects unsupported data before delivery, including with no subscribers", async () => {
  const unknownData = event("data", (raw) => raw);
  class BusinessObject {
    value = 5;
  }
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  let reads = 0;
  const accessor = {
    get field() {
      reads++;
      return 4;
    },
  };
  const shared = new SharedArrayBuffer(4);
  const invalid = [
    new BusinessObject(),
    cycle,
    accessor,
    shared,
    new Uint8Array(shared),
    new Date(),
    undefined,
    Infinity,
    NaN,
    1n,
    Symbol("data"),
    () => 1,
    { [Symbol("hidden")]: 1 },
    Object.defineProperty({}, "hidden", { value: 1 }),
    new Array(2),
    Object.assign([1], { label: "extra" }),
  ];
  for (const value of invalid) {
    await expect(events.publish(unknownData, { value })).rejects.toBeInstanceOf(
      TypeError,
    );
  }

  let deliveries = 0;
  const invalidResult = event<unknown>("parser-output", () => ({
    value: shared,
  }));
  events.subscribe(invalidResult, () => {
    deliveries++;
  });
  await expect(
    events.publish(invalidResult, "valid input"),
  ).rejects.toBeInstanceOf(TypeError);
  expect(deliveries).toBe(0);
  expect(reads).toBe(0);
});

it("rejects sparse arrays with numeric properties outside their length", async () => {
  const values = Object.assign(new Array(1), { "4294967295": 3 });
  await expect(
    events.publish(
      event("data", (raw) => raw),
      values,
    ),
  ).rejects.toBeInstanceOf(TypeError);
});

it("rejects shared memory even when its prototype has been removed", async () => {
  const memory = new SharedArrayBuffer(4);
  const hidden = Object.setPrototypeOf(memory, null);
  const unknownData = event("data", (raw) => raw);
  for (const value of [
    hidden,
    Object.setPrototypeOf(new Map([["memory", memory]]), null),
  ]) {
    await expect(events.publish(unknownData, { value })).rejects.toBeInstanceOf(
      TypeError,
    );
  }
});

it("accepts finite JSON values, shared subobjects and plain dictionaries", async () => {
  const unknownData = event("data", (raw) => raw);
  const child = { count: 3 };
  const dictionary = Object.assign(Object.create(null), { value: "ok" });
  const data = [null, true, 0, "a", child, child, dictionary];
  const seen: unknown[] = [];
  events.subscribe(unknownData, (value) => {
    seen.push(value);
  });
  await events.publish(unknownData, data);
  expect(seen).toEqual([
    [null, true, 0, "a", { count: 3 }, { count: 3 }, { value: "ok" }],
  ]);
});

it("requires a nonblank name and freezes the contract", () => {
  expect(() => event("", String)).toThrow(TypeError);
  expect(() => event("  ", String)).toThrow(TypeError);
  expect(Object.isFrozen(message)).toBe(true);
});

it("accepts work only while running and ignores old disposal handles after restart", async () => {
  const service = new LocalEvents();
  let calls = 0;
  const handler = () => {
    calls++;
  };
  expect(() => service.subscribe(message, handler)).toThrow();
  await expect(service.publish(message, "early")).rejects.toThrow();
  await service.start();
  const dispose = service.subscribe(message, handler);
  await service.stop();
  expect(() => service.subscribe(message, handler)).toThrow();
  await service.start();
  try {
    await service.publish(message, "before registering again");
    expect(calls).toBe(0);
    service.subscribe(message, handler);
    dispose();
    await service.publish(message, "new run");
    expect(calls).toBe(1);
  } finally {
    await service.stop();
  }
});

it("counts a publication before its parser can request shutdown", async () => {
  const gate = Promise.withResolvers<void>();
  let stopped = false;
  const closing = event("closing", (raw) => {
    void events.stop().then(() => {
      stopped = true;
    });
    return String(raw);
  });
  events.subscribe(closing, () => gate.promise);
  const publication = events.publish(closing, "accepted");
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stopped).toBe(false);
  } finally {
    gate.resolve();
    await publication;
    await events.stop();
  }
  expect(stopped).toBe(true);
});

it("waits for every accepted publication before restarting", async () => {
  const first = Promise.withResolvers<void>();
  const last = Promise.withResolvers<void>();
  let oldCalls = 0;
  events.subscribe(message, (value) => {
    oldCalls++;
    return value === "first" ? first.promise : last.promise;
  });
  const firstSend = events.publish(message, "first");
  const lastSend = events.publish(message, "last");
  const stop = events.stop();
  let restarted = false;
  const restart = events.start().then(() => {
    restarted = true;
  });
  try {
    first.resolve();
    await firstSend;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(restarted).toBe(false);
    expect(() => events.subscribe(message, () => {})).toThrow();
  } finally {
    last.resolve();
    await Promise.all([lastSend, stop, restart]);
  }
  await events.publish(message, "after restart");
  expect(oldCalls).toBe(2);
});
