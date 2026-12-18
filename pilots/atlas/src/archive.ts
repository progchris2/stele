import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ConfigService,
  HttpException,
  type Inject,
  Probe,
  Service,
} from "stele-core";
import { z } from "zod";
import { Dataset, hotels, type Hotel, type Summary } from "./dataset";

const checksum = z.string().regex(/^[0-9a-f]{64}$/);
const manifest = z.strictObject({
  hotel: z.enum(hotels),
  index: checksum,
  details: z.array(checksum).min(1).max(Dataset.maximum),
});
const summaries = z
  .array(
    z.strictObject({
      hotel: z.enum(hotels),
      id: z.int().positive(),
      asOf: z.iso.date(),
      roomNights: z.int().nonnegative(),
      revenueCents: z.int().nonnegative(),
      occupancyBps: z.int().min(0).max(10000),
    }),
  )
  .max(Dataset.maximum);

class HotelArchive {
  private constructor(
    private readonly directory: string,
    private readonly hashes: z.infer<typeof manifest>,
    private readonly entries: Summary[],
  ) {}

  static async open(root: string, hotel: Hotel) {
    const directory = join(root, hotel);
    const hashes = manifest.parse(
      await Bun.file(join(directory, "manifest.json")).json(),
    );
    if (hashes.hotel !== hotel) throw new Error("Wrong hotel in manifest");
    const index = await this.read(join(directory, "index.json"), hashes.index);
    const entries = summaries.parse(JSON.parse(index.toString("utf8")));
    if (
      entries.length !== hashes.details.length ||
      entries.some((row, i) => row.hotel !== hotel || row.id !== i + 1)
    )
      throw new Error("Invalid report index");
    return new HotelArchive(directory, hashes, entries);
  }

  private static async read(path: string, expected: string) {
    try {
      const body = await readFile(path);
      if (Dataset.digest(body) === expected) return body;
    } catch {
      // Do not expose filesystem details to the client.
    }
    throw HttpException.serviceUnavailable(1, { code: "ARCHIVE_UNAVAILABLE" });
  }

  detail(id: number) {
    const digest = this.hashes.details[id - 1];
    if (!digest) throw HttpException.notFound({ code: "REPORT_NOT_FOUND" });
    return HotelArchive.read(join(this.directory, id + ".json"), digest);
  }

  all() {
    return HotelArchive.read(
      join(this.directory, "index.json"),
      this.hashes.index,
    );
  }

  page(page: number, limit: number) {
    const offset = (page - 1) * limit;
    return {
      page,
      limit,
      total: this.entries.length,
      items: this.entries.slice(offset, offset + limit),
    };
  }
}

export class Archives extends Service {
  static readonly inject = [ConfigService] as const satisfies Inject<
    typeof Archives
  >;
  private readonly archives = new Map<Hotel, HotelArchive>();

  constructor(private readonly config: ConfigService) {
    super();
  }

  override async start() {
    const root = this.config.get("ATLAS_DIR", "data");
    for (const hotel of hotels)
      this.archives.set(hotel, await HotelArchive.open(root, hotel));
  }

  override async stop() {
    this.archives.clear();
  }

  forHotel(hotel: Hotel) {
    const archive = this.archives.get(hotel);
    if (!archive) throw HttpException.serviceUnavailable(1);
    return archive;
  }
}

export class ArchiveProbe extends Probe {
  static readonly inject = [Archives] as const satisfies Inject<
    typeof ArchiveProbe
  >;
  constructor(private readonly archives: Archives) {
    super();
  }
  async check() {
    for (const hotel of hotels) {
      const archive = this.archives.forHotel(hotel);
      await archive.all();
      await archive.detail(1);
    }
    return true;
  }
}
