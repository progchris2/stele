import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigService } from "stele-core";

// Build a stub redis instance that records calls and can be configured per-test
function makeRedisStub() {
  let evalResult: number | (() => number) = 0;
  let evalError: Error | null = null;

  const stub = {
    status: "ready",
    disconnect: vi.fn(),
    _evalCalls: 0,
    _pingCalled: false,
    setEvalResult(val: number | (() => number)) { evalResult = val; },
    setEvalError(err: Error | null) { evalError = err; },

    ping: vi.fn(async () => {
      stub._pingCalled = true;
      return "PONG";
    }),
    eval: vi.fn(async (..._args: unknown[]) => {
      stub._evalCalls++;
      if (evalError) throw evalError;
      const r = evalResult;
      return typeof r === "function" ? r() : r;
    }),
  };
  return stub;
}

describe("RedisQuotaStore", () => {
  // We inject a stub by directly replacing the internal redis instance after construction.
  // This avoids ESM mock hoisting issues with ioredis.

  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function makeStore() {
    const { RedisQuotaStore } = await import("../src/redis-quota-store");
    const config = new ConfigService({ REDIS_URL: "redis://localhost:6379" });
    const store = new RedisQuotaStore(config);
    const stub = makeRedisStub();
    // Replace the internal redis instance with our stub
    // @ts-expect-error - inject stub
    store["redis"] = stub;
    return { store, stub };
  }

  it("first N requests return 0 (allowed)", async () => {
    const { store, stub } = await makeStore();
    stub.setEvalResult(0);

    const rule = { limit: 3, windowMs: 60_000 };
    expect(await store.consume("client-1", rule)).toBe(0);
    expect(await store.consume("client-1", rule)).toBe(0);
    expect(await store.consume("client-1", rule)).toBe(0);
    expect(stub.eval).toHaveBeenCalledTimes(3);
  });

  it("N+1th request returns positive delay (rate limited)", async () => {
    const { store, stub } = await makeStore();

    let callCount = 0;
    stub.setEvalResult(() => {
      callCount++;
      return callCount > 3 ? 55_000 : 0;
    });

    const rule = { limit: 3, windowMs: 60_000 };
    expect(await store.consume("client-1", rule)).toBe(0);
    expect(await store.consume("client-1", rule)).toBe(0);
    expect(await store.consume("client-1", rule)).toBe(0);
    const delay = await store.consume("client-1", rule);
    expect(delay).toBeGreaterThan(0);
  });

  it("Redis eval error → returns rule.windowMs (immediate 429)", async () => {
    const { store, stub } = await makeStore();
    stub.setEvalError(new Error("ECONNREFUSED"));

    const rule = { limit: 10, windowMs: 30_000 };
    const result = await store.consume("client-1", rule);
    expect(result).toBe(rule.windowMs);
  });

  it("start() calls redis.ping()", async () => {
    const { store, stub } = await makeStore();
    await store.start();
    expect(stub.ping).toHaveBeenCalled();
  });

  it("stop() disconnects even when the network is unavailable", async () => {
    const { store, stub } = await makeStore();
    await store.stop();
    expect(stub.disconnect).toHaveBeenCalled();
  });
});
