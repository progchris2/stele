import { ConfigService } from "stele-core";
import { DatabaseService } from "stele-database";

export class ResourceDatabase extends DatabaseService {
  constructor(config: ConfigService) {
    super(new ConfigService({ DATABASE_URL: config.get("DATABASE_URL", "sqlite://./app.sqlite") }));
  }
}
