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
      return this.toInternalErrorResponse(error, context);
    }
  };

  handleBunError(error: Error): Response {
    return this.toInternalErrorResponse(error, {
      requestId: this.createRequestId(),
    });
  }

  private toInternalErrorResponse(
    error: unknown,
    context: RequestContext,
  ): Response {
    this.logger.error("Unhandled HTTP request error", error, context);

    return Response.json(
      {
        error: "Internal Server Error",
        code: "INTERNAL_SERVER_ERROR",
        requestId: context.requestId,
      },
      {
        status: 500,
        headers: {
          "x-request-id": context.requestId,
          "cache-control": "no-store",
        },
      },
    );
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
