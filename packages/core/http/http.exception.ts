// src/http/http-exception.ts

const STATUS_TITLES: Readonly<Record<number, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  406: "Not Acceptable",
  408: "Request Timeout",
  409: "Conflict",
  410: "Gone",
  412: "Precondition Failed",
  413: "Content Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

const ABOUT_BLANK = "about:blank";

export type ProblemDetails = {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  code: string;
  requestId: string;
};

export type HttpErrorHeaders = Headers | Record<string, string>;

export type HttpErrorOptions = {
  status: number;
  code: string;
  type?: string;
  title?: string;
  detail?: string;
  headers?: HttpErrorHeaders;
  cause?: unknown;
};

/** Options des helpers statiques : le statut est imposé, le code est facultatif. */
export type HttpErrorInit = Omit<HttpErrorOptions, "status" | "code"> & {
  code?: string;
};

export function statusTitle(status: number): string {
  return STATUS_TITLES[status] ?? "HTTP Error";
}

export class HttpException extends Error {
  readonly status: number;
  readonly code: string;
  readonly type: string;
  readonly title: string;
  readonly detail: string | undefined;
  readonly headers: Headers;

  constructor(options: HttpErrorOptions) {
    if (
      !Number.isSafeInteger(options.status) ||
      options.status < 400 ||
      options.status > 599
    ) {
      throw new RangeError("HttpException status must be an integer between 400 and 599");
    }
    if (!options.code.trim()) {
      throw new TypeError("HttpException code must not be empty");
    }

    const type = options.type ?? ABOUT_BLANK;
    // RFC 9457 §4.2.1 : avec "about:blank", le title est la phrase standard du statut.
    const title =
      type === ABOUT_BLANK
        ? statusTitle(options.status)
        : (options.title ?? statusTitle(options.status));

    super(
      options.detail ?? title,
      options.cause === undefined ? undefined : { cause: options.cause },
    );

    this.name = new.target.name;
    this.status = options.status;
    this.code = options.code;
    this.type = type;
    this.title = title;
    this.detail = options.detail;
    this.headers = new Headers(options.headers);
  }

    /** Garde de type, plus robuste qu'instanceof si le package est dupliqué. */
    static is(error: unknown): error is HttpException {
      return (
        error instanceof HttpException ||
        (error instanceof Error && error.name === "HttpException" && "status" in error)
      );
    }

    static badRequest(init: HttpErrorInit = {}): HttpException {
      return new HttpException({ code: "bad_request", ...init, status: 400 });
    }

    static unauthorized(init: HttpErrorInit = {}): HttpException {
      const headers = new Headers(init.headers);
      if (!headers.has("WWW-Authenticate")) headers.set("WWW-Authenticate", "Bearer");
      return new HttpException({ code: "unauthorized", ...init, headers, status: 401 });
    }

    static forbidden(init: HttpErrorInit = {}): HttpException {
      return new HttpException({ code: "forbidden", ...init, status: 403 });
    }

    static notFound(init: HttpErrorInit = {}): HttpException {
      return new HttpException({ code: "not_found", ...init, status: 404 });
    }

    static methodNotAllowed(allowed: readonly string[], init: HttpErrorInit = {}): HttpException {
      const headers = new Headers(init.headers);
      headers.set("Allow", allowed.join(", "));
      return new HttpException({ code: "method_not_allowed", ...init, headers, status: 405 });
    }

    static conflict(init: HttpErrorInit = {}): HttpException {
      return new HttpException({ code: "conflict", ...init, status: 409 });
    }

    static payloadTooLarge(init: HttpErrorInit = {}): HttpException {
      return new HttpException({ code: "payload_too_large", ...init, status: 413 });
    }

    static unprocessable(init: HttpErrorInit = {}): HttpException {
      return new HttpException({ code: "unprocessable_content", ...init, status: 422 });
    }

    static tooManyRequests(retryAfterSeconds: number, init: HttpErrorInit = {}): HttpException {
      const headers = new Headers(init.headers);
      headers.set("Retry-After", String(Math.ceil(retryAfterSeconds)));
      return new HttpException({ code: "too_many_requests", ...init, headers, status: 429 });
    }

    static internal(init: HttpErrorInit = {}): HttpException {
      return new HttpException({ code: "internal_error", ...init, status: 500 });
    }

    static serviceUnavailable(retryAfterSeconds?: number, init: HttpErrorInit = {}): HttpException {
      const headers = new Headers(init.headers);
      if (retryAfterSeconds !== undefined) {
        headers.set("Retry-After", String(Math.ceil(retryAfterSeconds)));
      }
      return new HttpException({ code: "service_unavailable", ...init, headers, status: 503 });
    }
  }