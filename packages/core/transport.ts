import type { Container } from "./DI/container";
import type { HttpErrorInterceptor } from "./http/http-error.interceptor";
import type { ConfigService } from "./services/config.service";
import type { Logger } from "./services/logger";
import { withDeadline } from "./services/deadline";
import { Metrics } from "./services/metrics-registry";
import type { Router } from "./router/router";
import { RateLimiter, type RateLimitOptions } from "./http/rate-limit";
import { bufferedBlob, bufferedRequest, largeBodyBytes } from "./http/request-body";
import { HttpException } from "./http/http.exception";
import { BufferedResponse, getResponseWork } from "./http/response-work";
import type { DispatchOptions, HttpApplication } from "./DI/http-container";
import type { UpgradeAdapter } from "./application/transport-contract";
import {
  dispatchUpgrade,
  UpgradeConnections,
  type UpgradeSession,
} from "./application/upgrade";

export type HttpTransportOptions = Readonly<{
  /** Maximum accepted request body size in bytes (default: MAX_REQUEST_BODY_BYTES env or 16_384). */
  maxRequestBodyBytes?: number;
  /** Deadline in ms when buffering a request body (default: 5_000). */
  bodyTimeoutMs?: number;
  /** Connection idle timeout in seconds for Bun.serve and request sockets (default: 10, 0..255). */
  idleTimeoutSeconds?: number;
  /** TLS configuration forwarded to Bun.serve. */
  tls?: Bun.Serve.Options<unknown>["tls"];
  /** Buffer incoming request bodies before dispatch (default: true). Set false to stream directly to handlers. */
  bufferRequestBody?: boolean;
  /** Shared native WebSocket message limit in bytes (default: 65_536). */
  maxPayloadLength?: number;
  /** Shared native WebSocket write buffer limit in bytes (default: 262_144). */
  backpressureLimit?: number;
}>;

export type TransportOptions = HttpTransportOptions & {
  port?: number;
  metrics?: Metrics;
  rateLimit?: RateLimitOptions;
  excludeHealth?: boolean;
  shutdownTimeoutMs?: number;
};

