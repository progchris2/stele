import { isIP } from "node:net";

export type RateLimitRule = Readonly<{ limit: number; windowMs: number }>;

/** Atomically consume one request. Return zero or a positive delay in milliseconds. */
export interface RateLimitStore {
  consume(client: string, rule: RateLimitRule): number | Promise<number>;
}

export type RateLimitOptions = RateLimitRule &
  Readonly<{
    maxClients?: number;
    trustedProxies?: readonly string[];
    store?: RateLimitStore;
  }>;

function address(raw: string): string | undefined {
  const family = isIP(raw);
  if (family === 4) return raw;
  if (family !== 6 || raw.includes("%")) return undefined;
  const ip = new URL(`http://[${raw}]/`).hostname.slice(1, -1);
  // Treat IPv4 and its mapped IPv6 spelling as the same peer.
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(ip);
  if (!mapped) return ip;
  const hi = parseInt(mapped[1]!, 16);
  const lo = parseInt(mapped[2]!, 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
}

function positive(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`rateLimit.${name} must be a positive safe integer`);
  }
  return value;
}

/** Fixed windows start on a client's first request. No per-client timers. */
class LocalWindows implements RateLimitStore {
  private readonly clients = new Map<
    string,
    { expires: number; count: number }
  >();

  constructor(
    private readonly capacity: number,
    private readonly clock: () => number,
  ) {}

  consume(key: string, rule: RateLimitRule): number {
    const now = this.clock();
    // A single immutable window duration keeps expiry in insertion order.
    for (const [client, entry] of this.clients) {
      if (entry.expires > now) break;
      this.clients.delete(client);
    }
    const current = this.clients.get(key);
    if (current) {
      if (current.count >= rule.limit) return current.expires - now;
      current.count++;
    } else {
      // Saturation must not evict live counters and reset their limits.
      if (this.clients.size >= this.capacity) {
        return this.clients.values().next().value!.expires - now;
      }
      this.clients.set(key, { count: 1, expires: now + rule.windowMs });
    }
    return 0;
  }
}

export class RateLimiter {
  private readonly rule: RateLimitRule;
  private readonly trusted = new Set<string>();
  private readonly store: RateLimitStore;

  constructor(options: RateLimitOptions, clock = () => performance.now()) {
    this.rule = Object.freeze({
      limit: positive(options.limit, "limit"),
      windowMs: positive(options.windowMs, "windowMs"),
    });
    for (const proxy of options.trustedProxies ?? []) {
      const ip = address(proxy);
      if (!ip)
        throw new RangeError("Trusted proxies must be literal IP addresses");
      this.trusted.add(ip);
    }
    if (options.store && options.maxClients !== undefined) {
      throw new Error("Custom rate limit stores manage their own capacity");
    }
    this.store =
      options.store ??
      new LocalWindows(
        positive(options.maxClients ?? 10_000, "maxClients"),
        clock,
      );
  }

  private client(peer: string | undefined, headers: Headers): string {
    const direct = peer && address(peer);
    if (!direct) return "unknown";
    if (!this.trusted.has(direct)) return direct;
    const chain = headers.get("x-forwarded-for");
    if (!chain || chain.length > 1024) return direct;
    // Only traverse hops vouched for by a known proxy. Ignore the rest.
    let client = direct;
    for (const hop of chain.split(",").reverse()) {
      if (!this.trusted.has(client)) break;
      const ip = address(hop.trim());
      if (!ip) return direct;
      client = ip;
    }
    return client;
  }

  async retryAfter(
    peer: string | undefined,
    headers: Headers,
  ): Promise<number> {
    const delay = await this.store.consume(
      this.client(peer, headers),
      this.rule,
    );
    if (!Number.isFinite(delay) || delay < 0)
      throw new Error("Invalid rate limit store result");
    return Math.ceil(delay / 1000);
  }
}
