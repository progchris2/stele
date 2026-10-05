import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Pool } from "pg";
import { GenericContainer, Wait } from "testcontainers";
import { expect, it } from "vitest";
import { PrismaService } from "@/modules/database/prisma/prisma.service";
import { CacheService } from "@/modules/database/redis/cache-service";
import Redis from "ioredis";
import { Readiness } from "../services/readiness";
import operations from "../../../prisma/migrations/app/20260927T0959_init_auth_schema/ops.json";

const exec = promisify(execFile);
it("real PostgreSQL schema and Redis outages fail closed within budget and recover", async () => {
  const pg = await new GenericContainer("postgres:17-alpine")
    .withEnvironment({
      POSTGRES_USER: "o4",
      POSTGRES_PASSWORD: "synthetic",
      POSTGRES_DB: "o4",
    })
    .withExposedPorts(5432)
    .withWaitStrategy(
      Wait.forLogMessage("database system is ready to accept connections", 2),
    )
    .start();
  let redisContainer;
  let db: PrismaService | undefined;
  let cache: CacheService | undefined;
  let pool: Pool | undefined;
  const paused = new Set<string>();
  try {
    redisContainer = await new GenericContainer("redis:7-alpine")
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage("Ready to accept connections"))
      .start();
    const url = `postgresql://o4:synthetic@${pg.getHost()}:${pg.getMappedPort(5432)}/o4`;
    pool = new Pool({ connectionString: url });
    const production = new PrismaService(true, url);
    try {
      await expect(production.start()).rejects.toThrow(
        "Database startup validation failed",
      );
    } finally {
      await production.stop();
    }
    db = new PrismaService(false, url);
    await db.start();
    const redis = new Redis(
      redisContainer.getMappedPort(6379),
      redisContainer.getHost(),
      {
        lazyConnect: true,
        enableOfflineQueue: false,
        commandTimeout: 2000,
        autoResendUnfulfilledCommands: false,
      },
    );
    redis.on("error", () => {});
    cache = new CacheService(redis);
    await cache.start();
    const health = new Readiness(
      [() => db!.probe(), () => cache!.probe()],
      150,
      0,
    );
    expect((await health.ready()).status).toBe(503); // Fresh DB has no migrations.
    for (const operation of operations)
      for (const statement of operation.execute)
        await pool.query(
          statement.sql,
          "params" in statement ? statement.params : [],
        );
    expect((await health.ready()).status).toBe(200);
    await pool.query(
      "ALTER TABLE human_profiles RENAME COLUMN email TO missing_email",
    );
    expect((await health.ready()).status).toBe(503);
    await pool.query(
      "ALTER TABLE human_profiles RENAME COLUMN missing_email TO email",
    );
    expect((await health.ready()).status).toBe(200);
    for (const id of [pg.getId(), redisContainer.getId()]) {
      await exec("docker", ["pause", id], { timeout: 10000 });
      paused.add(id);
      const start = Date.now();
      const responses = await Promise.all(
        Array.from({ length: 30 }, () => health.ready()),
      );
      expect(Date.now() - start).toBeLessThan(600);
      expect(responses.every((r) => r.status === 503)).toBe(true);
      expect(health.live().status).toBe(200);
      await exec("docker", ["unpause", id], { timeout: 10000 });
      paused.delete(id);
      await expect
        .poll(async () => (await health.ready()).status, { timeout: 6000 })
        .toBe(200);
    }
  } finally {
    for (const id of paused)
      await exec("docker", ["unpause", id], { timeout: 10000 });
    await cache?.stop();
    await db?.stop();
    await pool?.end();
    await redisContainer?.stop();
    await pg.stop();
  }
});
