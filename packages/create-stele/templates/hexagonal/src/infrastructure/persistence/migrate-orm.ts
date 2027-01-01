import type { DatabaseService } from "stele-database";

export async function migrate(db: DatabaseService, url: string) {
  // A separate CLI process cannot access the current in-memory connection.
  if (url === "sqlite://:memory:" || url === ":memory:") {
    const script = new URL(
      "../../../migrations/sqlite/000001_users/up.sql",
      import.meta.url,
    );
    await db.query(await Bun.file(script).text());
    return;
  }

  // Bootstrap only the bundled baseline. Apply later versions explicitly.
  const tables: Record<string, string> = {
    sqlite:
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='stele_migrations'",
    postgres: "SELECT 1 WHERE to_regclass('stele_migrations') IS NOT NULL",
    mysql:
      "SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='stele_migrations'",
  };
  const history = tables[db.dialect];
  if (!history) throw new Error("Unsupported SQL dialect");
  if ((await db.query(history)).rows.length) {
    const applied = await db.query(
      "SELECT name, state FROM stele_migrations WHERE version=1",
    );
    if (
      applied.rows[0]?.name !== "users" ||
      applied.rows[0].state !== "applied"
    )
      throw new Error(
        "Check the migration history with bun run stele migration:status --persistence orm",
      );
    return;
  }
  await Bun.$`bun run stele migration:up --persistence orm --steps 1`
    .env({ ...process.env, DATABASE_URL: url })
    .quiet();
}
