import { test, expect } from "bun:test";
import { ConfigService } from "@stele/core";
import Redis from "ioredis";
import { History } from "../src/history";
import { Vigie } from "../src/application";

class StationScenario {
  private readonly token = crypto.randomUUID();
  private readonly prefix = crypto.randomUUID();
  private readonly redis = process.env.REDIS_URL;
  private base = "";
  private async serve(limit = 100) {
    if (!this.redis) throw new Error("Provide a test REDIS_URL");
    const app = new Vigie(
      new ConfigService({
        HOST: "127.0.0.1",
        API_TOKEN: this.token,
        REDIS_URL: this.redis,
        REDIS_PREFIX: this.prefix,
        MAX_REQUESTS: String(limit),
        LOG_LEVEL: "error",
        NODE_ENV: "production",
      }),
    );
    await app.listen(0);
    this.base = "http://127.0.0.1:" + app.port;
    return app;
  }
  private request(path: string, options: RequestInit = {}) {
    return fetch(this.base + path, {
      ...options,
      signal: AbortSignal.timeout(4500),
    });
  }
  private post(temperature: number) {
    return this.request("/stations/north/readings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + this.token,
      },
      body: JSON.stringify({ temperature, humidity: 57 }),
    });
  }
  async run() {
    const app = await this.serve();
    try {
      expect(
        (await this.request("/stations/north/readings", { method: "POST" }))
          .status,
      ).toBe(401);
      expect((await this.post(81)).status).toBe(400);
      expect((await this.request("/stations/unknown/readings")).status).toBe(
        400,
      );
      expect(
        (await this.request("/stations/north/readings?limit=51")).status,
      ).toBe(400);
      const first = await this.post(12);
      expect(first.status).toBe(201);
      const sample = (await first.json()) as { id: string };
      const next = (await (await this.post(19)).json()) as { id: string };
      expect(
        await (await this.request("/stations/north/readings?limit=1")).json(),
      ).toEqual([next]);
      expect(
        await (await this.request("/stations/south/readings")).json(),
      ).toEqual([]);
      expect(
        (await this.request("/stations/north/events", { method: "HEAD" }))
          .status,
      ).toBe(200);
      expect(
        (
          await this.request("/stations/north/events", {
            headers: { "last-event-id": "bad" },
          })
        ).status,
      ).toBe(400);
      const response = await this.request("/stations/north/events", {
        headers: { "last-event-id": sample.id },
      });
      expect(response.headers.get("content-type")).toContain(
        "text/event-stream",
      );
      const stream = response.body!.getReader();
      try {
        let data = "";
        const decoder = new TextDecoder();
        while (!data.includes("data: ")) {
          const { value, done } = await stream.read();
          if (done) throw new Error("unexpected EOF");
          data += decoder.decode(value);
        }
        expect(data).toContain("id: " + next.id + "\nevent: reading\n");
        expect(data).not.toContain("id: " + sample.id + "\n");
        const live = (await (await this.post(25)).json()) as { id: string };
        while (!data.includes("id: " + live.id + "\n")) {
          const { value, done } = await stream.read();
          if (done) throw new Error("unexpected EOF during live delivery");
          data += decoder.decode(value);
        }
        expect(data.split("id: " + next.id + "\n")).toHaveLength(2);
      } finally {
        await stream.cancel();
      }
    } finally {
      await app.stop();
      const redis = new Redis(this.redis!, { maxRetriesPerRequest: 0 });
      try {
        await redis.del(this.prefix + ":samples:north");
      } finally {
        redis.disconnect();
      }
    }
  }
  async sharing() {
    const history = new History(
      new ConfigService({ REDIS_URL: this.redis, REDIS_PREFIX: this.prefix }),
    );
    await history.start();
    try {
      const first = history.after("north", "0-0");
      const same = history.after("north", "0-0");
      const other = history.after("south", "0-0");
      const later = history.after("north", "1-0");
      await Promise.all([first, same, other, later]);
      expect(first).toBe(same);
      expect(first).not.toBe(later);
      expect(first).not.toBe(other);
      const next = history.after("north", "0-0");
      expect(next).not.toBe(first);
      expect(await next).toEqual([]);
    } finally {
      await history.stop();
    }
  }
  async retention() {
    const app = await this.serve(510);
    const redis = new Redis(this.redis!, { maxRetriesPerRequest: 0 });
    const key = this.prefix + ":samples:north";
    try {
      const first = (await (await this.post(-5)).json()) as { id: string };
      expect(first.id).toBeString();
      for (let group = 0; group < 25; group++) {
        const writes: Promise<Response>[] = [];
        for (let i = 0; i < 20; i++) writes.push(this.post(group));
        for (const response of await Promise.all(writes)) {
          expect(response.status).toBe(201);
          await response.arrayBuffer();
        }
      }
      expect(await redis.xlen(key)).toBe(500);
      expect(await redis.xrange(key, first.id, first.id)).toEqual([]);
    } finally {
      try {
        await app.stop();
        await redis.del(key);
      } finally {
        redis.disconnect();
      }
    }
  }
  async quotas() {
    const app = await this.serve(2);
    try {
      const path = "/stations/north/readings";
      for (const status of [200, 200, 429])
        expect((await this.request(path)).status).toBe(status);
      for (const probe of ["live", "ready"])
        expect((await this.request("/health/" + probe)).status).toBe(200);
    } finally {
      await app.stop();
    }
  }
  async shutdown() {
    const app = await this.serve();
    const response = await this.request("/stations/south/events");
    const reader = response.body!.getReader();
    try {
      expect((await reader.read()).done).toBe(false);
      const started = performance.now();
      const stopping = app.stop();
      const eof = reader.read();
      const [, last] = await Promise.all([stopping, eof]);
      expect(last.done).toBe(true);
      expect(performance.now() - started).toBeLessThan(1400);
      expect(app.hasPendingWork()).toBe(false);
    } finally {
      await reader.cancel().catch(() => {});
      await app.stop();
    }
  }
}
const suite = new StationScenario();
test(
  "shares only simultaneous Redis reads for the same station and cursor",
  suite.sharing.bind(suite),
);
const retention = new StationScenario();
test(
  "only the last 500 measurements survive 501 writes",
  retention.retention.bind(retention),
);
test(
  "authorizes writers, validates readings, isolates stations and resumes SSE",
  suite.run.bind(suite),
);
test(
  "probes still run after the business quota is exhausted",
  suite.quotas.bind(suite),
);
test(
  "active streams end cleanly before the shutdown deadline",
  suite.shutdown.bind(suite),
);
