import { Database, SQLiteError } from "bun:sqlite";
import { ConfigService, HttpException, Probe, Service } from "@stele/core";

export type Booking = {
  id: string;
  room: string;
  startsAt: number;
  endsAt: number;
  subject: string;
  cancelledAt: number | null;
};
type Period = Pick<Booking, "room" | "startsAt" | "endsAt" | "subject">;

export class Calendar extends Service {
  static readonly inject = [ConfigService];
  private connection?: Database;
  constructor(private readonly config: ConfigService) {
    super();
  }
  private get db() {
    if (!this.connection) throw HttpException.serviceUnavailable(1);
    return this.connection;
  }
  override async start() {
    this.connection = new Database(
      this.config.get("BOOKING_DB", "atelier.sqlite"),
      { create: true, strict: true },
    );
    this.db.run("PRAGMA busy_timeout=2000");
    this.db.run("PRAGMA journal_mode=WAL");
    this.db.run(`CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, room TEXT NOT NULL, subject TEXT NOT NULL,
      startsAt INTEGER NOT NULL, endsAt INTEGER NOT NULL, cancelledAt INTEGER,
      CHECK (endsAt>startsAt)
    ) STRICT`);
    this.db.run(
      "CREATE INDEX IF NOT EXISTS calendar ON bookings(room,startsAt,endsAt) WHERE cancelledAt IS NULL",
    );
    // Let other HTTP requests run while another process owns the write lock.
    this.db.run("PRAGMA busy_timeout=0");
  }
  override async stop() {
    this.connection?.close();
    delete this.connection;
  }
  healthy() {
    this.db.query("SELECT 1 FROM bookings LIMIT 1").get();
    return true;
  }

  find(id: string) {
    const row = this.db
      .query<Booking, [string]>(
        "SELECT id,room,subject,startsAt,endsAt,cancelledAt FROM bookings WHERE id=?",
      )
      .get(id);
    if (!row) throw HttpException.notFound({ code: "BOOKING_NOT_FOUND" });
    return row;
  }

  list(room: string, day: string) {
    const from = Date.parse(day + "T00:00:00Z");
    return (
      this.db
        // Only the last active slot before midnight can extend into this day.
        .query<Booking, [string, string, number, number, number, number]>(
          `SELECT id,room,subject,startsAt,endsAt,cancelledAt
        FROM bookings WHERE cancelledAt IS NULL AND room=?
        AND startsAt >= COALESCE((
          SELECT startsAt FROM bookings WHERE cancelledAt IS NULL AND room=? AND startsAt<?
          ORDER BY startsAt DESC LIMIT 1
        ),?)
        AND startsAt<? AND endsAt>? ORDER BY startsAt`,
        )
        .all(room, room, from, from, from + 86400000, from)
    );
  }

  private async write<T>(operation: () => T): Promise<T> {
    const deadline = performance.now() + 750;
    let delay = 5;
    for (;;) {
      try {
        return operation();
      } catch (error) {
        const remaining = deadline - performance.now();
        if (
          !(error instanceof SQLiteError) ||
          error.code !== "SQLITE_BUSY" ||
          remaining <= 0
        )
          throw error;
        // The transaction has exited. Never sleep while holding a write lock.
        await Bun.sleep(Math.min(delay, remaining));
        delay = Math.min(delay * 2, 50);
      }
    }
  }

  reserve(key: string, period: Period) {
    // Recheck the key and interval under the same immediate write transaction.
    const transaction = this.db.transaction(this.insert.bind(this));
    return this.write(() => transaction.immediate(key, period));
  }

  private insert(key: string, period: Period) {
    const { room, startsAt, endsAt, subject } = period;
    const match = this.db
      .query<{ id: string }, [string]>("SELECT id FROM bookings WHERE key=?")
      .get(key);
    if (match) {
      const booking = this.find(match.id);
      if (
        booking.room !== room ||
        booking.startsAt !== startsAt ||
        booking.endsAt !== endsAt ||
        booking.subject !== subject
      )
        throw HttpException.conflict({ code: "IDEMPOTENCY_CONFLICT" });
      return { booking, created: false };
    }
    // Active slots are disjoint per room. The last one starting before the
    // requested end also has the latest end among all possible conflicts.
    const previous = this.db
      .query<{ endsAt: number }, [string, number]>(
        `SELECT endsAt FROM bookings WHERE cancelledAt IS NULL AND room=? AND startsAt<?
        ORDER BY startsAt DESC LIMIT 1`,
      )
      .get(room, endsAt);
    if (previous && previous.endsAt > startsAt)
      throw HttpException.conflict({ code: "ROOM_BUSY" });
    const id = crypto.randomUUID();
    this.db.run(
      "INSERT INTO bookings(id,key,room,subject,startsAt,endsAt) VALUES(?,?,?,?,?,?)",
      [id, key, room, subject, startsAt, endsAt],
    );
    return { booking: this.find(id), created: true };
  }

  cancel(id: string) {
    this.find(id);
    return this.write(() => {
      this.db.run(
        "UPDATE bookings SET cancelledAt=? WHERE id=? AND cancelledAt IS NULL",
        [Date.now(), id],
      );
    });
  }
}

export class CalendarProbe extends Probe {
  static readonly inject = [Calendar];
  constructor(private readonly calendar: Calendar) {
    super();
  }
  check() {
    return this.calendar.healthy();
  }
}
