import { infoEnabled } from "./logger.contract";
import { createHash } from "node:crypto";
import { Service } from "../../application/components";
import type { LogContext, LoggerContract } from "./logger.contract";

// Only UUID-shaped correlation values are emitted as plaintext.
export function isSafeRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export function isSafeRequestIdHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

// Public IDs remain unchanged. Upstream can correlate non-UUID IDs by computing
// SHA-256 over the exact public ID (UTF-8), encoded as lowercase hexadecimal.
// This is pseudonymization, not encryption or protection against guessing known IDs.
export function logRequestCorrelation(requestId: string): LogContext {
  return isSafeRequestId(requestId)
    ? { requestId }
    : { requestIdHash: createHash("sha256").update(requestId).digest("hex") };
}

export function isSafeHttpMethod(value: unknown): value is string {
  return (
    typeof value === "string" &&
    [
      "GET",
      "HEAD",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "OPTIONS",
      "CONNECT",
      "TRACE",
    ].includes(value)
  );
}

export class Logger extends Service implements LoggerContract {
  static inject = [] as const;
  constructor(private readonly adapter: LoggerContract) {
    super();
  }

  log(message: string, context?: LogContext): void {
    this.adapter.log(message, context);
  }

  debug(message: string, context?: LogContext): void {
    this.adapter.debug(message, context);
  }

  [infoEnabled](): boolean {
    if (this.info !== Logger.prototype.info) return true;
    return this.adapter[infoEnabled]?.() ?? true;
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
