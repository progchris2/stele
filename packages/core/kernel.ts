import { createApplicationContainer } from "./DI/application-container";
import type { HttpErrorInterceptor } from "./http/http-error.interceptor";
import type { Handler } from "./router/definitions";
import type { ConfigService } from "./services/config.service";
import type { Logger } from "./services/logger";
import { withDeadline } from "./services/deadline";
import { metrics, routeLabel } from "./services/metrics";

export type KernelApp = {
  fetch: (req: Request) => Promise<Response>;
};

/** @deprecated Use KernelApp. */
export type ServerApp = KernelApp;

export type KernelOptions = {
  routesFilePaths?: string[];
  routeHandlers?: Record<string, Handler>;
  configService?: ConfigService;
  logger?: Logger;
};

export async function createKernelApp(
  routesFilePaths?: string[],
  routeHandlers: Record<string, Handler> = {},
) {
  const container = createApplicationContainer(routesFilePaths, routeHandlers);
  return container.resolve<KernelApp>("app");
}

/** @deprecated Use KernelOptions. */
export type ServerOptions = KernelOptions;

// Compatibility aliases share the implementation; no second lifecycle is introduced.
export { Kernel as Server, createKernelApp as createServerApp };

function startupNumber(
  config: ConfigService,
  key: "MAX_REQUEST_BODY_BYTES" | "METRICS_PORT",
  fallback: number,
  code: "INVALID_BODY_LIMIT" | "INVALID_METRICS_PORT",
): number {
  try {
    return config.getNumber(key, fallback);
  } catch {
    throw Object.assign(new Error(`${key} must be a finite number`), { code });
  }
}

export class Kernel {
  private instance: ReturnType<typeof Bun.serve> | undefined;
  private metricsServer: ReturnType<typeof Bun.serve> | undefined;
  private startOperation: Promise<void> | undefined;
  private stopOperation: Promise<void> | undefined;
  private draining = false;
  private active = 0;
  private readonly routesFilePaths: string[] | undefined;
  private readonly routeHandlers: Record<string, Handler>;
  private readonly configService: ConfigService | undefined;
  private readonly logger: Logger | undefined;

  constructor(options: KernelOptions = {}) {
    this.routesFilePaths = options.routesFilePaths;
    this.routeHandlers = options.routeHandlers ?? {};
    this.configService = options.configService;
    this.logger = options.logger;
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

  async stop(): Promise<void> {
    if (this.stopOperation) {
      return this.stopOperation;
    }

    const operation = this.stopInternal();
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
    const container = createApplicationContainer(
      this.routesFilePaths,
      this.routeHandlers,
      {
        ...(this.configService
          ? { configService: this.configService }
          : {}),
        ...(this.logger ? { logger: this.logger } : {}),
      },
    );
    const configService =
      await container.resolve<ConfigService>("configService");
    const logger = await container.resolve<Logger>("logger");
    const interceptor = await container.resolve<HttpErrorInterceptor>(
      "httpErrorInterceptor",
    );
    const app = await container.resolve<KernelApp>("app");
    const hostname = configService.get("HOST", "0.0.0.0");
    const port = configService.getNumber("PORT", 4444);
    const maxRequestBodySize = configService.getNumber(
      "MAX_REQUEST_BODY_BYTES",
      16_384,
    );
    if (
      !Number.isSafeInteger(maxRequestBodySize) ||
      maxRequestBodySize < 1 ||
      maxRequestBodySize > 16_384
    ) {
      throw new Error(
        "MAX_REQUEST_BODY_BYTES must be an integer between 1 and 16384",
      );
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
      primaryServer = Bun.serve({
        hostname,
        port,
        maxRequestBodySize,
        idleTimeout: 10,
        fetch: async (request, bunServer) => {
          if (this.draining) return new Response(null, { status: 503 });
          this.active += 1;
          metrics.active += 1;
          const started = performance.now();
          const route = routeLabel(request.url);
          let status = 500;
          bunServer.timeout(request, 10);
          try {
            const admitted = await this.admitRequest(
              request,
              bunServer,
              maxRequestBodySize,
              (nextStatus) => {
                status = nextStatus;
              },
            );
            if (admitted instanceof Response) {
              return admitted;
            }
            const response = await app.fetch(admitted);
            status = response.status;
            return response;
          } finally {
            metrics.observe(
              route,
              status,
              (performance.now() - started) / 1000,
            );
            metrics.active -= 1;
            this.active -= 1;
          }
        },
        error(error) {
          return interceptor.handleBunError(error);
        },
      });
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

  private async admitRequest(
    request: Request,
    server: Bun.Server<unknown>,
    maxRequestBodySize: number,
    setStatus: (status: number) => void,
  ): Promise<Request | Response> {
    if (!request.body) {
      return request;
    }

    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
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
      }, 5_000);
    } catch (error) {
      void reader.cancel().catch(() => { });
      const status = error instanceof RangeError ? 413 : 408;
      setStatus(status);
      server.timeout(request, 1);
      return new Response(null, {
        status,
        headers: { Connection: "close" },
      });
    }

    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: bytes,
    });
  }

  private handleMetricsRequest(request: Request): Response {
    try {
      const pathname = new URL(request.url).pathname;
      return pathname === "/metrics" && request.method === "GET"
        ? new Response(metrics.render(), {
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

  private async stopInternal(): Promise<void> {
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
      return;
    }

    this.draining = true;
    const errors: unknown[] = [];
    if (metricsServer) {
      try {
        await metricsServer.stop(true);
      } catch (error) {
        errors.push(error);
      }
    }

    if (primaryServer) {
      try {
        await withDeadline(async () => {
          await primaryServer.stop(false);
          while (this.active > 0) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        }, 10_000);
      } catch (error) {
        errors.push(error);
        try {
          await withDeadline(async () => {
            await primaryServer.stop(true);
          }, 1_000);
        } catch (forceStopError) {
          errors.push(forceStopError);
        }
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
