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

export class HttpError extends Error {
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
      throw new RangeError("HttpError status must be an integer between 400 and 599");
    }
    if (!options.code.trim()) {
      throw new TypeError("HttpError code must not be empty");
    }

    const title = options.title ?? STATUS_TITLES[options.status] ?? "HTTP Error";
    super(
      options.detail ?? title,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "HttpError";
    this.status = options.status;
    this.code = options.code;
    this.type = options.type ?? "about:blank";
    this.title = title;
    this.detail = options.detail;
    this.headers = new Headers(options.headers);
  }
}
