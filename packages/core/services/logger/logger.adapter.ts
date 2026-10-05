import pino, { type DestinationStream, type Logger as PinoLogger } from "pino";
import pretty from "pino-pretty";
import type {
  LogContext,
  LogLevel,
  LoggerContract,
} from "./logger.contract";

export type PinoLoggerAdapterOptions = Readonly<{
  level?: LogLevel;
  safe?: boolean;
  pretty?: boolean;
  colorize?: boolean;
  destination?: DestinationStream | NodeJS.WritableStream;
}>;

export class PinoLoggerAdapter implements LoggerContract {
  private readonly logger: PinoLogger;
  private readonly safe: boolean;

  constructor(options: PinoLoggerAdapterOptions = {}) {
    this.safe = options.safe ?? false;
    const destination = options.pretty
      ? pretty({
          colorize: options.colorize ?? true,
          ...(options.destination
            ? { destination: options.destination }
            : {}),
          ignore: "pid,hostname",
          singleLine: false,
          sync: true,
          translateTime: "SYS:standard",
        })
      : options.destination;

    this.logger = pino(
      {
        base: null,
        level: options.level ?? "info",
        timestamp: pino.stdTimeFunctions.isoTime,
        serializers: { err: pino.stdSerializers.err },
      },
      destination,
    );
  }

  private message(message: string): string {
    if (!this.safe) return message;
    const events: Record<string, string> = {
      "HTTP request": "http_request",
      "Unhandled HTTP request error": "http_error",
      "Server started": "server_started",
      "OIDC authorization transaction created": "authorization_created",
    };
    return events[message] ?? "application_event";
  }

  private context(context?: LogContext): LogContext {
    if (!this.safe) return context ?? {};
    const safe: Record<string, unknown> = {};
    for (const key of ["port", "durationMs", "status"] as const) {
      const value = context?.[key];
      if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
    }
    const requestId = context?.["requestId"];
    if (typeof requestId === "string" && /^[a-f0-9-]{36}$/.test(requestId)) safe["requestId"] = requestId;
    return safe;
  }

  log(message: string, context?: LogContext): void {
    this.info(message, context);
  }

  debug(message: string, context?: LogContext): void {
    this.logger.debug(this.context(context), this.message(message));
  }

  info(message: string, context?: LogContext): void {
    this.logger.info(this.context(context), this.message(message));
  }

  warn(message: string, context?: LogContext): void {
    this.logger.warn(this.context(context), this.message(message));
  }

  error(message: string, error?: unknown, context?: LogContext): void {
    if (this.safe) {
      this.logger.error({ ...this.context(context), code: "INTERNAL_ERROR" }, this.message(message));
      return;
    }
    this.logger.error(
      {
        ...context,
        ...(error instanceof Error
          ? { err: error }
          : error === undefined
            ? {}
            : { error }),
      },
      message,
    );
  }
}
