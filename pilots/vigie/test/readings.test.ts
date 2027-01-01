import { test, expect } from "bun:test";
import { ConfigService } from "stele-core";
import Redis from "ioredis";
import { History, type Sample } from "../src/history";
import { position, readings } from "../src/feed";
import { Vigie } from "../src/application";

class PausedHistory extends History {
  readonly empty = Promise.withResolvers<void>();
  readonly resume = Promise.withResolvers<void>();
  override waitForPoll() {
    this.empty.resolve();
    return this.resume.promise;
  }
}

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
  private async snapshot(station = "north") {
    const response = await this.request("/stations/" + station + "/snapshot");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const view = (await response.json()) as {
      samples: Sample[];
      cursor: string;
    };
    expect(view.cursor).toBeString();
    expect(Buffer.byteLength(view.cursor)).toBeLessThanOrEqual(256);
    expect(view.cursor).not.toMatch(/^\d+-\d+$/);
    return view;
  }
  private events(after: string, last?: string) {
    return this.request(
      "/stations/north/events?v=2&after=" + encodeURIComponent(after),
      {
        headers: last === undefined ? {} : { "Last-Event-ID": last },
      },
    );
  }
  private async firstReading(response: Response) {
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let data = "";
    try {
      while (!data.includes("\n\n")) {
        const { value, done } = await reader.read();
        if (done) throw new Error("Missing reading");
        data += decoder.decode(value, { stream: true });
        data = data.replace(/^:[^\n]*\n\n/, "");
      }
      const match = data.match(/^id: (.+)\nevent: reading\ndata: (.+)\n\n/);
      expect(match).not.toBeNull();
      return { cursor: match![1]!, sample: JSON.parse(match![2]!) as Sample };
    } finally {
      await reader.cancel();
    }
  }
  private async reset(response: Response) {
    expect(response.status).toBe(200);
    const body = await response.text();
    const events = [...body.matchAll(/^event: (.+)$/gm)].map(
      (match) => match[1],
    );
    expect(events).toEqual(["reset"]);
    expect(body).toBe("event: reset\ndata: {}\n\n");
  }
  async liveStart(profile: "legacy" | "resume") {
    const app = await this.serve();
    const redis = new Redis(this.redis!, { maxRetriesPerRequest: 0 });
    try {
      if (profile === "legacy") {
        const previous = await this.post(12);
        expect(previous.status).toBe(201);
        await previous.json();
      }
      const path =
        "/stations/north/events" + (profile === "resume" ? "?v=2" : "");
      const response = await app.fetch(
        new Request(this.base + path, { signal: AbortSignal.timeout(4000) }),
      );
      expect(response.status).toBe(200);
      const write = await this.post(13);
      expect(write.status).toBe(201);
      const fresh = (await write.json()) as Sample;
      const cursor =
        profile === "legacy" ? fresh.id : (await this.snapshot()).cursor;
      expect(await this.firstReading(response)).toEqual({
        cursor,
        sample: fresh,
      });
    } finally {
      await app.stop();
      await redis.del(this.prefix + ":samples:north");
      redis.disconnect();
    }
  }
  async resume() {
    const app = await this.serve();
    const redis = new Redis(this.redis!, { maxRetriesPerRequest: 0 });
    const key = this.prefix + ":samples:north";
    try {
      const empty = await this.snapshot();
      expect(empty.samples).toEqual([]);
      const first = (await (await this.post(12)).json()) as Sample;
      const frame = await this.firstReading(await this.events(empty.cursor));
      expect(frame.sample).toEqual(first);
      const view = await this.snapshot();
      expect(view).toEqual({ samples: [first], cursor: frame.cursor });
      const next = (await (await this.post(13)).json()) as Sample;
      const latest = await this.snapshot();
      expect(latest.samples).toEqual([next, first]);
      expect(await this.firstReading(await this.events(view.cursor))).toEqual({
        cursor: latest.cursor,
        sample: next,
      });
      expect(
        await this.firstReading(await this.events(empty.cursor, frame.cursor)),
      ).toEqual({
        cursor: latest.cursor,
        sample: next,
      });
      const south = await this.snapshot("south");
      expect(south.samples).toEqual([]);
      expect(south.cursor).not.toBe(empty.cursor);
      await redis.del(key);
      await this.reset(await this.events(latest.cursor));
      await redis.xadd(
        key,
        "9999999999999-0",
        "reading",
        '{"temperature":17,"humidity":57}',
      );
      await this.reset(await this.events(latest.cursor));
    } finally {
      await app.stop();
      await redis.del(key);
      redis.disconnect();
    }
  }
  async validation() {
    const app = await this.serve();
    const redis = new Redis(this.redis!, { maxRetriesPerRequest: 0 });
    const key = this.prefix + ":samples:north";
    const path = "/stations/north/events";
    try {
      const { cursor } = await this.snapshot();
      const south = await this.snapshot("south");
      await redis.set(key, "wrong type");
      const malformed = [
        "1:north:0-0",
        "2:north:0-0:extra",
        "2:north:bogus",
      ].map((value) => Buffer.from(value).toString("base64url"));
      for (const invalid of [
        "",
        "0-0",
        "bogus",
        south.cursor,
        cursor + "=",
        "a".repeat(257),
        ...malformed,
      ]) {
        expect((await this.events(invalid)).status).toBe(400);
        expect((await this.events(cursor, invalid)).status).toBe(400);
      }
      for (const query of ["?after=" + cursor, "?v=1", "?v=2&after=a&after=b"])
        expect((await this.request(path + query)).status).toBe(400);
      expect(
        (await this.request(path, { headers: { "Last-Event-ID": cursor } }))
          .status,
      ).toBe(400);
      for (const suffix of [
        "events",
        "events?v=2&after=" + cursor,
        "snapshot",
        "readings",
      ]) {
        const head = await this.request("/stations/north/" + suffix, {
          method: "HEAD",
        });
        expect(head.status).toBe(200);
        expect(await head.text()).toBe("");
      }
      expect((await this.request("/stations/north/snapshot")).status).toBe(503);
      expect(await (await this.events(cursor)).text()).toBe(
        "event: unavailable\ndata: {}\n\n",
      );
      expect(await (await this.request(path)).text()).toBe(
        "event: unavailable\ndata: {}\n\n",
      );
    } finally {
      await app.stop();
      await redis.del(key);
      redis.disconnect();
    }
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
      const direct = await this.request("/stations/north/events");
      const fresh = (await (await this.post(28)).json()) as Sample;
      expect(await this.firstReading(direct)).toEqual({
        cursor: fresh.id,
        sample: fresh,
      });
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
      const first = history.after("north", "0-0", "legacy");
      const same = history.after("north", "0-0", "legacy");
      const other = history.after("south", "0-0", "legacy");
      const later = history.after("north", "1-0", "legacy");
      const resume = history.after("north", "0-0", "resume");
      await Promise.all([first, same, other, later, resume]);
      expect(first).toBe(same);
      expect(first).not.toBe(later);
      expect(first).not.toBe(other);
      expect(first).not.toBe(resume);
      const next = history.after("north", "0-0", "legacy");
      expect(next).not.toBe(first);
      expect(await next).toEqual({ kind: "batch", samples: [] });
      const wait = history.waitForPoll("north");
      expect(wait).toBe(history.waitForPoll("north"));
      await wait;
    } finally {
      await history.stop();
    }
  }
  async initiallyEmpty(count: number) {
    const history = new PausedHistory(
      new ConfigService({ REDIS_URL: this.redis, REDIS_PREFIX: this.prefix }),
    );
    const redis = new Redis(this.redis!, { maxRetriesPerRequest: 0 });
    const control = new AbortController();
    const reader = readings(history, "north", "", "legacy", control.signal)[
      Symbol.asyncIterator
    ]();
    await history.start();
    try {
      const first = reader.next();
      await history.empty.promise;
      const samples = await Promise.all(
        Array.from({ length: count }, () =>
          history.record("north", { temperature: 15, humidity: 55 }),
        ),
      );
      history.resume.resolve();
      if (count === 1) {
        expect((await first).value).toEqual({
          event: "reading",
          id: samples[0]!.id,
          data: samples[0],
        });
      } else {
        expect((await first).value).toEqual({ event: "reset", data: {} });
        expect((await reader.next()).done).toBe(true);
      }
    } finally {
      control.abort();
      history.resume.resolve();
      await reader.return?.();
      await history.stop();
      await redis.del(this.prefix + ":samples:north");
      redis.disconnect();
    }
  }
  async trimmedBetweenBatches() {
    const history = new History(
      new ConfigService({ REDIS_URL: this.redis, REDIS_PREFIX: this.prefix }),
    );
    const redis = new Redis(this.redis!, { maxRetriesPerRequest: 0 });
    const key = this.prefix + ":samples:north";
    await history.start();
    try {
      const rows = await Promise.all(
        Array.from({ length: 28 }, (_, temperature) =>
          history.record("north", { temperature, humidity: 55 }),
        ),
      );
      const previous = rows[0]!.id;
      expect(await history.after("north", previous, "resume")).toEqual({
        kind: "batch",
        samples: rows.slice(1, 26),
      });
      const reader = readings(
        history,
        "north",
        previous,
        "resume",
        AbortSignal.timeout(3000),
      )[Symbol.asyncIterator]();
      for (const sample of rows.slice(1, 26)) {
        const item = await reader.next();
        expect(item.value.data).toEqual(sample);
      }
      await redis.xtrim(key, "MAXLEN", "=", 1);
      expect(await reader.next()).toEqual({
        value: { event: "reset", data: {} },
        done: false,
      });
      expect((await reader.next()).done).toBe(true);
    } finally {
      await history.stop();
      await redis.del(key);
      redis.disconnect();
    }
  }
  async retention() {
    const app = await this.serve(520);
    const redis = new Redis(this.redis!, { maxRetriesPerRequest: 0 });
    const key = this.prefix + ":samples:north";
    try {
      const empty = await this.snapshot();
      const live = await app.fetch(
        new Request(this.base + "/stations/north/events", {
          signal: AbortSignal.timeout(10000),
        }),
      );
      const first = (await (await this.post(-5)).json()) as { id: string };
      expect(first.id).toBeString();
      const initial = await this.snapshot();
      for (let group = 0; group < 25; group++) {
        const writes: Promise<Response>[] = [];
        const count = group === 24 ? 19 : 20;
        for (let i = 0; i < count; i++) writes.push(this.post(group));
        for (const response of await Promise.all(writes)) {
          expect(response.status).toBe(201);
          await response.arrayBuffer();
        }
      }
      const view = await this.snapshot();
      expect(view.samples).toHaveLength(20);
      const latest = (await (await this.post(32)).json()) as Sample;
      expect(await redis.xlen(key)).toBe(500);
      expect(await redis.xrange(key, first.id, first.id)).toEqual([]);
      await this.reset(live);
      await this.reset(await this.events(initial.cursor));
      await this.reset(await this.events(empty.cursor));
      const legacy = (id: string) =>
        this.request("/stations/north/events", {
          headers: { "Last-Event-ID": id },
        });
      await this.reset(await legacy(first.id));
      const [oldest] = await redis.xrange(key, "-", "+", "COUNT", 1);
      expect((await this.firstReading(await legacy("0-0"))).cursor).toBe(
        oldest![0],
      );
      expect(
        await this.firstReading(await legacy(view.samples[0]!.id)),
      ).toEqual({
        cursor: latest.id,
        sample: latest,
      });
      expect(
        (await this.firstReading(await this.events(view.cursor))).sample,
      ).toEqual(latest);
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
for (const profile of ["legacy", "resume"] as const) {
  test(
    "delivers a write between GET and the first body read (" + profile + ")",
    suite.liveStart.bind(suite, profile),
  );
  test("accepts canonical Redis uint64 IDs only (" + profile + ")", () => {
    const parse = (id: string) =>
      position(
        "north",
        profile === "legacy"
          ? id
          : Buffer.from("2:north:" + id).toString("base64url"),
        profile,
      );
    for (const id of [
      "0-0",
      "1-10000000000",
      "18446744073709551615-1",
      "1-18446744073709551615",
    ])
      expect(parse(id)).toBe(id);
    for (const id of [
      "00-1",
      "1-01",
      "18446744073709551616-0",
      "0-18446744073709551616",
    ])
      expect(parse(id)).toBeUndefined();
  });
}
test(
  "resets a live legacy feed when 501 readings arrive after its first empty poll",
  suite.initiallyEmpty.bind(suite, 501),
);
test(
  "keeps raw legacy IDs for the first live reading after an empty poll",
  suite.initiallyEmpty.bind(suite, 1),
);
test("resumes after the last retained reading", suite.resume.bind(suite));
test(
  "rejects foreign or malformed cursors and keeps HEAD independent of Redis",
  suite.validation.bind(suite),
);
test(
  "checks retention again before each batch",
  suite.trimmedBetweenBatches.bind(suite),
);
test(
  "shares only simultaneous Redis reads for the same station and cursor",
  suite.sharing.bind(suite),
);
const retention = new StationScenario();
test(
  "resets rather than skipping trimmed readings",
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
