import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const hotels = ["alba", "luna"] as const;
export type Hotel = (typeof hotels)[number];

export class Dataset {
  static readonly maximum = 5000;
  static readonly days = 365;
  private static readonly dates = Array.from(
    { length: Dataset.days },
    (_, day) => new Date(Date.UTC(2025, 0, day + 1)).toISOString().slice(0, 10),
  );

  constructor(
    private readonly root: string,
    private readonly count = Dataset.maximum,
  ) {
    if (!Number.isInteger(count) || count < 1 || count > Dataset.maximum)
      throw new RangeError("Expected 1 to 5000 reports per hotel");
  }

  static digest(body: string | Uint8Array) {
    return createHash("sha256").update(body).digest("hex");
  }

  // A deterministic, independent stream for each hotel and forecast.
  report(hotel: Hotel, id: number) {
    let state = id + (hotel === "alba" ? 0 : Dataset.maximum);
    const capacity = hotel === "alba" ? 180 : 165;
    let roomNights = 0;
    let revenueCents = 0;
    const days = [];
    for (const date of Dataset.dates) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const soldRooms = 60 + (state % (capacity - 59));
      const roomRevenueCents = soldRooms * (8500 + ((state >>> 8) % 12000));
      days.push({
        date,
        capacity,
        soldRooms,
        cancellations: (state >>> 16) % 15,
        roomRevenueCents,
        ancillaryCents: soldRooms * (500 + ((state >>> 12) % 1800)),
      });
      roomNights += soldRooms;
      revenueCents += roomRevenueCents;
    }
    const summary = {
      hotel,
      id,
      asOf: "2025-01-01",
      roomNights,
      revenueCents,
      occupancyBps: Math.round(
        (roomNights * 10000) / (capacity * Dataset.days),
      ),
    };
    return { summary, days };
  }

  async generate() {
    // Refuse to overwrite any existing archive, even an empty directory.
    await mkdir(this.root);
    let bytes = 0;
    for (const hotel of hotels) {
      const directory = join(this.root, hotel);
      await mkdir(directory);
      const summaries = [];
      const details = [];
      for (let id = 1; id <= this.count; id++) {
        const report = this.report(hotel, id);
        const body = JSON.stringify(report);
        await writeFile(join(directory, id + ".json"), body);
        bytes += Buffer.byteLength(body);
        summaries.push(report.summary);
        details.push(Dataset.digest(body));
      }
      const index = JSON.stringify(summaries);
      const manifest = JSON.stringify({
        hotel,
        index: Dataset.digest(index),
        details,
      });
      await writeFile(join(directory, "index.json"), index);
      await writeFile(join(directory, "manifest.json"), manifest);
      bytes += Buffer.byteLength(index) + Buffer.byteLength(manifest);
    }
    const reports = hotels.length * this.count;
    return { reports, days: reports * Dataset.days, bytes };
  }
}

export type Summary = ReturnType<Dataset["report"]>["summary"];
