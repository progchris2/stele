import { expect, test } from "bun:test";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigService } from "stele-core";
import { Atlas } from "../src/application";
import { Dataset, hotels, type Hotel, type Summary } from "../src/dataset";

class Scenario {
  private readonly tokens = {
    alba: crypto.randomUUID(),
    luna: crypto.randomUUID(),
  };
  private readonly path = "/hotels/alba/reports";
  private url = "";

  private config(root: string, luna = this.tokens.luna) {
    return new ConfigService({
      ATLAS_DIR: root,
      ALBA_TOKEN: this.tokens.alba,
      LUNA_TOKEN: luna,
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      LOG_LEVEL: "error",
    });
  }

  private get(path: string, hotel?: Hotel) {
    return fetch(this.url + path, {
      headers: hotel ? { authorization: "Bearer " + this.tokens[hotel] } : {},
      signal: AbortSignal.timeout(3000),
    });
  }

  private async permissions() {
    for (const suffix of ["", "/all", "/1"]) {
      const path = this.path + suffix;
      const response = await this.get(path);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect((await this.get(path, "luna")).status).toBe(403);
      expect(
        (await this.get(path.replace("alba", "luna"), "alba")).status,
      ).toBe(403);
    }
    for (const suffix of [
      "/0",
      "/01",
      "/1.5",
      "/%2F",
      "/1?limit=100",
      "/all?limit=25",
      "?limit=0",
      "?limit=5000",
      "?limit=25&limit=50",
      "?page=-1",
      "?page=01",
      "?offset=2",
    ]) {
      expect((await this.get(this.path + suffix, "alba")).status).toBe(400);
    }
    expect((await this.get(this.path + "/102", "alba")).status).toBe(404);
  }

  private async detail(root: string, hotel: Hotel, id: number) {
    const response = await this.get(
      "/hotels/" + hotel + "/reports/" + id,
      hotel,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-type")).toContain("application/json");
    const text = await response.text();
    expect(text).toBe(await readFile(join(root, hotel, id + ".json"), "utf8"));
    const { summary, days } = JSON.parse(text);
    expect(summary).toMatchObject({ hotel, id });
    expect(days).toHaveLength(365);
    expect(days[0].date).toBe("2025-01-01");
    expect(days[364].date).toBe("2025-12-31");
    let revenue = 0;
    for (const day of days) revenue += day.roomRevenueCents;
    expect(summary.revenueCents).toBe(revenue);
    return Dataset.digest(text);
  }

  private async pagination(root: string) {
    const list = await this.get(this.path + "/all", "alba");
    expect(list.status).toBe(200);
    const raw = await list.text();
    expect(raw).toBe(await readFile(join(root, "alba/index.json"), "utf8"));
    const summaries: Summary[] = JSON.parse(raw);
    expect(summaries).toHaveLength(101);
    const first = await this.get(this.path, "alba");
    expect(await first.json()).toEqual({
      page: 1,
      limit: 50,
      total: 101,
      items: summaries.slice(0, 50),
    });
    for (const limit of [25, 50, 100]) {
      const collected: Summary[] = [];
      for (let page = 1; page <= Math.ceil(101 / limit) + 1; page++) {
        const response = await this.get(
          this.path + "?page=" + page + "&limit=" + limit,
          "alba",
        );
        const offset = (page - 1) * limit;
        const body = (await response.json()) as {
          page: number;
          limit: number;
          total: number;
          items: Summary[];
        };
        expect(body).toEqual({
          page,
          limit,
          total: 101,
          items: summaries.slice(offset, offset + limit),
        });
        collected.push(...body.items);
      }
      expect(collected).toEqual(summaries);
    }
  }

  private async fault(root: string) {
    const file = join(root, "alba/1.json");
    await rename(file, file + ".old");
    expect((await this.get("/health/live")).status).toBe(200);
    expect((await this.get("/health/ready")).status).toBe(503);
    expect((await this.get(this.path + "/1", "alba")).status).toBe(503);
    await writeFile(file, await readFile(join(root, "luna/1.json")));
    const corrupt = await this.get(this.path + "/1", "alba");
    expect(corrupt.status).toBe(503);
    expect(corrupt.headers.get("retry-after")).toBe("1");
    expect(await corrupt.text()).not.toContain("luna");
    await rename(file + ".old", file);
    expect((await this.get("/health/ready")).status).toBe(200);
  }

  reproducibility() {
    const source = new Dataset("unused");
    for (const [hotel, expected] of [
      [
        "alba",
        "073e9ea51fc8d677be0b8961f3e3acec029b72377dd06a6b16be96f08ea1a57f",
      ],
      [
        "luna",
        "44d531c21a6739089c1dd1c6d9b5f0e75add3a3d698e10f1a6e7bac4cfc6e771",
      ],
    ] as const) {
      expect(Dataset.digest(JSON.stringify(source.report(hotel, 1)))).toBe(
        expected,
      );
    }
    for (const count of [0, 1.5, 5001])
      expect(() => new Dataset("unused", count)).toThrow(RangeError);
  }

  async run() {
    const temp = await mkdtemp(join(tmpdir(), "atlas-test-"));
    const root = join(temp, "data");
    const dataset = new Dataset(root, 101);
    const app = new Atlas(this.config(root));
    try {
      expect(await dataset.generate()).toMatchObject({
        reports: 202,
        days: 73730,
      });
      await expect(dataset.generate()).rejects.toThrow();
      const duplicate = new Atlas(this.config(root, this.tokens.alba));
      await expect(duplicate.start()).rejects.toThrow();
      await app.listen(0);
      this.url = "http://127.0.0.1:" + app.port;
      expect((await this.get("/health/ready")).status).toBe(200);
      await this.permissions();
      await this.pagination(root);
      const hashes = await Promise.all(
        hotels.map((hotel) => this.detail(root, hotel, 1)),
      );
      expect(hashes[0]).not.toBe(hashes[1]);
      await this.detail(root, "luna", 101);
      await this.fault(root);
      await app.stop();
      expect(app.hasPendingWork()).toBe(false);
      await writeFile(join(root, "alba/index.json"), "[]");
      await expect(new Atlas(this.config(root)).start()).rejects.toThrow();
    } finally {
      await app.stop();
      await rm(temp, { recursive: true, force: true });
    }
  }
}

const scenario = new Scenario();
test(
  "deterministic forecasts and bounded dataset",
  scenario.reproducibility.bind(scenario),
);
test(
  "HTTP isolation, pagination, archive integrity, readiness and shutdown",
  scenario.run.bind(scenario),
);
