import Redis from "ioredis";
import { ConfigService, QuotaStore } from "stele-core";
import type { Inject, RateLimitRule } from "stele-core";

/**
 * Lua script for atomic INCR + PEXPIRE.
 * Returns 0 if the request is allowed, or remaining TTL in ms if rate-limited.
 */
const LUA_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
if count > tonumber(ARGV[1]) then
  return redis.call('PTTL', KEYS[1])
else
  return 0
end
`;

export class RedisQuotaStore extends QuotaStore {
  static readonly inject = [ConfigService] as const satisfies Inject<
    typeof RedisQuotaStore
  >;

  private readonly redis: Redis;

  constructor(config: ConfigService) {
    super();
    this.redis = new Redis(config.getOrThrow("REDIS_URL"), {
      lazyConnect: true,
      connectTimeout: 1500,
      commandTimeout: 750,
      socketTimeout: 1200,
      maxRetriesPerRequest: 0,
      autoResendUnfulfilledCommands: false,
    });
  }

  override async start(): Promise<void> {
    try {
      await this.redis.ping();
    } catch (error) {
      this.redis.disconnect();
      throw error;
    }
  }

  override async stop(): Promise<void> {
    // No requests remain after drain. QUIT itself can wait on a stalled socket.
    this.redis.disconnect();
  }

  async consume(client: string, rule: RateLimitRule): Promise<number> {
    if (this.redis.status !== "ready") return rule.windowMs;
    const key = `stele:quota:${client}:${rule.windowMs}`;
    try {
      const result = await this.redis.eval(
        LUA_SCRIPT,
        1,
        key,
        String(rule.limit),
        String(rule.windowMs),
        String(Date.now()),
      );
      const delay = typeof result === "number" ? result : Number(result);
      return delay;
    } catch {
      // On Redis error, return rule.windowMs to cause an immediate 429
      return rule.windowMs;
    }
  }
}
