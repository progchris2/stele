import type { ConfigService } from "../config.service";
import {
  PinoLoggerAdapter,
  type PinoLoggerAdapterOptions,
} from "./logger.adapter";
import type { LogLevel } from "./logger.contract";
import { Logger } from "./logger";

const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

export function createLogger(
  config: ConfigService,
  options: Pick<PinoLoggerAdapterOptions, "destination"> = {},
): Logger {
  const level = toLogLevel(config.get("LOG_LEVEL", "info"));
  const prettyOutput = config.get("NODE_ENV", "development") !== "production";
  const adapter = new PinoLoggerAdapter({
    level,
    pretty: prettyOutput,
    safe: !prettyOutput,
    colorize: !config.has("NO_COLOR"),
    ...(options.destination ? { destination: options.destination } : {}),
  });

  return new Logger(adapter);
}

function toLogLevel(value: string): LogLevel {
  return LOG_LEVELS.includes(value as LogLevel) ? (value as LogLevel) : "info";
}
