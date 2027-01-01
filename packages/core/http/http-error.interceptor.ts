import { HttpException, type ProblemDetails } from "./http.exception";
import { copyUpgrade, revokeUpgrade } from "../application/upgrade";
import { BufferedResponse, transferResponseWork } from "./response-work";
import type { Middleware } from "../router/definitions";
import type { Logger } from "../services/logger";
import {
  isSafeHttpMethod,
  logRequestCorrelation,
} from "../services/logger/logger";
import { infoEnabled, type LogContext } from "../services/logger/logger.contract";

export type RequestContext = {
  requestId: string;
  method?: string;
  pathname?: string;
};

const ids = new WeakMap<Request, string>();

export function requestIdFor(request: Request): string {
  const id = ids.get(request);
  if (!id) throw new Error("Missing HTTP boundary");
  return id;
}

export type ErrorFormatter = (
  problem: ProblemDetails,
  headers: Headers,
) => Response;

export type ErrorHook = (
  error: unknown,
  requestId: string,
) => void | Promise<void>;

export class HttpErrorInterceptor {
  constructor(
    private readonly logger: Logger,
    private readonly createRequestId: () => string = () => crypto.randomUUID(),
    private readonly formatError?: ErrorFormatter,
    private readonly onError?: ErrorHook,
  ) {}

  readonly middleware: Middleware = async (request, next) => {
    const context = this.toRequestContext(request);
    ids.set(request, context.requestId);

    if (this.logger[infoEnabled]?.() !== false) {
      this.logger.info("HTTP request", this.logContext(context));
    }

    try {
      const response = await next();
      if (BufferedResponse.owns(request, response)) {
        response.headers.set("x-request-id", context.requestId);
        return response;
      }
      return copyUpgrade(
        request, response, this.withRequestId(response, context.requestId),
      );
    } catch (error) {
      // An application error formatter can return a cached downstream response.
      revokeUpgrade(request);
      // The router already parses successful requests. Only Problem Details
      // needs the path here, and it must never include query parameters.
      try {
        context.pathname = new URL(request.url).pathname;
      } catch {
        context.pathname = "/";
      }
      return this.toErrorResponse(error, context);
    }
  };

  handleBunError(error: Error): Response {
    return this.toErrorResponse(error, {
      requestId: this.createRequestId(),
    });
  }

  private toErrorResponse(error: unknown, context: RequestContext): Response {
    if (error instanceof HttpException) {
      this.logger.warn("HTTP request rejected", {
        ...this.logContext(context),
        status: error.status,
        category: "http_exception",
      });

      return this.toProblemResponse(
        {
          type: error.type,
          title: error.title,
          status: error.status,
          ...(error.detail === undefined ? {} : { detail: error.detail }),
          ...(context.pathname === undefined
            ? {}
            : { instance: context.pathname }),
          code: error.code,
          requestId: context.requestId,
        },
        error.headers,
      );
    }

    // Keep the original error/cause untouched; arbitrary exception text is not a log field.
    this.logger.error("Unhandled HTTP request error", undefined, {
      ...this.logContext(context),
      status: 500,
      category: "unhandled",
    });

    if (this.onError) {
      try {
        const result = this.onError(error, context.requestId);
        if (result && typeof (result as PromiseLike<void>).then === "function") {
          void Promise.resolve(result).catch(() => undefined);
        }
      } catch {
        // A failing diagnostic hook must never alter the redacted 500 response.
      }
    }

    return this.toProblemResponse({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      ...(context.pathname === undefined ? {} : { instance: context.pathname }),
      code: "INTERNAL_SERVER_ERROR",
      requestId: context.requestId,
    });
  }

  private toProblemResponse(
    problem: ProblemDetails,
    additionalHeaders?: Headers,
  ): Response {
    const headers = new Headers(additionalHeaders);
    headers.set("cache-control", "no-store");
    headers.set("x-request-id", problem.requestId);

    if (this.formatError) {
      return this.formatError(problem, headers);
    }

    headers.set("content-type", "application/problem+json");
    return new Response(JSON.stringify(problem), {
      status: problem.status,
      headers,
    });
  }

  private toRequestContext(request: Request): RequestContext {
    const suppliedRequestId = request.headers.get("x-request-id")?.trim();
    const requestId =
      suppliedRequestId && suppliedRequestId.length <= 128
        ? suppliedRequestId
        : this.createRequestId();

    return { requestId, method: request.method };
  }

  private logContext(context: RequestContext): LogContext {
    // Raw paths can contain tokens or PII even with ordinary alphanumeric syntax.
    // No guaranteed-static route identifier is available at this boundary.
    const fields: Record<string, unknown> = logRequestCorrelation(context.requestId);
    if (isSafeHttpMethod(context.method)) fields.method = context.method;
    return fields;
  }

  private withRequestId(response: Response, requestId: string): Response {
    const headers = new Headers(response.headers);
    headers.set("x-request-id", requestId);

    return transferResponseWork(
      response,
      new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      }),
    );
  }
}
