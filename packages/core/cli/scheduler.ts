import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Service } from "../application/components";
import type { ScheduledTask } from "../resources/lifecycle";
import { ConfigService } from "../services/config.service";
import {
  describeTick,
  scheduleCheck,
  ScheduleLoop,
  type ScheduleResult,
} from "@progchris/stele-cli/scheduler";

/** Register explicitly in the application's singleton services. */
export class CleanupScheduler extends Service implements ScheduledTask {
  static readonly inject = [ConfigService] as const;
  readonly name = "migration-cleanup";
  private readonly loop: ScheduleLoop<ScheduleResult>;

  constructor(config: ConfigService) {
    super();
    const env = { ...process.env };
    for (const key of [
      "PERSISTENCE_DRIVER",
      "DATABASE_URL",
      "MONGODB_URL",
      "STELE_SCHEDULER_URL",
      "STELE_SCHEDULER_SERVER_ID",
    ]) {
      const value = config.get(key);
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    const cwd = process.cwd();
    const check = scheduleCheck(cwd, env, () => {
      // Bundled applications can resolve their direct Core dependency even
      // under isolated installs where transitive packages are not hoisted.
      const entry = createRequire(join(cwd, "package.json")).resolve(
        "stele-core/scheduler",
      );
      return [
        join(dirname(entry), "../bin/stele.ts"),
        "migration:schedule",
        "--once",
        "--json",
      ];
    });
    this.loop = new ScheduleLoop(check, (event) => {
      process.stderr.write(describeTick(event) + "\n");
    });
  }

  override async start() {
    this.loop.start();
  }
  override stop() {
    return this.loop.stop();
  }
}
