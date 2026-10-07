import { HttpException, type ProblemDetails } from "./http.exception";
import type { Middleware } from "../router/definitions";
import type { Logger } from "../services/logger";

export type RequestContext = {
  requestId: string;
  method?: string;
  pathname?: string;
};

export class HttpErrorInterceptor {
  constructor(
    private readonly logger: Logger,
    private readonly createRequestId: () => string = () => crypto.randomUUID(),
  ) {}

  readonly middleware: Middleware = async (request, next) => {
    const context = this.toRequestContext(request);

    this.logger.info("HTTP request", context);

    try {
      const response = await next();
      return this.withRequestId(response, context.requestId);
    } catch (error) {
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
        ...context,
        status: error.status,
        code: error.code,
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

    this.logger.error("Unhandled HTTP request error", error, context);

    return this.toProblemResponse({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      ...(context.pathname === undefined
        ? {}
        : { instance: context.pathname }),
      code: "INTERNAL_SERVER_ERROR",
      requestId: context.requestId,
    });
  }

  private toProblemResponse(
    problem: ProblemDetails,
    additionalHeaders?: Headers,
  ): Response {
    const headers = new Headers(additionalHeaders);
    headers.set("content-type", "application/problem+json");
    headers.set("cache-control", "no-store");
    headers.set("x-request-id", problem.requestId);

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

    let pathname = "/";
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      // Request normally guarantees an absolute URL. Keep error handling safe
      // for custom Request implementations that violate that contract.
    }

    return {
      requestId,
      method: request.method,
      pathname,
    };
  }

  private withRequestId(response: Response, requestId: string): Response {
    const headers = new Headers(response.headers);
    headers.set("x-request-id", requestId);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}
