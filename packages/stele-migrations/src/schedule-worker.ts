// Run one check in a dedicated process, including when no CLI is installed.
import { scheduleCommand } from "./migration-schedule";

process.stdout.write((await scheduleCommand(["--once", "--json"])) + "\n");
