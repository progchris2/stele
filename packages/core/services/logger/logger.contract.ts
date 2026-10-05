export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogContext = Readonly<Record<string, unknown>>;

export type LogEntry = Readonly<{
  timestamp: string;
  level: LogLevel;
  message: string;
  context?: LogContext;
}>;

export interface LoggerContract {
  log(message: string, context?: LogContext): void;
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, error?: unknown, context?: LogContext): void;
}
