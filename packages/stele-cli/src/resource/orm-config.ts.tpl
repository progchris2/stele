import type { OrmConfig } from "stele-orm";
import { {{name}}Entity } from "{{ormEntityPath}}";

const url = process.env.DATABASE_URL ?? "sqlite://./app.sqlite";
export default {
  entities: [{{name}}Entity],
  directory: "./migrations",
  dialect: url.startsWith("mysql://") ? "mysql" : url.startsWith("postgres") ? "postgres" : "sqlite",
} satisfies OrmConfig;