// Unlike a stream, a fixed frame needs only one read. Keep a single timer
// and observe late failures even after the read deadline has expired.
function readFrame<T>(pending: Promise<T>, timeout: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Body read timed out")), timeout);
    pending.then(
      (bytes) => { clearTimeout(timer); resolve(bytes); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

export class HttpTransport {
  private instance: ReturnType<typeof Bun.serve> | undefined;
  private metricsServer: ReturnType<typeof Bun.serve> | undefined;
  private startOperation: Promise<void> | undefined;
  private stopOperation: Promise<void> | undefined;
  private draining = false;
  private active = 0;
  private readonly requests = new Set<AbortController>();
  private readonly responseBodies = new Set<{
    tracked: boolean;
    cancel(reason: unknown): Promise<void>;
  }>();
  private uncertainStreamWork = false;
  readonly metrics: Metrics;
  private readonly excludeHealth: boolean;
  private isExempt(request: Request) {
    if (!this.excludeHealth || request.method !== "GET") return false;
    const path = new URL(request.url).pathname;
    return path === "/health/live" || path === "/health/ready";
  }
  private readonly limiter: RateLimiter | undefined;
  private readonly requestedPort: number | undefined;
  private readonly shutdownTimeoutMs: number;
  private readonly maxRequestBodyBytes: number | undefined;
  private readonly bodyTimeoutMs: number;
  private readonly idleTimeoutSeconds: number;
  private readonly tls: Bun.Serve.Options<unknown>["tls"];
  private readonly bufferRequestBody: boolean;
  private readonly maxPayloadLength: number;
  private readonly backpressureLimit: number;
  private upgrades: UpgradeConnections | undefined;
  get port(): number | undefined {
    return this.instance?.port;
  }

  constructor(
    options: TransportOptions,
    private readonly resolveContainer: () => Container,
    private readonly accepting: () => boolean = () => true,
    private readonly upgradeFor?: (path: string) => UpgradeAdapter | undefined,
  ) {
    this.requestedPort = options.port;
    this.excludeHealth = options.excludeHealth === true;
    this.metrics = options.metrics ?? new Metrics();
    this.limiter = options.rateLimit
      ? new RateLimiter(options.rateLimit)
      : undefined;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 10_000;
    if (
      !Number.isSafeInteger(this.shutdownTimeoutMs) ||
      this.shutdownTimeoutMs < 1
    ) {
      throw new Error("shutdownTimeoutMs must be a positive safe integer");
    }
    this.maxRequestBodyBytes = options.maxRequestBodyBytes;
    if (
      this.maxRequestBodyBytes !== undefined &&
      (!Number.isSafeInteger(this.maxRequestBodyBytes) ||
        this.maxRequestBodyBytes < 1)
    ) {
      throw new Error("maxRequestBodyBytes must be a positive safe integer");
    }
    this.bodyTimeoutMs = options.bodyTimeoutMs ?? 5_000;
    if (
      !Number.isSafeInteger(this.bodyTimeoutMs) ||
      this.bodyTimeoutMs < 1
    ) {
      throw new Error("bodyTimeoutMs must be a positive safe integer");
    }
    this.idleTimeoutSeconds = options.idleTimeoutSeconds ?? 10;
    if (
      !Number.isSafeInteger(this.idleTimeoutSeconds) ||
      this.idleTimeoutSeconds < 0 ||
      this.idleTimeoutSeconds > 255
    ) {
      throw new Error(
        "idleTimeoutSeconds must be an integer between 0 and 255",
      );
    }
    this.tls = options.tls;
    this.bufferRequestBody = options.bufferRequestBody ?? true;
    this.maxPayloadLength = options.maxPayloadLength ?? 65_536;
    this.backpressureLimit = options.backpressureLimit ?? 262_144;
    for (const key of ["maxPayloadLength", "backpressureLimit"] as const) {
      const limit = this[key];
      if (!Number.isInteger(limit) || limit < 1 || limit > 2_147_483_647)
        throw new RangeError(`Invalid WebSocket ${key}`);
    }
  }

  async start(): Promise<void> {
    if (this.stopOperation) {
      return this.stopOperation.then(() => this.start());
    }
    if (this.instance) {
      return Promise.resolve();
    }
    if (this.startOperation) {
      return this.startOperation;
    }

    if (this.hasPendingWork()) {
      throw new Error("Cannot start while previous requests are still active");
    }
    const operation = this.startInternal();
    this.startOperation = operation;
    const clear = () => {
      if (this.startOperation === operation) {
        this.startOperation = undefined;
      }
    };
    void operation.then(clear, clear);
    return operation;
  }

  hasPendingWork(): boolean {
    return this.active > 0 || this.uncertainStreamWork || !!this.upgrades?.size;
  }

  async stop(deadline = performance.now() + this.shutdownTimeoutMs): Promise<void> {
    if (this.stopOperation) {
      return this.stopOperation;
    }

    const operation = this.stopInternal(deadline);
    this.stopOperation = operation;
    const clear = () => {
      if (this.stopOperation === operation) {
        this.stopOperation = undefined;
      }
    };
    void operation.then(clear, clear);
    return operation;
  }

  private async startInternal(): Promise<void> {
    const container = this.resolveContainer();
    const configService =
      await container.resolve<ConfigService>("configService");
    const logger = await container.resolve<Logger>("logger");
    const interceptor = await container.resolve<HttpErrorInterceptor>(
      "httpErrorInterceptor",
    );
    const app = await container.resolve<HttpApplication>("app");
    const router = await container.resolve<Router>("router");
    const metrics = this.metrics;
    for (const pattern of router.routePatterns())
      metrics.registerRoute(pattern);
    const hostname = configService.get("HOST", "127.0.0.1");
    const port = this.requestedPort ?? configService.getNumber("PORT", 4444);
    const maxRequestBodySize =
      this.maxRequestBodyBytes ??
      configService.getNumber("MAX_REQUEST_BODY_BYTES", 16_384);

    if (
      !Number.isSafeInteger(maxRequestBodySize) ||
      maxRequestBodySize < 1
    ) {
      throw new Error("MAX_REQUEST_BODY_BYTES must be a positive safe integer");
    }

    const metricsPort = configService.getNumber("METRICS_PORT", 0);
    if (
      !Number.isSafeInteger(metricsPort) ||
      metricsPort < 0 ||
      metricsPort > 65_535
    ) {
      throw new Error("METRICS_PORT must be between 0 and 65535");
    }

    this.draining = false;
    let primaryServer: ReturnType<typeof Bun.serve> | undefined;
    let metricsServer: ReturnType<typeof Bun.serve> | undefined;

    try {
      const upgrades = this.upgradeFor
        ? new UpgradeConnections(
            () => !this.draining && this.accepting(),
            () => logger.error("WebSocket adapter callback failed"),
          )
        : undefined;
      this.upgrades = upgrades;
      const listener = {
        hostname,
        port,
        maxRequestBodySize,
        idleTimeout: this.idleTimeoutSeconds,
        ...(this.tls !== undefined ? { tls: this.tls } : {}),
        fetch: async (request: Request, bunServer: Bun.Server<UpgradeSession>) => {
          if (this.draining || !this.accepting())
            return new Response(null, { status: 503 });
          this.active += 1;

          const cancellation = new AbortController();
          this.requests.add(cancellation);
          metrics.active += 1;
          const started = performance.now();
          let route = "rejected";

          let status = 500;
          let retained = false;
          let finished = false;

          const finish = () => {
            if (finished) return;
            finished = true;
            this.requests.delete(cancellation);
            this.active -= 1;
            metrics.active -= 1;
            metrics.observe(
              route,
              status,
              (performance.now() - started) / 1000,
              request.method,
            );
          };
          const signal = AbortSignal.any([request.signal, cancellation.signal]);
          bunServer.timeout(request, this.idleTimeoutSeconds);
          const clientIp = bunServer.requestIP(request)?.address;

          try {
            if (this.limiter && !this.isExempt(request)) {
              let rejection: HttpException | undefined;
              try {
                const delay = await this.limiter.retryAfter(
                  clientIp,
                  request.headers,
                );
                if (delay > 0) {
                  metrics.quotaRejected++;
                  rejection = new HttpException({
                    status: 429,
                    code: "RATE_LIMITED",
                    headers: { "Retry-After": String(delay) },
                  });
                }
              } catch {
                rejection = new HttpException({
                  status: 503,
                  code: "RATE_LIMIT_UNAVAILABLE",
                });
              }
              if (rejection) {
                status = rejection.status;
                if (request.body) {
                  rejection.headers.set("Connection", "close");
                  bunServer.timeout(request, 1);
                }
                return await app.dispatch(request, {
                  rejection,
                  ...(clientIp !== undefined ? { clientIp } : {}),
                });
              }
            }
            const length =
              this.bufferRequestBody && request.method !== "GET" && request.method !== "HEAD"
                ? Number(request.headers.get("content-length"))
                : 0;
            const framed =
              Number.isSafeInteger(length) &&
              length > 0 &&
              length <= maxRequestBodySize &&
              !request.headers.has("transfer-encoding") &&
              !request.headers.has("content-encoding");
            // Reading .body first forces Bun to create a JS stream. For a
            // bounded fixed-length frame, keep its native reader instead.
            const body = framed ? null : request.body;
            const input = framed || (body && this.bufferRequestBody)
              ? await this.admitRequest(request, body, bunServer, maxRequestBodySize, signal, length)
              : body
                ? new Request(request, { body, signal })
                : new Request(request, { signal });
            if (input instanceof HttpException) {
              status = input.status;
              return await app.dispatch(request, {
                rejection: input,
                ...(clientIp !== undefined ? { clientIp } : {}),
              });
            }

            const options: DispatchOptions = {
              onMatch: (pattern) => {
                route = pattern;
              },
            };
            if (clientIp !== undefined) options.clientIp = clientIp;
            const adapter =
              upgrades && input.method === "GET" && input.headers.has("upgrade")
                ? this.upgradeFor?.(new URL(input.url).pathname)
                : undefined;
            let response: Response;
            if (adapter && upgrades) {
              const decision = await dispatchUpgrade(input, () =>
                app.dispatch(input, options),
              );
              response = decision.response;
              if (decision.grant) {
                // Middleware can attach work even to a bodyless response.
                // Its request scope must settle before handing off the socket.
                const pending = getResponseWork(response);
                if (pending) await pending;
                status = upgrades.handoff(
                  bunServer,
                  request,
                  signal,
                  adapter,
                  decision.grant,
                  response.headers,
                );
                if (status === 101) return;
                return new Response(null, { status, headers: response.headers });
              }
            } else {
              response = await app.dispatch(input, options);
            }
            status = response.status;
            if (route === "rejected") {
              if (status === 404 || status === 405) route = "unmatched";
              else if (status === 204 && request.method === "OPTIONS")
                route = "preflight";
            }
            // Bun owns delivery of these bytes. Streams still retain their
            // request until cancellation, EOF and any producer work settle.
            if (BufferedResponse.release(input, response)) return response;
            const result = this.retainResponse(response, signal, finish);
            retained = true;

            return result;
          } finally {
            if (!retained) finish();
          }
        },
        error(error: Error) {
          return interceptor.handleBunError(error);
        },
      };
      // Only a successful handoff can return undefined. Keep the HTTP-only
      // listener free of WebSocket callbacks and extra async dispatch layers.
      type HttpFetch = (
        ...args: Parameters<typeof listener.fetch>
      ) => Promise<Response>;
      primaryServer = Bun.serve<UpgradeSession>(
        upgrades
          ? {
              ...listener,
              websocket: {
                ...upgrades.handler,
                maxPayloadLength: this.maxPayloadLength,
                backpressureLimit: this.backpressureLimit,
              },
            }
          : { ...listener, fetch: listener.fetch as HttpFetch },
      );
      this.instance = primaryServer;

      if (metricsPort) {
        metricsServer = Bun.serve({
          hostname: "127.0.0.1",
          port: metricsPort,
          maxRequestBodySize: 1,
          idleTimeout: 5,
          fetch: (request) => this.handleMetricsRequest(request),
        });
        this.metricsServer = metricsServer;
      }

      logger.info("Server started", { hostname, port });
    } catch (error) {
      this.draining = true;
      this.upgrades?.terminate();
      const cleanupErrors = await this.forceStopServers([
        metricsServer,
        primaryServer,
      ]);
      this.metricsServer = undefined;
      this.instance = undefined;

      if (cleanupErrors.length > 0) {
        throw new AggregateError(
          [error, ...cleanupErrors],
          "Failed to start and roll back HTTP servers",
          { cause: error },
        );
      }
      throw error;
    }
  }

  private retainResponse(
    response: Response,
    signal: AbortSignal,
    finish: () => void,
  ): Response {
    const producer = getResponseWork(response);
    if (!response.body) {
      if (producer) void producer.then(finish);
      else finish();
      return response;
    }

    // A handler can return a stream only after the drain deadline has fired.
    // Its hidden producer is just as uncertain as a stream present at timeout.
    if (signal.aborted && !producer && this.draining)
      this.uncertainStreamWork = true;
    const reader = response.body.getReader();
    let ended = false;
    let cancelling: Promise<void> | undefined;
    let cancellationSettled = false;
    const end = () => {
      // reader.cancel() closes pending reads before the source's async cancel
      // settles. Only cancellation settlement may release that body lifetime.
      if (ended || (cancelling && !cancellationSettled)) return;
      ended = true;
      signal.removeEventListener("abort", aborted);
      this.responseBodies.delete(body);
      if (producer) void producer.then(finish);
      else finish();
    };
    const body = {
      tracked: producer !== undefined,
      cancel: (reason: unknown): Promise<void> => {
        cancelling ??= Promise.resolve()
          .then(() => reader.cancel(reason))
          .finally(() => {
            cancellationSettled = true;
            end();
          });
        return cancelling;
      },
    };
    const aborted = () => {
      void body.cancel(signal.reason).catch(() => undefined);
    };
    this.responseBodies.add(body);
    signal.addEventListener("abort", aborted, { once: true });

    if (signal.aborted) aborted();
    const stream = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          const chunk = await reader.read();
          if (ended || cancelling) {
            // Abort can settle a pending read without cancelling the outer stream.
            try {
              controller.close();
            } catch {
              /* Already cancelled by the client. */
            }
          } else if (chunk.done) {
            controller.close();
            end();
          } else {
            controller.enqueue(chunk.value);
          }
        } catch (error) {
          if (!ended) controller.error(error);
          end();
        }
      },
      cancel: (reason) => body.cancel(reason),
    });
    return new Response(stream, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  private async admitRequest(
    request: Request,
    body: Request["body"],
    server: Bun.Server<unknown>,
    maxRequestBodySize: number,
    signal: AbortSignal,
    length: number,
  ): Promise<Request | HttpException> {
    const reader = body?.getReader();
    try {
      if (!reader) {
        if (length < largeBodyBytes && request.headers.has("content-type")) {
          const blob = await readFrame(request.blob(), this.bodyTimeoutMs);
          if (blob.size > maxRequestBodySize) throw new RangeError("Body limit exceeded");
          return bufferedBlob(request, blob, signal);
        }
        const bytes = await readFrame(request.bytes(), this.bodyTimeoutMs);
        if (bytes.byteLength > maxRequestBodySize) throw new RangeError("Body limit exceeded");
        return bufferedRequest(request, bytes, signal, "owned");
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      await withDeadline(async () => {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > maxRequestBodySize) {
            throw new RangeError("Body limit exceeded");
          }
          chunks.push(chunk.value);
        }
      }, this.bodyTimeoutMs);
      if (chunks.length === 1) return bufferedRequest(request, chunks[0]!, signal);
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bufferedRequest(request, bytes, signal, "owned");
    } catch (error) {
      void reader?.cancel().catch(() => {});
      const status = error instanceof RangeError ? 413 : 408;
      server.timeout(request, 1);
      return new HttpException({
        status,
        code: status === 413 ? "PAYLOAD_TOO_LARGE" : "REQUEST_TIMEOUT",
        headers: { Connection: "close" },
      });
    }
  }

  private handleMetricsRequest(request: Request): Response {
    try {
      const pathname = new URL(request.url).pathname;
      return pathname === "/metrics" && request.method === "GET"
        ? new Response(this.metrics.render(), {
            headers: {
              "Content-Type": "text/plain; version=0.0.4",
              "Cache-Control": "no-store",
            },
          })
        : new Response(null, { status: 404 });
    } catch {
      return new Response(null, { status: 400 });
    }
  }

  private async stopInternal(deadline: number): Promise<void> {
    const starting = this.startOperation;
    if (starting) {
      try {
        await starting;
      } catch {
        return;
      }
    }

    const primaryServer = this.instance;
    const metricsServer = this.metricsServer;
    if (!primaryServer && !metricsServer) {
      if (this.hasPendingWork())
        throw new Error(
          "Cannot complete shutdown while previous work is still active",
        );
      return;
    }

    this.draining = true;
    this.upgrades?.withdraw();
    const errors: unknown[] = [];
    if (metricsServer) {
      try {
        await metricsServer.stop(true);
      } catch (error) {
        errors.push(error);
      }
    }

    if (primaryServer) {
      let waiting = true;
      try {
        await withDeadline(async () => {
          await primaryServer.stop(false);
          while (waiting && (this.active > 0 || this.upgrades?.size)) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        }, Math.max(0, deadline - performance.now()));
      } catch (error) {
        waiting = false;
        errors.push(error);
        this.upgrades?.terminate();
        // A raw stream does not expose hidden producer work. Do not infer quiescence
        // from socket cancellation when no producer lifetime was declared.
        if ([...this.responseBodies].some((body) => !body.tracked))
          this.uncertainStreamWork = true;
        for (const request of this.requests) request.abort(error);
        for (const body of this.responseBodies)
          void body.cancel(error).catch(() => undefined);
        try {
          await withDeadline(async () => {
            await primaryServer.stop(true);
          }, 1_000);
        } catch (forceStopError) {
          errors.push(forceStopError);
        }
      } finally {
        // Stop the late polling branch even if the handler ignores cancellation.
        waiting = false;
      }
    }

    this.metricsServer = undefined;
    this.instance = undefined;

    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, "Failed to stop HTTP servers");
    }
  }

  private async forceStopServers(
    servers: Array<ReturnType<typeof Bun.serve> | undefined>,
  ): Promise<unknown[]> {
    const errors: unknown[] = [];
    for (const server of servers) {
      if (!server) continue;
      try {
        await server.stop(true);
      } catch (error) {
        errors.push(error);
      }
    }
    return errors;
  }
}
