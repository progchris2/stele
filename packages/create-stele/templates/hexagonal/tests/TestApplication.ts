import { ConfigService } from "stele-core";
import { Application } from "../src/Application";

export class TestApplication extends Application {
  constructor() {
    super({ config: new ConfigService({ PERSISTENCE_DRIVER: "memory" }) });
  }
}
