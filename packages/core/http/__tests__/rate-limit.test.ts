import { describe, it, expect } from "vitest";
import { RateLimiter } from "../rate-limit";

describe("RateLimiter", () => {
  const rule = { limit: 2, windowMs: 2000 };
  const forwarded = (chain: string) =>
    new Headers({ "X-Forwarded-For": chain });

  it("expires in insertion order, refuses saturation without evicting live quotas", async () => {
    let now = 0;
    const limiter = new RateLimiter({ ...rule, maxClients: 2 }, () => now);
    const consume = (id: number) =>
      limiter.retryAfter("192.0.2." + id, new Headers());
    expect(await consume(1)).toBe(0);
    now = 990;
    expect(await consume(2)).toBe(0);
    expect(await consume(3)).toBe(2);
    expect(await consume(1)).toBe(0);
    now = 1999;
    expect(await consume(1)).toBe(1);
    now = 2000;
    expect(await consume(3)).toBe(0);
    expect(await consume(1)).toBe(1);
    now = 2990;
    expect(await consume(1)).toBe(0);
  });

  it("only walks forwarded hops from explicitly trusted peers", async () => {
    const clients: string[] = [];
    const limiter = new RateLimiter({
      ...rule,
      trustedProxies: ["127.0.0.1", "::1"],
      store: {
        async consume(client, options) {
          expect(options).toEqual(rule);
          clients.push(client);
          return 0;
        },
      },
    });
    await limiter.retryAfter("192.0.2.1", forwarded("192.0.2.2"));
    await limiter.retryAfter(
      "::ffff:127.0.0.1",
      forwarded("192.0.2.3, 192.0.2.4, ::1"),
    );
    await limiter.retryAfter("::1", forwarded("192.0.2.3, invalid"));
    await limiter.retryAfter(undefined, forwarded("192.0.2.5"));
    expect(clients).toEqual(["192.0.2.1", "192.0.2.4", "::1", "unknown"]);
  });

  it("rejects invalid limits, proxies and store results", async () => {
    for (const invalid of [
      { limit: 0 },
      { windowMs: NaN },
      { maxClients: -1 },
      { trustedProxies: ["*"] },
    ]) {
      expect(() => new RateLimiter({ ...rule, ...invalid })).toThrow();
    }
    const limiter = new RateLimiter({ ...rule, store: { consume: () => NaN } });
    await expect(
      limiter.retryAfter("127.0.0.1", new Headers()),
    ).rejects.toThrow("Invalid rate limit");
  });
});
