import { HttpException } from "./http.exception";
import { copyUpgrade } from "../application/upgrade";
import { BufferedResponse, transferResponseWork } from "./response-work";

const DEFAULT_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;
const DEFAULT_HEADERS = [
  "Content-Type",
  "Authorization",
  "X-Request-ID",
] as const;
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export type HttpSecurityPolicyOptions = Readonly<{
  /** Set false to disable built-in CORS checks, preflight handling, and Access-Control-* header rewriting (default: true). */
  cors?: boolean;
  /** Reject disallowed Origin headers with 403 CORS_ORIGIN_DENIED (default: true). When false, CORS headers are omitted instead. */
  rejectDisallowedOrigins?: boolean;
  allowedOrigins?: readonly string[];
  credentials?: boolean;
  allowedMethods?: readonly string[];
  allowedHeaders?: readonly string[];
  contentSecurityPolicy?: string;
  permissionsPolicy?: string;
  strictTransportSecurity?: string | false;
}>;

export class HttpSecurityPolicy {
  private readonly jsonInit: ResponseInit;
  private readonly cors: boolean;
  private readonly rejectDisallowedOrigins: boolean;
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly wildcard: boolean;
  private readonly credentials: boolean;
  private readonly allowedMethods: readonly string[];
  private readonly allowedMethodSet: ReadonlySet<string>;
  private readonly allowedHeaders: readonly string[];
  private readonly allowedHeaderSet: ReadonlySet<string>;
  private readonly contentSecurityPolicy: string;
  private readonly permissionsPolicy: string;
  private readonly strictTransportSecurity: string | false;

  constructor(options: HttpSecurityPolicyOptions = {}) {
    this.cors = options.cors ?? true;
    this.rejectDisallowedOrigins = options.rejectDisallowedOrigins ?? true;
    const origins = options.allowedOrigins ?? [];
    this.wildcard = origins.includes("*");
    this.credentials = options.credentials ?? false;
    if (this.wildcard && this.credentials) {
      throw new Error(
        "CORS wildcard origin cannot be combined with credentials",
      );
    }
    if (this.wildcard && origins.length !== 1) {
      throw new Error("CORS wildcard allowed origin must be configured alone");
    }
    this.allowedOrigins = new Set(
      origins.filter((origin) => origin !== "*").map(normalizeConfiguredOrigin),
    );
    this.allowedMethods = normalizeMethods(
      options.allowedMethods ?? DEFAULT_METHODS,
    );
    this.allowedMethodSet = new Set(this.allowedMethods);
    this.allowedHeaders = normalizeHeaders(
      options.allowedHeaders ?? DEFAULT_HEADERS,
    );
    this.allowedHeaderSet = new Set(
      this.allowedHeaders.map((header) => header.toLowerCase()),
    );
    this.contentSecurityPolicy =
      options.contentSecurityPolicy ??
      "default-src 'none'; frame-ancestors 'none'";
    this.permissionsPolicy =
      options.permissionsPolicy ?? "camera=(), microphone=(), geolocation=()";
    this.strictTransportSecurity = options.strictTransportSecurity ?? false;
    for (const value of [this.contentSecurityPolicy, this.permissionsPolicy, this.strictTransportSecurity]) {
      if (value !== false && (!value.trim() || /[^ -~]/.test(value))) {
        throw new TypeError("Invalid security header configuration");
      }
    }
    // Build the same static headers once. Response.json copies them natively.
    const headers = new Headers();
    if (this.cors) headers.set("Vary", "Origin");
    this.setSecurityHeaders(headers);
    this.jsonInit = { headers };
  }

  async handle(
    request: Request,
    next: () => Response | Promise<Response>,
  ): Promise<Response> {
    const response = this.admit(request) ?? (await next());
    // An arbitrary next callback may have edited the response.
    BufferedResponse.expose(response);
    return this.decorateResponse(request, response);
  }

  /** Return a preflight response or let the application run. */
  admit(request: Request): Response | undefined {
    if (!this.cors) return undefined;
    const origin = request.headers.get("origin");
    if (origin === null) {
      if (request.method !== "HEAD" && request.method !== "OPTIONS") {
        BufferedResponse.prepare(request, this.jsonInit);
      }
      return undefined;
    }
    const corsOrigin = this.corsResponseOrigin(origin);
    if (corsOrigin === undefined && this.rejectDisallowedOrigins) {
      throw new HttpException({ status: 403, code: "CORS_ORIGIN_DENIED" });
    }
    if (request.method.toUpperCase() !== "OPTIONS") return undefined;
    const requestedMethod = request.headers.get("access-control-request-method");
    if (requestedMethod !== null) {
      if (corsOrigin === undefined) {
        return new Response(null, { status: 204 });
      }
      const method = requestedMethod.trim().toUpperCase();
      const requestedHeaders = parseRequestedHeaders(
        request.headers.get("access-control-request-headers"),
      );
      if (
        !this.allowedMethodSet.has(method) ||
        requestedHeaders.some((header) => !this.allowedHeaderSet.has(header))
      ) {
        throw new HttpException({ status: 403, code: "CORS_PREFLIGHT_DENIED" });
      }
      return new Response(null, { status: 204 });
    }

    return undefined;
  }

