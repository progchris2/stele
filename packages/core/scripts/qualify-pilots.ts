import { execFileSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Distribution,
  RedisFixture,
  Server,
  image,
  output,
  names,
} from "./pilot-runtime";

class Exercise {
  private readonly primary: Server;
  private readonly secondary: Server;
  private readonly vigie: Server;
  private readonly access = { Authorization: "Bearer " + randomUUID() };
  private readonly readings = "/stations/north/readings";
  constructor(
    stage: string,
    redisUrl: string,
    private readonly redis: RedisFixture,
  ) {
    const env = {
      API_TOKEN: this.access.Authorization.slice(7),
      BOOKING_DB: join(stage, "shared.sqlite"),
    };
    this.primary = new Server(join(stage, "atelier"), env);
    this.secondary = new Server(join(stage, "atelier"), env);
    this.vigie = new Server(join(stage, "vigie"), {
      REDIS_URL: redisUrl,
      REDIS_PREFIX: randomUUID(),
      API_TOKEN: randomUUID(),
    });
  }
  private async burst(repeated: boolean) {
    const body = {
      subject: "Dessin",
      room: repeated ? "loft" : "studio",
      startsAt: "2028-04-04T10:00:00Z",
      minutes: 60,
    };
    const results = await Promise.all(
      Array.from({ length: 32 }, async (_, index) => {
        const server = index % 2 ? this.primary : this.secondary;
        const response = await server.post("/bookings", body, {
          "Idempotency-Key": repeated ? "shared-key" : "reserve-" + index,
        });
        const data = (await response.json()) as { id?: string };
        return { id: data.id, status: response.status };
      }),
    );
    const counts = { created: 0, conflict: 0, replayed: 0 };
    for (const result of results) {
      if (result.status === 201) counts.created++;
      else if (result.status === 409) counts.conflict++;
      else if (result.status === 200) counts.replayed++;
      else assert.fail("Unexpected booking status " + result.status);
    }
    assert.deepEqual(counts, {
      created: 1,
      conflict: repeated ? 0 : 31,
      replayed: repeated ? 31 : 0,
    });
    const ids = new Set(
      results.filter((r) => r.status !== 409).map((r) => r.id),
    );
    assert.equal(ids.size, 1);
    const id = [...ids][0];
    assert.ok(id);
    return { counts, id };
  }
  private async measure() {
    const ids = await Promise.all(
      Array.from({ length: 40 }, async (_, index) => {
        const response = await this.vigie.post(this.readings, {
          temperature: index,
          humidity: 57,
        });
        assert.equal(response.status, 201);
        return ((await response.json()) as { id: string }).id;
      }),
    );
    assert.equal(new Set(ids).size, 40);
    const stored = await this.history();
    assert.deepEqual(new Set(stored), new Set(ids));
    return stored;
  }
  private async history() {
    const response = await this.vigie.get(this.readings + "?limit=50");
    assert.equal(response.status, 200);
    return ((await response.json()) as { id: string }[]).map((row) => row.id);
  }
  private async outage(id: string, measurements: string[]) {
    const snapshot = await this.vigie.get("/stations/north/snapshot");
    assert.equal(snapshot.status, 200);
    const { samples, cursor } = (await snapshot.json()) as {
      samples: { id: string }[];
      cursor: string;
    };
    assert.deepEqual(
      samples.map((sample) => sample.id),
      measurements.slice(0, 20),
    );
    assert.ok(cursor && cursor !== measurements[0]);
    const stream = await this.vigie.get(
      "/stations/north/events?v=2&after=" + encodeURIComponent(cursor),
    );
    assert.equal(stream.status, 200);
    const events = stream.text();
    this.redis.pause();
    try {
      const [live, ready, recent, booking] = await Promise.all([
        this.vigie.get("/health/live"),
        this.vigie.get("/health/ready"),
        this.vigie.get(this.readings),
        this.primary.get("/bookings/" + id, this.access),
      ]);
      const statuses = {
        live: live.status,
        ready: ready.status,
        history: recent.status,
        atelier: booking.status,
      };
      assert.deepEqual(statuses, {
        live: 200,
        ready: 503,
        history: 503,
        atelier: 200,
      });
      assert.equal(recent.headers.get("retry-after"), "1");
      assert.match(
        await events,
        /^(?::[^\n]*\n\n)*event: unavailable\ndata: \{\}\n\n$/,
      );
      return { ...statuses, stream: "unavailable" };
    } finally {
      this.redis.resume();
    }
  }
  private async stream(previous: string, latest: string) {
    const response = await this.vigie.get("/stations/north/events", {
      "Last-Event-ID": previous,
    });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    try {
      let message = "";
      while (!message.includes("event: reading")) {
        const part = await reader.read();
        assert.ok(!part.done);
        message += new TextDecoder().decode(part.value);
      }
      assert.ok(message.includes("id: " + latest + "\n"));
      assert.ok(!message.includes("id: " + previous + "\n"));
      const start = performance.now();
      const [, part] = await Promise.all([this.vigie.stop(), reader.read()]);
      assert.equal(part.done, true);
      return Math.round(performance.now() - start);
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  async run() {
    let report;
    let stopped;
    try {
      await this.primary.start();
      await this.secondary.start();
      await this.vigie.start();
      const [conflicts, measurements] = await Promise.all([
        this.burst(false),
        this.measure(),
      ]);
      const shared = await this.burst(true);
      await this.primary.stop();
      await this.secondary.stop();
      await this.primary.start();
      for (const { id } of [conflicts, shared]) {
        const record = await this.primary.get("/bookings/" + id, this.access);
        assert.equal(((await record.json()) as { id: string }).id, id);
      }
      console.log(
        "Concurrent bookings, idempotency, restart and readings passed",
      );
      const duringPause = await this.outage(conflicts.id, measurements);
      for (let attempt = 0; attempt < 30; attempt++) {
        if ((await this.vigie.get("/health/ready")).status === 200) break;
        await Bun.sleep(100);
      }
      assert.equal((await this.vigie.get("/health/ready")).status, 200);
      assert.deepEqual(await this.history(), measurements);
      const shutdownMs = await this.stream(measurements[1]!, measurements[0]!);
      await this.vigie.start();
      assert.deepEqual(await this.history(), measurements);
      const secondShutdownMs = await this.stream(
        measurements[1]!,
        measurements[0]!,
      );
      report = {
        atelier: {
          processes: 2,
          competing: conflicts.counts,
          sameKey: shared.counts,
          persistedAfterRestart: 2,
        },
        vigie: {
          distinctReadings: measurements.length,
          duringPause,
          recoveredReady: 200,
          retainedAfterRestart: measurements.length,
          sseResumed: true,
          sigtermToExitMs: [shutdownMs, secondShutdownMs],
          exitCodes: [0, 0],
        },
      };
    } finally {
      stopped = await Promise.allSettled([
        this.primary.stop(),
        this.secondary.stop(),
        this.vigie.stop(),
      ]);
    }
    // Keep the original assertion if both the scenario and shutdown fail.
    for (const result of stopped)
      if (result.status === "rejected") throw result.reason;
    return report;
  }
}

const stage = await mkdtemp(join(tmpdir(), "stele-pilots-"));
const distribution = new Distribution(stage);
const redis = new RedisFixture();
try {
  const prepare = process.argv.includes("--prepare");
  const checksums = await distribution.create(prepare);
  if (prepare)
    console.log("Prepared all projects and standalone archives in dist/pilots");
  else {
    let report;
    try {
      const redisUrl = await redis.start();
      execFileSync(
        process.execPath,
        [
          "--bun",
          "vitest",
          "run",
          "packages/stele-redis/tests/redis.integration.test.ts",
        ],
        {
          cwd: join(import.meta.dirname, "../../.."),
          env: { ...process.env, STELE_TEST_REDIS_URL: redisUrl },
          timeout: 30_000,
          stdio: "inherit",
        },
      );
      for (const name of names) await distribution.install(name, redisUrl);
      report = await new Exercise(stage, redisUrl, redis).run();
    } finally {
      await redis.stop();
    }
    const evidence = {
      date: new Date().toISOString(),
      bun: Bun.version,
      platform: process.platform,
      arch: process.arch,
      redisImage: image,
      checksums,
      isolatedProjects: names,
      checks: [
        "shared Redis quotas and expiration",
        "frozen install",
        "audit",
        "installed sources",
        "tsc",
        "bun test",
        "openapi",
      ],
      ...report,
      redisRemoved: true,
    };
    const json = JSON.stringify(evidence, null, 2);
    await writeFile(join(output, "results.json"), json + "\n");
    console.log(json);
  }
} finally {
  await rm(stage, { recursive: true, force: true });
}
