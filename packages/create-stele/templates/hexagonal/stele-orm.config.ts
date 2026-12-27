import type { OrmConfig } from "stele-orm";
import { UserEntity } from "./src/infrastructure/persistence/entities/UserEntity";

const url = process.env.DATABASE_URL ?? "sqlite://./app.sqlite";
export default {
  entities: [UserEntity],
  directory: "./migrations",
  dialect: url.startsWith("mysql://")
    ? "mysql"
    : url.startsWith("postgres")
      ? "postgres"
      : "sqlite",
} satisfies OrmConfig;