  decorateResponse(request: Request, response: Response): Response {
    const origin = request.headers.get("origin");
    if (
      origin === null &&
      BufferedResponse.owns(request, response) &&
      BufferedResponse.prepared(response, this.jsonInit)
    ) return response;
    const corsOrigin =
      !this.cors || origin === null ? undefined : this.corsResponseOrigin(origin);
    const options = request.method.toUpperCase() === "OPTIONS";
    const preflight =
      this.cors &&
      options &&
      origin !== null &&
      request.headers.has("access-control-request-method");
    const decorated = this.decorate(
      response,
      corsOrigin,
      options,
      preflight,
      BufferedResponse.owns(request, response),
    );
    return copyUpgrade(request, response, decorated);
  }

  private corsResponseOrigin(origin: string): string | undefined {
    if (this.wildcard && origin === "null") return "*";
    let normalized: string;
    try {
      normalized = normalizeRuntimeOrigin(origin);
    } catch {
      return undefined;
    }
    return this.wildcard ? "*" : this.allowedOrigins.has(normalized) ? normalized : undefined;
  }

  private setSecurityHeaders(headers: Headers): void {
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Frame-Options", "DENY");
    headers.set("Permissions-Policy", this.permissionsPolicy);
    headers.set("Content-Security-Policy", this.contentSecurityPolicy);
    if (this.strictTransportSecurity !== false)
      headers.set("Strict-Transport-Security", this.strictTransportSecurity);
  }

  private decorate(
    response: Response,
    corsOrigin: string | undefined,
    options: boolean,
    preflight: boolean,
    owned: boolean,
  ): Response {
    const headers = owned ? response.headers : new Headers(response.headers);
    if (this.cors) {
      if (owned) {
        // Only the serializer and request ID interceptor have written headers.
        headers.set("Vary", "Origin");
      } else {
        for (const name of [...headers.keys()]) {
          if (name.toLowerCase().startsWith("access-control-"))
            headers.delete(name);
        }
        appendVary(headers, "Origin");
      }
      if (options) {
        appendVary(headers, "Access-Control-Request-Method");
        appendVary(headers, "Access-Control-Request-Headers");
      }
    }
    this.setSecurityHeaders(headers);

    if (this.cors && corsOrigin !== undefined) {
      headers.set("Access-Control-Allow-Origin", corsOrigin);
      if (this.credentials)
        headers.set("Access-Control-Allow-Credentials", "true");
      if (preflight && response.status === 204) {
        headers.set(
          "Access-Control-Allow-Methods",
          this.allowedMethods.join(", "),
        );
        headers.set(
          "Access-Control-Allow-Headers",
          this.allowedHeaders.join(", "),
        );
      }
    }

    if (owned) return response;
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

function normalizeConfiguredOrigin(value: string): string {
  if (!/^https?:\/\/[^/?#\s\\]+\/?$/i.test(value) || value !== value.trim() || value === "null")
    throw new Error(`Invalid CORS allowed origin: ${value}`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid CORS allowed origin: ${value}`);
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    url.origin === "null"
  ) {
    throw new Error(`Invalid CORS allowed origin: ${value}`);
  }
  return url.origin;
}

function normalizeRuntimeOrigin(value: string): string {
  if (!/^https?:\/\/[^/?#\s\\]+\/?$/i.test(value) || value !== value.trim() || value === "null")
    throw new Error("Invalid request origin");
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    url.origin === "null"
  ) {
    throw new Error("Invalid request origin");
  }
  return url.origin;
}

function normalizeMethods(values: readonly string[]): readonly string[] {
  if (values.length === 0)
    throw new Error("CORS allowed methods must not be empty");
  return values.map((value) => {
    const method = value.trim().toUpperCase();
    if (!TOKEN.test(method))
      throw new Error(`Invalid CORS allowed method: ${value}`);
    return method;
  });
}

function normalizeHeaders(values: readonly string[]): readonly string[] {
  return values.map((value) => {
    const header = value.trim();
    if (!TOKEN.test(header))
      throw new Error(`Invalid CORS allowed header: ${value}`);
    return header;
  });
}

function parseRequestedHeaders(value: string | null): string[] {
  if (value === null || value.trim() === "") return [];
  return value
    .split(",")
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean);
}

function appendVary(headers: Headers, value: string): void {
  const existing =
    headers
      .get("Vary")
      ?.split(",")
      .map((item) => item.trim())
      .filter(Boolean) ?? [];
  if (existing.includes("*")) return;
  if (!existing.some((item) => item.toLowerCase() === value.toLowerCase()))
    existing.push(value);
  headers.set("Vary", existing.join(", "));
}
