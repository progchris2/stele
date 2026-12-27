// Review the SQL and DATABASE_URL before running this file.
import { ConfigService } from "stele-core";
import { DatabaseService } from "stele-database";

const url = process.env.DATABASE_URL ?? "sqlite://./app.sqlite";
const dialect = url.startsWith("mysql://") ? "mysql" : url.startsWith("postgres") ? "postgres" : "sqlite";
const file = Bun.file(new URL("./" + dialect + "/create_{{table}}.sql", import.meta.url));
if (!await file.exists()) throw new Error("Generate and review the {{table}} migration for " + dialect + " first");
const sql = await file.text();
const db = new DatabaseService(new ConfigService({ DATABASE_URL: url }));
await db.start();
try {
  if (db.dialect !== dialect) throw new Error("SQL dialect mismatch");
  await db.query(sql);
} finally {
  await db.stop();
}
