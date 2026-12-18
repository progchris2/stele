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

type Reservation = { booking: Booking; created: boolean };
type PendingReservation = {
  key: string;
  period: Period;
  deadline: number;
  result: PromiseWithResolvers<Reservation>;
};

export class Calendar extends Service {
  static readonly inject = [ConfigService];
  private connection?: Database;
  private readonly pending: PendingReservation[] = [];
  private draining: Promise<void> | undefined;
  private commit?: (
    requests: PendingReservation[],
  ) => (Reservation | HttpException)[];
  private stopping = false;
  private windowMs = 0;
  private lastArrival = -Infinity;
  constructor(private readonly config: ConfigService) {
    super();
  }
  private get db() {
    if (!this.connection) throw HttpException.serviceUnavailable(1);
    return this.connection;
  }
  override async start() {
    const file = this.config.get("BOOKING_DB", "atelier.sqlite");
    this.windowMs = file === ":memory:" ? 0 : 5;
    this.connection = new Database(file, { create: true, strict: true });
    this.db.run("PRAGMA busy_timeout=2000");
    this.db.run("PRAGMA journal_mode=WAL");
    this.db.run("PRAGMA synchronous=FULL");
    // Checkpoint more often to spread work across smaller portions of the WAL.
    this.db.run("PRAGMA wal_autocheckpoint=256");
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
    this.commit = this.db.transaction(this.batch.bind(this)).immediate;
    this.stopping = false;
  }
  override async stop() {
    this.stopping = true;
    await this.draining;
    delete this.commit;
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

  private async write<T>(
    operation: () => T,
    deadline = performance.now() + 750,
  ): Promise<T> {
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

  async reserve(key: string, period: Period) {
    if (!this.commit || this.stopping || this.pending.length >= 128)
      throw HttpException.serviceUnavailable(1, { code: "CALENDAR_BUSY" });
    const now = performance.now();
    const busy = now - this.lastArrival < this.windowMs;
    this.lastArrival = now;
    const result = Promise.withResolvers<Reservation>();
    this.pending.push({
      key,
      period,
      result,
      deadline: now + 750,
    });
    this.draining ??= this.drain(busy);
    return result.promise;
  }

  private async drain(busy: boolean) {
    // Defer one microtask so simultaneous callers always share a transaction.
    // Only wait for more writes when arrivals are closer than the disk batch window.
    if (busy) await Bun.sleep(this.windowMs);
    else await Promise.resolve();
    while (this.pending.length) {
      const requests = this.pending.splice(0, 32);
      const deadline = requests[0]!.deadline;
      try {
        const results = await this.write(
          () => this.commit!(requests),
          deadline,
        );
        // Never expose an id before SQLite commits the entire transaction.
        for (const [index, outcome] of results.entries()) {
          const { result } = requests[index]!;
          if (outcome instanceof HttpException) result.reject(outcome);
          else result.resolve(outcome);
        }
      } catch (error) {
        for (const request of requests) request.result.reject(error);
      }
    }
    this.draining = undefined;
  }

  private batch(requests: PendingReservation[]) {
    // Conflicts are values until commit. Any SQL exception aborts the whole batch.
    return requests.map(({ key, period }) => this.insert(key, period));
  }

  private insert(key: string, period: Period) {
    const { room, startsAt, endsAt, subject } = period;
    const existing = this.db
      .query<Booking, [string]>(
        "SELECT id,room,subject,startsAt,endsAt,cancelledAt FROM bookings WHERE key=?",
      )
      .get(key);
    if (existing) {
      if (
        existing.room !== room ||
        existing.startsAt !== startsAt ||
        existing.endsAt !== endsAt ||
        existing.subject !== subject
      )
        return HttpException.conflict({ code: "IDEMPOTENCY_CONFLICT" });
      return { booking: existing, created: false };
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
      return HttpException.conflict({ code: "ROOM_BUSY" });
    const booking = this.db
      .query<Booking, [string, string, string, string, number, number]>(
        `INSERT INTO bookings(id,key,room,subject,startsAt,endsAt) VALUES(?,?,?,?,?,?)
       RETURNING id,room,subject,startsAt,endsAt,cancelledAt`,
      )
      // Time-ordered UUIDs keep inserts near the end of the primary-key index.
      .get(Bun.randomUUIDv7(), key, room, subject, startsAt, endsAt)!;
    return { booking, created: true };
  }

  cancel(id: string) {
    this.find(id);
    return this.write(() => {
      this.db
        .query(
          "UPDATE bookings SET cancelledAt=? WHERE id=? AND cancelledAt IS NULL",
        )
        .run(Date.now(), id);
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
