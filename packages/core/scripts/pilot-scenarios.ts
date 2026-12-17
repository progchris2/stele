import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { Traffic } from "./pilot-measure";
import { within } from "./pilot-runtime";

export const seedCount = 50_000;
const epoch = Date.UTC(2028, 3, 4, 10);
const slot = 1800000;
const anchor = {
  room: "studio",
  subject: "Dessin",
  minutes: 30,
  startsAt: new Date(epoch).toISOString(),
};

export class Reservations extends Traffic {
  private reference = "";
  private readonly created = new Set<string>();
  constructor(
    stage: string,
    private readonly token = randomUUID(),
    private readonly file = join(stage, "load.sqlite"),
  ) {
    super(join(stage, "atelier"), { API_TOKEN: token, BOOKING_DB: file });
  }
  async start() {
    await this.server.start();
    const db = new Database(this.file);
    try {
      // Active historical bookings from two rooms, each 30 minutes long.
      db.run(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
        INSERT INTO bookings(id,key,room,subject,startsAt,endsAt)
        SELECT printf('00000000-0000-4000-8000-%012d',i), 'history-'||i,
        CASE i%2 WHEN 0 THEN 'studio' ELSE 'loft' END, 'Archive',
        ?-((i+1)/2+100)*?, ?-((i+1)/2+99)*? FROM n`,
        [seedCount, epoch, slot, epoch, slot],
      );
    } finally {
      db.close();
    }
    const response = await this.server.post("/bookings", anchor, {
      "Idempotency-Key": "reference",
    });
    assert.equal(response.status, 201);
    this.reference = ((await response.json()) as { id: string }).id;
    assert.ok(this.reference);
  }
  private startTime(index: number) {
    return epoch + (100 + Math.floor(index / 5)) * slot;
  }
  protected request(index: number) {
    const headers = { Authorization: "Bearer " + this.token };
    if (index % 5 === 0)
      return this.server.post(
        "/bookings",
        { ...anchor, startsAt: new Date(this.startTime(index)).toISOString() },
        { "Idempotency-Key": "booking-" + index },
      );
    if (index % 10 === 1 || index % 10 === 2)
      return this.server.post("/bookings", anchor, {
        "Idempotency-Key": index % 10 === 1 ? "reference" : "conflict-" + index,
      });
    if (index % 5 === 3)
      return this.server.get("/bookings?day=2028-04-04&room=studio", headers);
    return this.server.get("/bookings/" + this.reference, headers);
  }
  protected verify(index: number, status: number, value: unknown) {
    const data = value as {
      id: string;
      room: string;
      startsAt: number;
      endsAt: number;
      code?: string;
    };
    if (index % 5 === 0) {
      assert.equal(status, 201);
      assert.equal(data.startsAt, this.startTime(index));
      assert.equal(data.endsAt, data.startsAt + slot);
      assert.equal(data.room, "studio");
      assert.ok(data.id && !this.created.has(data.id));
      this.created.add(data.id);
    } else if (index % 10 === 2) {
      assert.equal(status, 409);
      assert.equal(data.code, "ROOM_BUSY");
    } else {
      assert.equal(status, 200);
      if (index % 5 === 3) {
        assert.ok(Array.isArray(value) && value.length === 1);
        assert.equal(value[0].id, this.reference);
      } else assert.equal(data.id, this.reference);
    }
  }
  integrity() {
    const db = new Database(this.file, { readonly: true });
    try {
      const count = db
        .query<{ n: number }, []>("SELECT count(*) n FROM bookings")
        .get()!.n;
      const overlaps = db
        .query<{ n: number }, []>(
          `SELECT count(*) n FROM
      (SELECT startsAt,lag(endsAt) OVER(PARTITION BY room ORDER BY startsAt) prior FROM bookings WHERE cancelledAt IS NULL)
      WHERE startsAt<prior`,
        )
        .get()!.n;
      const persisted = db
        .query<{ id: string }, []>(
          "SELECT id FROM bookings WHERE key LIKE 'booking-%'",
        )
        .all();
      const consistent =
        count === seedCount + 1 + this.created.size &&
        overlaps === 0 &&
        persisted.length === this.created.size &&
        persisted.every((row) => this.created.has(row.id));
      return {
        seedCount,
        count,
        created: this.created.size,
        overlaps,
        consistent,
      };
    } finally {
      db.close();
    }
  }
}

type Reading = { id: string; temperature: number; humidity: number };

export class EventTrace {
  private readonly hash = createHash("sha256");
  private text = "";
  count = 0;
  add(data: Reading) {
    assert.match(data.id, /^\d+-\d+$/);
    this.hash.update(
      JSON.stringify([data.id, data.temperature, data.humidity]) + "\n",
    );
    this.count++;
  }
  push(chunk: string) {
    this.text += chunk;
    for (;;) {
      const offset = this.text.indexOf("\n\n");
      if (offset < 0) {
        assert.ok(this.text.length < 4096);
        return;
      }
      const frame = this.text.slice(0, offset);
      this.text = this.text.slice(offset + 2);
      if (frame.startsWith(":")) continue;
      const fields = frame.match(/^id: (\d+-\d+)\nevent: reading\ndata: (.+)$/);
      assert.ok(fields, "Invalid SSE frame");
      const data: Reading = JSON.parse(fields[2]!);
      assert.equal(data.id, fields[1]);
      this.add(data);
    }
  }
  digest() {
    assert.equal(this.text, "");
    return this.hash.digest("hex");
  }
}
class Subscriber {
  readonly trace = new EventTrace();
  private readonly control = new AbortController();
  private work: Promise<void> | undefined;
  private failure: unknown;
  private closing = false;
  async start(traffic: Traffic, lastId: string) {
    const response = await within(
      traffic.server.events(
        "/stations/north/events",
        this.control.signal,
        lastId,
      ),
      4000,
      "SSE connect",
    );
    assert.equal(response.status, 200);
    this.work = this.read(response).catch((error) => {
      this.failure = error;
    });
  }
  private async read(response: Response) {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          assert.ok(this.closing, "premature SSE end");
          return;
        }
        this.trace.push(decoder.decode(value, { stream: true }));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  check() {
    if (this.failure) throw this.failure;
  }
  drain() {
    this.closing = true;
  }
  abort() {
    this.control.abort();
  }
  async verify(hash: string) {
    await within(this.work!, 3000, "SSE EOF");
    this.check();
    return {
      events: this.trace.count,
      consistent: this.trace.digest() === hash,
    };
  }
}
function compare(a: Reading, b: Reading) {
  const [at, seq] = a.id.split("-").map(Number);
  const [bt, next] = b.id.split("-").map(Number);
  return at! - bt! || seq! - next!;
}
export const quota = 200_000;
export class Stations extends Traffic {
  private readonly writes: Reading[] = [];
  private readonly subscribers = Array.from(
    { length: 8 },
    () => new Subscriber(),
  );
  churn = 0;
  constructor(stage: string, redisUrl: string) {
    super(join(stage, "vigie"), {
      REDIS_URL: redisUrl,
      REDIS_PREFIX: randomUUID(),
      API_TOKEN: randomUUID(),
      MAX_REQUESTS: String(quota),
    });
  }
  private readonly path = "/stations/north/readings";
  async start() {
    await this.server.start();
    const response = await this.server.post(this.path, {
      temperature: 0,
      humidity: 0,
    });
    assert.equal(response.status, 201);
    const first = (await response.json()) as Reading;
    await Promise.all(this.subscribers.map((s) => s.start(this, first.id)));
  }
  protected request(index: number) {
    return index % 5 === 0
      ? this.server.post(this.path, {
          temperature: index % 80,
          humidity: index % 101,
        })
      : this.server.get(this.path + "?limit=10");
  }
  protected verify(index: number, status: number, value: unknown) {
    if (index % 5 === 0) {
      assert.equal(status, 201);
      const data = value as Reading;
      assert.match(data.id, /^\d+-\d+$/);
      assert.equal(data.temperature, index % 80);
      assert.equal(data.humidity, index % 101);
      this.writes.push(data);
    } else {
      assert.equal(status, 200);
      assert.ok(Array.isArray(value) && value.length > 0 && value.length <= 10);
      for (let i = 1; i < value.length; i++)
        assert.ok(compare(value[i - 1], value[i]) > 0);
    }
  }
  async reconnect() {
    for (const s of this.subscribers) s.check();
    const res = await this.server.events(
      "/stations/south/events",
      AbortSignal.timeout(3000),
    );
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    try {
      assert.ok(!(await reader.read()).done);
    } finally {
      await reader.cancel();
    }
    this.churn++;
  }
  abort() {
    for (const s of this.subscribers) s.abort();
  }
  async finish() {
    const deadline = performance.now() + 4000;
    while (
      performance.now() < deadline &&
      this.subscribers.some((s) => s.trace.count < this.writes.length)
    )
      await Bun.sleep(50);
    const ordered = this.writes.sort(compare);
    const expected = new EventTrace();
    for (const sample of ordered) expected.add(sample);
    const hash = expected.digest();
    const latest = await this.server.get(this.path + "?limit=50");
    assert.equal(latest.status, 200);
    assert.deepEqual(await latest.json(), ordered.slice(-50).reverse());
    for (const s of this.subscribers) s.drain();
    const start = performance.now();
    await this.server.stop();
    const shutdownMs = Math.round(performance.now() - start);
    const readers = await Promise.all(
      this.subscribers.map((s) => s.verify(hash)),
    );
    return {
      writes: ordered.length,
      disconnects: this.churn,
      shutdownMs,
      readers,
      consistent:
        readers.every((r) => r.consistent) &&
        new Set(ordered.map((r) => r.id)).size === ordered.length,
    };
  }
}
