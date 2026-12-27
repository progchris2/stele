import type { DatabaseService } from "stele-database";

export async function migrate(db: DatabaseService, _url: string) {
  const script = new URL("../../../migrations/001_users.sql", import.meta.url);
  await db.query(await Bun.file(script).text());
}
