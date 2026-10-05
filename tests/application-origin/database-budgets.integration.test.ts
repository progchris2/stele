import { GenericContainer, Wait } from "testcontainers";
import { expect, it } from "vitest";
import { createDatabasePool } from "@/modules/database/prisma/db";

it("PROD-O6: actual PostgreSQL cancels slow SQL and bounds exhausted pool acquisition", async () => {
  const database = await new GenericContainer("postgres:17-alpine")
    .withEnvironment({ POSTGRES_USER: "budget", POSTGRES_PASSWORD: "fixture-only", POSTGRES_DB: "budget" })
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forLogMessage("database system is ready to accept connections", 2))
    .start();
  const pool = createDatabasePool(`postgresql://budget:fixture-only@${database.getHost()}:${database.getMappedPort(5432)}/budget`);
  try {
    const started = Date.now();
    await expect(pool.query("SELECT pg_sleep(10)")).rejects.toMatchObject({ code: "57014" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((await pool.query("SELECT 1 AS ok")).rows[0].ok).toBe(1);
    const clients = await Promise.all(Array.from({ length: 10 }, () => pool.connect()));
    try {
      expect(pool.totalCount).toBe(10);
      const waiting = pool.connect();
      const rejection = expect(waiting).rejects.toThrow();
      expect(pool.waitingCount).toBe(1);
      const acquisition = Date.now();
      await rejection;
      expect(Date.now() - acquisition).toBeLessThan(3_000);
      expect(pool.waitingCount).toBe(0);
    } finally { clients.forEach((client) => client.release()); }
  } finally { await pool.end(); await database.stop(); }
});
