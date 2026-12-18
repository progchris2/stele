import { Database } from "bun:sqlite";
import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigService } from "@stele/core";
import { strict as assert } from "node:assert";
import { Calendar, type Booking } from "../src/calendar";
import { Atelier } from "../src/application";

class CalendarScenario {
  readonly token = crypto.randomUUID();
  readonly booking = {
    subject: "Atelier dessin",
    room: "studio",
    minutes: 60,
    startsAt: "2028-04-04T10:00:00+02:00",
  };
  private url = "";
  private get headers() {
    return { authorization: "Bearer " + this.token };
  }
  private post(key: string, changes: Partial<typeof this.booking> = {}) {
    return fetch(this.url + "/bookings", {
      method: "POST",
      headers: {
        ...this.headers,
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify({ ...this.booking, ...changes }),
      signal: AbortSignal.timeout(3000),
    });
  }

  async run() {
    const directory = await mkdtemp(join(tmpdir(), "atelier-db-"));
    const config = new ConfigService({
      HOST: "127.0.0.1",
      API_TOKEN: this.token,
      BOOKING_DB: join(directory, "bookings.sqlite"),
      NODE_ENV: "production",
      LOG_LEVEL: "error",
      CORS_ALLOWED_ORIGINS: "https://studio.example",
    });
    const app = new Atelier(config);
    try {
      await app.listen(0);
      this.url = "http://127.0.0.1:" + app.port;
      expect((await fetch(this.url + "/health/ready")).status).toBe(200);
      const rejected = await fetch(this.url + "/bookings", {
        method: "POST",
        body: "malformed",
      });
      expect(rejected.status).toBe(401);
      expect(rejected.headers.get("www-authenticate")).toBe("Bearer");
      const preflight = await fetch(this.url + "/bookings", {
        method: "OPTIONS",
        headers: {
          origin: "https://studio.example",
          "access-control-request-method": "POST",
          "access-control-request-headers":
            "Authorization, Content-Type, Idempotency-Key",
        },
      });
      expect(preflight.status).toBe(204);
      expect((await this.post("too-short", { minutes: 1 })).status).toBe(400);
      expect((await this.post("short")).status).toBe(400);
      const created = await this.post("create-123");
      expect(created.status).toBe(201);
      const booking = (await created.json()) as {
        id: string;
        startsAt: number;
      };
      expect(booking.startsAt).toBe(Date.parse("2028-04-04T08:00:00Z"));
      expect(created.headers.get("location")).toBe("/bookings/" + booking.id);
      expect(created.headers.get("cache-control")).toBe("no-store");
      expect((await this.post("create-123")).status).toBe(200);
      expect((await this.post("create-123", { subject: "Autre" })).status).toBe(
        409,
      );
      expect(
        (await this.post("overlap-1", { startsAt: "2028-04-04T07:45:00Z" }))
          .status,
      ).toBe(409);
      expect(
        (await this.post("adjacent-1", { startsAt: "2028-04-04T09:00:00Z" }))
          .status,
      ).toBe(201);
      expect((await this.post("second-room", { room: "loft" })).status).toBe(
        201,
      );
      await app.stop();
      const second = new Atelier(config);
      try {
        await second.listen(0);
        this.url = "http://127.0.0.1:" + second.port;
        const agenda = await fetch(
          this.url + "/bookings?day=2028-04-04&room=studio",
          { headers: this.headers },
        );
        expect(await agenda.json()).toHaveLength(2);
        const path = this.url + "/bookings/" + booking.id;
        const existing = await fetch(path, { headers: this.headers });
        expect(await existing.json()).toEqual(booking);
        for (let i = 0; i < 2; i++)
          expect(
            (await fetch(path, { method: "DELETE", headers: this.headers }))
              .status,
          ).toBe(204);
        const replay = await this.post("create-123");
        expect(replay.status).toBe(200);
        expect(
          ((await replay.json()) as { cancelledAt: number }).cancelledAt,
        ).toBeGreaterThan(0);
        expect((await this.post("replacement")).status).toBe(201);
        expect(second.metrics).toContain('route="/bookings/:id"');
        expect(second.metrics).not.toContain(booking.id);
      } finally {
        await second.stop();
      }
    } finally {
      await app.stop();
      await rm(directory, { force: true, recursive: true });
    }
  }

  async boundaries() {
    const store = new Calendar(new ConfigService({ BOOKING_DB: ":memory:" }));
    await store.start();
    try {
      const midnight = Date.parse("2028-04-04T00:00:00Z");
      const halfHour = 1800000;
      const bookings = [];
      for (let i = -21; i <= 48; i += 2) {
        const startsAt = midnight + i * halfHour;
        const { booking } = await store.reserve("example-" + i, {
          room: "studio",
          subject: "Nuit",
          startsAt,
          endsAt: startsAt + 2 * halfHour,
        });
        bookings.push(booking);
      }
      const first = bookings[10]!;
      const agenda = store.list("studio", "2028-04-04");
      expect(agenda).toEqual(bookings.slice(10));
      expect(store.list("loft", "2028-04-04")).toEqual([]);
      await expect(
        store.reserve("nested-slot", {
          room: "studio",
          subject: "Nuit",
          startsAt: midnight,
          endsAt: midnight + halfHour,
        }),
      ).rejects.toThrow();
      await store.cancel(first.id);
      expect(store.list("studio", "2028-04-04")).toEqual(bookings.slice(11));
    } finally {
      await store.stop();
    }
  }
  async draining() {
    const calendar = new Calendar(
      new ConfigService({ BOOKING_DB: ":memory:" }),
    );
    await calendar.start();
    const slot = { room: "studio", subject: "Cours", startsAt: 0, endsAt: 10 };
    const admitted = Array.from({ length: 128 }, () =>
      calendar.reserve("same-request", slot),
    );
    const overflow = assert.rejects(calendar.reserve("overflow", slot), {
      status: 503,
      code: "CALENDAR_BUSY",
    });
    const stopped = calendar.stop();
    await assert.rejects(calendar.reserve("stopping", slot), { status: 503 });
    await overflow;
    await stopped;
    const results = await Promise.all(admitted);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.booking.id)).size).toBe(1);
  }

  async simultaneous() {
    const directory = await mkdtemp(join(tmpdir(), "atelier-batch-"));
    const path = join(directory, "bookings.sqlite");
    const calendar = new Calendar(new ConfigService({ BOOKING_DB: path }));
    await calendar.start();
    const observer = new Database(path);
    const slot = { room: "studio", subject: "Cours", startsAt: 10, endsAt: 20 };
    const next = { ...slot, startsAt: 20, endsAt: 30 };
    try {
      // A storage failure on the second insert must not acknowledge the first.
      observer.run(`CREATE TRIGGER broken BEFORE INSERT ON bookings WHEN NEW.key='broken-key'
        BEGIN SELECT RAISE(ABORT,'storage error'); END`);
      const failed = await Promise.allSettled([
        calendar.reserve("valid-key", slot),
        calendar.reserve("broken-key", next),
      ]);
      expect(failed.map((result) => result.status)).toEqual([
        "rejected",
        "rejected",
      ]);
      expect(observer.query("SELECT count(*) n FROM bookings").get()).toEqual({
        n: 0,
      });
      const [created, replay, , , adjacent] = await Promise.all([
        calendar.reserve("valid-key", slot),
        calendar.reserve("valid-key", slot),
        assert.rejects(calendar.reserve("valid-key", next), {
          code: "IDEMPOTENCY_CONFLICT",
        }),
        assert.rejects(calendar.reserve("other-key", slot), {
          code: "ROOM_BUSY",
        }),
        calendar.reserve("adjacent-key", next),
      ]);
      expect(created.created).toBe(true);
      expect(replay).toEqual({ created: false, booking: created.booking });
      expect(adjacent.created).toBe(true);
      expect(observer.query("SELECT count(*) n FROM bookings").get()).toEqual({
        n: 2,
      });
    } finally {
      observer.close();
      await calendar.stop();
      await rm(directory, { force: true, recursive: true });
    }
  }

  async locked() {
    const directory = await mkdtemp(join(tmpdir(), "atelier-lock-"));
    const path = join(directory, "bookings.sqlite");
    const app = new Atelier(
      new ConfigService({
        HOST: "127.0.0.1",
        API_TOKEN: this.token,
        BOOKING_DB: path,
        NODE_ENV: "production",
        LOG_LEVEL: "error",
      }),
    );
    try {
      await app.listen(0);
      this.url = "http://127.0.0.1:" + app.port;
      const writer = new Database(path);
      try {
        writer.run("BEGIN IMMEDIATE");
        const response = await this.post("lock-test");
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBe("1");
        // A short-lived writer must not make an otherwise valid booking fail.
        const pending = this.post("released-lock", { room: "loft" });
        await Bun.sleep(150);
        writer.run("ROLLBACK");
        const accepted = await pending;
        expect(accepted.status).toBe(201);
        const replay = await this.post("released-lock", { room: "loft" });
        expect(replay.status).toBe(200);
        expect(await replay.json()).toEqual(await accepted.json());
      } finally {
        writer.close();
      }
      expect((await this.post("lock-test")).status).toBe(201);
    } finally {
      await app.stop();
      await rm(directory, { force: true, recursive: true });
    }
  }

  async contract() {
    const app = new Atelier(
      new ConfigService({
        BOOKING_DB: ":memory:",
        API_TOKEN: this.token,
        LOG_LEVEL: "error",
      }),
    );
    const contract = (await app.inspect()).openApi({
      title: "Atelier",
      version: "1",
    });
    const post = contract.paths["/bookings"]!.post!;
    expect(post.parameters[0]).toMatchObject({
      name: "idempotency-key",
      in: "header",
      required: true,
    });
    await app.start();
    try {
      const result = await app.fetch(
        new Request("http://test/bookings", {
          method: "POST",
          headers: { ...this.headers, "idempotency-key": "missing-body" },
        }),
      );
      expect(result.status).toBe(400);
      expect(post.requestBody).toMatchObject({ required: true });
    } finally {
      await app.stop();
    }
  }
}
const suite = new CalendarScenario();
test(
  "bounds the queue and finishes admitted reservations on shutdown",
  suite.draining.bind(suite),
);
test(
  "commits concurrent reservations together and isolates business conflicts",
  suite.simultaneous.bind(suite),
);
test(
  "keeps overnight bookings and excludes cancellations at UTC boundaries",
  suite.boundaries.bind(suite),
);
test(
  "retries after an external writer releases the lock",
  suite.locked.bind(suite),
);
test(
  "atomic booking, authorization, conflicts, persistence and cancellation",
  suite.run.bind(suite),
);
test(
  "the documented request body requirement matches validation",
  suite.contract.bind(suite),
);

