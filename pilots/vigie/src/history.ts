import { ConfigService, HttpException, Probe, Service } from "stele-core";
import Redis from "ioredis";
import { z } from "zod";

export const reading = z.strictObject({
  temperature: z.number().min(-80).max(80),
  humidity: z.number().min(0).max(100),
});
export type Reading = z.infer<typeof reading>;
export type Sample = Reading & { id: string };
export type Mode = "legacy" | "resume";
type Result = { kind: "batch"; samples: Sample[] } | { kind: "reset" };
const retention = 500;
const rows = z.array(
  z.tuple([z.string(), z.tuple([z.literal("reading"), z.string()])]),
);

export class History extends Service {
  static readonly inject = [ConfigService];
  private client?: Redis;
  private readonly pending = new Map<string, Promise<Result>>();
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
        String(retention),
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

  private samples(result: unknown): Sample[] {
    return rows.parse(result).map(([id, fields]) => ({
      ...reading.parse(JSON.parse(fields[1])),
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
  async snapshot(station: string) {
    const samples = await this.latest(station, 20);
    return { samples, cursor: samples[0]?.id ?? "0-0" };
  }
  // Readers following the same position share work only until the read settles.
  after(station: string, id: string, mode: Mode) {
    const key = this.key(station) + ":" + mode + ":" + id;
    const running = this.pending.get(key);
    if (running) return running;
    const read = this.range(station, id, mode).finally(() => {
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
  private async range(
    station: string,
    id: string,
    mode: Mode,
  ): Promise<Result> {
    try {
      const key = this.key(station);
      if (id === "0-0" && mode === "legacy") {
        const available = await this.redis.xrange(key, "-", "+", "COUNT", 25);
        return { kind: "batch", samples: this.samples(available) };
      }
      // Check the previous boundary and read its successors atomically. An
      // empty snapshot has no row to check, so a full stream may hide a gap.
      const tx = this.redis.multi();
      if (id === "0-0") tx.xlen(key);
      else tx.xrange(key, id, id, "COUNT", 1);
      const result = await tx.xrange(key, "(" + id, "+", "COUNT", 25).exec();
      if (!result || result.length !== 2 || result.some(([error]) => error))
        throw new Error("Redis transaction failed");
      const boundary = result[0]![1];
      if (id === "0-0") {
        if (typeof boundary !== "number")
          throw new Error("Invalid stream length");
        if (boundary >= retention) return { kind: "reset" };
      } else {
        if (!Array.isArray(boundary)) throw new Error("Invalid stream range");
        if (!boundary.length) return { kind: "reset" };
      }
      return { kind: "batch", samples: this.samples(result[1]![1]) };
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
