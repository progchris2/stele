import { ConfigService, HttpException, Probe, Service } from "@stele/core";
import Redis from "ioredis";

export type Reading = { temperature: number; humidity: number };
export type Sample = Reading & { id: string };

export class History extends Service {
  static readonly inject = [ConfigService];
  private client?: Redis;
  private readonly pending = new Map<string, Promise<Sample[]>>();
  private readonly polls = new Map<string, Promise<void>>();
  private readonly namespace: string;

  constructor(private readonly config: ConfigService) {
    super();
    this.namespace = config.get("REDIS_PREFIX", "vigie");
    if (!/^[a-zA-Z0-9_-]{1,60}$/.test(this.namespace))
      throw new Error("Invalid REDIS_PREFIX");
  }
  override async start() {
    this.client = new Redis(this.config.getOrThrow("REDIS_URL"), {
      lazyConnect: true,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 0,
      connectTimeout: 1000,
      commandTimeout: 500,
      retryStrategy: this.retryDelay.bind(this),
    });
    this.client.on("error", this.onError.bind(this));
    await this.client.connect();
  }
  private retryDelay(attempt: number) {
    return Math.min(1000, attempt * 100);
  }
  private onError() {
    console.warn("Vigie store unavailable");
  }
  override async stop() {
    this.client?.disconnect();
    delete this.client;
  }
  private get redis() {
    if (!this.client || this.client.status !== "ready")
      throw HttpException.serviceUnavailable(1);
    return this.client;
  }
  private key(station: string) {
    return this.namespace + ":samples:" + station;
  }
  async ping() {
    return (await this.redis.ping()) === "PONG";
  }

  async record(station: string, reading: Reading) {
    try {
      const id = await this.redis.xadd(
        this.key(station),
        "MAXLEN",
        "=",
        "500",
        "*",
        "reading",
        JSON.stringify(reading),
      );
      if (!id) throw new Error("No stream id");
      return { ...reading, id };
    } catch {
      throw HttpException.serviceUnavailable(1, {
        code: "HISTORY_UNAVAILABLE",
      });
    }
  }

  private samples(rows: [string, string[]][]): Sample[] {
    return rows.map(([id, fields]) => ({
      ...(JSON.parse(fields[1]!) as Reading),
      id,
    }));
  }
  async latest(station: string, limit: number) {
    try {
      return this.samples(
        await this.redis.xrevrange(this.key(station), "+", "-", "COUNT", limit),
      );
    } catch {
      throw HttpException.serviceUnavailable(1, {
        code: "HISTORY_UNAVAILABLE",
      });
    }
  }
  // Readers following the same position share work only until the read settles.
  after(station: string, id: string) {
    const key = this.key(station) + ":" + id;
    const running = this.pending.get(key);
    if (running) return running;
    const read = this.range(station, id).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, read);
    return read;
  }
  waitForPoll(station: string) {
    const running = this.polls.get(station);
    if (running) return running;
    const wait = Bun.sleep(125).finally(() => {
      this.polls.delete(station);
    });
    this.polls.set(station, wait);
    return wait;
  }
  private async range(station: string, id: string) {
    try {
      return this.samples(
        await this.redis.xrange(this.key(station), "(" + id, "+", "COUNT", 25),
      );
    } catch {
      throw HttpException.serviceUnavailable(1, {
        code: "HISTORY_UNAVAILABLE",
      });
    }
  }
}

export class StoreProbe extends Probe {
  static readonly inject = [History];
  constructor(private readonly store: History) {
    super();
  }
  check() {
    return this.store.ping();
  }
}
