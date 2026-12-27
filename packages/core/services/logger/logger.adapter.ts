import { infoEnabled } from "./logger.contract";
import type { DestinationStream, Logger as PinoLogger } from "pino";
import {
  isSafeHttpMethod,
  isSafeRequestIdHash,
  logRequestCorrelation,
} from "./logger";
import type { LogContext, LogLevel, LoggerContract } from "./logger.contract";

const events: Record<string, string> = {
  "HTTP request": "http_request",
  "Unhandled HTTP request error": "http_error",
  "HTTP request rejected": "http_rejected",
  "Server started": "server_started",
  "OIDC authorization transaction created": "authorization_created",
};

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
    // Construction is synchronous. Keep both CommonJS dependencies lazy so
    // production never initializes the development formatter.
    const pino: typeof import("pino").default = require("pino");
    this.safe = options.safe ?? false;
    const destination = options.pretty
      ? (require("pino-pretty") as typeof import("pino-pretty"))({
          colorize: options.colorize ?? true,
          ...(options.destination ? { destination: options.destination } : {}),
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
        // Known structured fields only; arbitrary application strings are not scrubbed.
        redact: {
          paths: [
            "authorization",
            "Authorization",
            "cookie",
            "Cookie",
            '["set-cookie"]',
            '["Set-Cookie"]',
            "token",
            "access_token",
            "refresh_token",
            "password",
            "email",
            "body",
            "headers",
            "req.headers",
            "req.body",
            "res.headers",
            "*.authorization",
            "*.cookie",
            "*.token",
            "*.password",
            "*.email",
            "*.body",
          ],
          censor: "[Redacted]",
        },
      },
      destination,
    );
  }

  private message(message: string): string {
    if (!this.safe) return message;
    return Object.prototype.hasOwnProperty.call(events, message)
      ? events[message]!
      : "application_event";
  }

  private context(context?: LogContext): LogContext {
    if (!this.safe) return context ?? {};
    const safe: Record<string, unknown> = {};
    for (const key of ["port", "durationMs", "status"] as const) {
      const value = context?.[key];
      if (typeof value === "number" && Number.isFinite(value))
        safe[key] = value;
    }
    // Production allowlist: numeric port/duration/status, UUID or SHA-256
    // correlation, standard method, and fixed error categories. No raw path.
    // All other structured fields (including arbitrary top-level PII) are omitted.
    const requestId = context?.["requestId"];
    if (typeof requestId === "string") {
      Object.assign(safe, logRequestCorrelation(requestId));
    } else if (isSafeRequestIdHash(context?.["requestIdHash"])) {
      safe["requestIdHash"] = context["requestIdHash"];
    }
    const method = context?.["method"];
    if (isSafeHttpMethod(method)) safe["method"] = method;

    const category = context?.["category"];
    if (category === "unhandled" || category === "http_exception")
      safe["category"] = category;
    return safe;
  }

  log(message: string, context?: LogContext): void {
    this.info(message, context);
  }

  debug(message: string, context?: LogContext): void {
    if (!this.logger.isLevelEnabled("debug")) return;
    this.logger.debug(this.context(context), this.message(message));
  }

  [infoEnabled](): boolean {
    if (this.info !== PinoLoggerAdapter.prototype.info) return true;
    return this.logger.isLevelEnabled("info");
  }

  info(message: string, context?: LogContext): void {
    if (!this.logger.isLevelEnabled("info")) return;
    this.logger.info(this.context(context), this.message(message));
  }

  warn(message: string, context?: LogContext): void {
    if (!this.logger.isLevelEnabled("warn")) return;
    this.logger.warn(this.context(context), this.message(message));
  }

  error(message: string, error?: unknown, context?: LogContext): void {
    if (!this.logger.isLevelEnabled("error")) return;
    if (this.safe) {
      this.logger.error(
        { ...this.context(context), code: "INTERNAL_ERROR" },
        this.message(message),
      );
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
