import { infoEnabled } from "./logger.contract";
import type {
  LogContext,
  LogEntry,
  LogLevel,
  LoggerContract,
} from "./logger.contract";

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export class InMemoryLoggerAdapter implements LoggerContract {
  readonly entries: LogEntry[] = [];

  constructor(
    private readonly minimumLevel: LogLevel = "info",
    private readonly onEntry?: (entry: LogEntry) => void,
  ) {}

  log(message: string, context?: LogContext): void {
    this.info(message, context);
  }

  debug(message: string, context?: LogContext): void {
    this.write("debug", message, context);
  }

  [infoEnabled](): boolean {
    if (this.info !== InMemoryLoggerAdapter.prototype.info) return true;
    return LOG_LEVEL_PRIORITY[this.minimumLevel] <= LOG_LEVEL_PRIORITY.info;
  }

  info(message: string, context?: LogContext): void {
    this.write("info", message, context);
  }

  warn(message: string, context?: LogContext): void {
    this.write("warn", message, context);
  }

  error(message: string, error?: unknown, context?: LogContext): void {
    this.write("error", message, {
      ...context,
      ...(error === undefined ? {} : { error: serializeError(error) }),
    });
  }

  private write(level: LogLevel, message: string, context?: LogContext): void {
    if (LOG_LEVEL_PRIORITY[level] < LOG_LEVEL_PRIORITY[this.minimumLevel])
      return;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(context && Object.keys(context).length > 0 ? { context } : {}),
    };
    this.entries.push(entry);
    this.onEntry?.(entry);
  }
}

type SerializedError =
  | string
  | Readonly<{
      name: string;
      message: string;
      stack?: string;
    }>;

function serializeError(error: unknown): SerializedError {
  if (!(error instanceof Error)) return String(error);
  return {
    name: error.name,
    message: error.message,
    ...(error.stack ? { stack: error.stack } : {}),
  };
}
