import { createConnection, createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigService } from "stele-core";
import { RedisQuotaStore } from "stele-redis";

const redisUrl = process.env["STELE_TEST_REDIS_URL"];

describe.skipIf(!redisUrl)("RedisQuotaStore integration", () => {
  let store1: RedisQuotaStore;
  let store2: RedisQuotaStore;

  beforeAll(async () => {
    const config = new ConfigService({ REDIS_URL: redisUrl! });
    store1 = new RedisQuotaStore(config);
    store2 = new RedisQuotaStore(config);
    await store1.start();
    await store2.start();
  });

  afterAll(async () => {
    await store1.stop();
    await store2.stop();
  });

  it("expires the shared window", async () => {
    const client = crypto.randomUUID();
    const rule = { limit: 1, windowMs: 200 };
    expect(await store1.consume(client, rule)).toBe(0);
    expect(await store2.consume(client, rule)).toBeGreaterThan(0);
    await Bun.sleep(240);
    expect(await store2.consume(client, rule)).toBe(0);
  });

  it("fails closed within two seconds when the server stops responding", async () => {
    const target = new URL(redisUrl!);
    let stalled = false;
    const proxy = createServer((client) => {
      const upstream = createConnection(Number(target.port || 6379), target.hostname);
      client.on("data", (chunk) => { if (!stalled) upstream.write(chunk); });
      upstream.pipe(client);
      client.on("close", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
    });
    await new Promise<void>((resolve, reject) => {
      proxy.once("error", reject);
      proxy.listen(0, "127.0.0.1", resolve);
    });
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("Missing test proxy");
    const local = new URL(target);
    local.hostname = "127.0.0.1";
    local.port = String(address.port);
    const store = new RedisQuotaStore(new ConfigService({ REDIS_URL: local.href }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await store.start();
      stalled = true;
      const rule = { limit: 1, windowMs: 5000 };
      const result = await Promise.race([
        store.consume(crypto.randomUUID(), rule),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Redis outage deadline exceeded")), 2000);
        }),
      ]);
      expect(result).toBe(rule.windowMs);
    } finally {
      clearTimeout(timer);
      stalled = false;
      proxy.close();
      await store.stop();
    }
  });

  it("shared quota between two instances: second instance sees consumed slots", async () => {
    const rule = { limit: 5, windowMs: 10_000 };
    const client = `test-shared-${Date.now()}`;

    // Consume limit-1 slots from store1
    for (let i = 0; i < rule.limit - 1; i++) {
      const delay = await store1.consume(client, rule);
      expect(delay).toBe(0);
    }

    // Store2 sees those slots consumed; this last request still passes
    const delay = await store2.consume(client, rule);
    expect(delay).toBe(0);

    // The next request from store2 is now rate-limited
    const rateLimited = await store2.consume(client, rule);
    expect(rateLimited).toBeGreaterThan(0);
  });
});
