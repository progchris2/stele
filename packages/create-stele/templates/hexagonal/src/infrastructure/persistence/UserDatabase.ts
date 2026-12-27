import { ConfigService } from "stele-core";
import { DatabaseService } from "stele-database";
import { migrate } from "./migrate";

export class UserDatabase extends DatabaseService {
  private readonly url: string;

  constructor(config: ConfigService) {
    const url = config.get("DATABASE_URL", "sqlite://./app.sqlite");
    super(new ConfigService({ DATABASE_URL: url }));
    this.url = url;
  }

  override async start() {
    await super.start();
    await migrate(this, this.url);
  }
}
