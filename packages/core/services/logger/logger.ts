import type {
  LogContext,
  LoggerContract,
} from "@stele/services/logger/logger.contract";

export class Logger implements LoggerContract {
  constructor(private readonly adapter: LoggerContract) {}

  log(message: string, context?: LogContext): void {
    this.adapter.log(message, context);
  }

  debug(message: string, context?: LogContext): void {
    this.adapter.debug(message, context);
  }

  info(message: string, context?: LogContext): void {
    this.adapter.info(message, context);
  }

  warn(message: string, context?: LogContext): void {
    this.adapter.warn(message, context);
  }

  error(message: string, error?: unknown, context?: LogContext): void {
    this.adapter.error(message, error, context);
  }
}