class CalendarModel {
  private state = 124;
  private draw(bound: number) {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return Math.floor((this.state * bound) / 4294967296);
  }
  async run() {
    const calendar = new Calendar(
      new ConfigService({ BOOKING_DB: ":memory:" }),
    );
    const rows: Booking[] = [];
    const epoch = Date.UTC(2031, 0, 1);
    let conflicts = 0;
    let cancelled = 0;
    let checked = 0;
    try {
      await calendar.start();
      for (let i = 0; i < 8000; i++) {
        const room = this.draw(2) === 0 ? "studio" : "loft";
        const startsAt = epoch + this.draw(90 * 96) * 900000;
        const endsAt = startsAt + (1 + this.draw(32)) * 900000;
        const overlap = rows.some(
          (b) => b.room === room && b.startsAt < endsAt && b.endsAt > startsAt,
        );
        const period = { subject: "Model", room, startsAt, endsAt };
        if (overlap) {
          await assert.rejects(calendar.reserve("test-case-" + i, period), {
            status: 409,
            code: "ROOM_BUSY",
          });
          conflicts++;
        } else
          rows.push((await calendar.reserve("test-case-" + i, period)).booking);
        if (i % 11 === 5 && rows.length) {
          const removed = rows.splice(this.draw(rows.length), 1)[0]!;
          await calendar.cancel(removed.id);
          cancelled++;
        }
        if (i % 10 === 0) {
          const day = epoch + this.draw(91) * 86400000;
          const wanted = rows.filter(
            (b) =>
              b.room === room && b.startsAt < day + 86400000 && b.endsAt > day,
          );
          wanted.sort((a, b) => a.startsAt - b.startsAt);
          const actual = calendar.list(
            room,
            new Date(day).toISOString().slice(0, 10),
          );
          assert.deepEqual(actual, wanted);
          checked++;
        }
      }
      expect({
        accepted: 8000 - conflicts,
        conflicts,
        cancelled,
        active: rows.length,
        agendas: checked,
      }).toEqual({
        accepted: 1697,
        conflicts: 6303,
        cancelled: 727,
        active: 970,
        agendas: 800,
      });
    } finally {
      await calendar.stop();
    }
  }
}
const model = new CalendarModel();
test(
  "matches exhaustive overlap and agenda checks over a repeatable schedule",
  model.run.bind(model),
);
