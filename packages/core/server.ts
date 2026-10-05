import { createApplicationContainer } from "@stele/DI/application-container";
import type { HttpErrorInterceptor } from "@stele/http/http-error.interceptor";
import type { Handler } from "@stele/router/definitions";
import type { ConfigService } from "@stele/services/config.service";
import type { Logger } from "@stele/services/logger";
import { withDeadline } from "@stele/services/deadline";
import { metrics, routeLabel } from "@stele/services/metrics";

export type ServerApp = {
  fetch: (req: Request) => Promise<Response>;
};

export type ServerOptions = {
  routesFilePaths?: string[];
  routeHandlers?: Record<string, Handler>;
  configService?: ConfigService;
  logger?: Logger;
};

export async function createServerApp(
  routesFilePaths?: string[],
  routeHandlers: Record<string, Handler> = {},
) {
  const container = createApplicationContainer(routesFilePaths, routeHandlers);
  return container.resolve<ServerApp>("app");
}

export class Server {
  private instance?: ReturnType<typeof Bun.serve>;
  private metricsServer?: ReturnType<typeof Bun.serve>;
  private draining = false;
  private active = 0;
  private readonly routesFilePaths?: string[];
  private readonly routeHandlers: Record<string, Handler>;
  private readonly configService?: ConfigService;
  private readonly logger?: Logger;

  constructor(options: ServerOptions = {}) {
    this.routesFilePaths = options.routesFilePaths;
    this.routeHandlers = options.routeHandlers ?? {};
    this.configService = options.configService;
    this.logger = options.logger;
  }

  async start() {
    if (this.instance) {
      return;
    }

    const container = createApplicationContainer(
      this.routesFilePaths,
      this.routeHandlers,
      { configService: this.configService, logger: this.logger },
    );
    const configService =
      await container.resolve<ConfigService>("configService");
    const logger = await container.resolve<Logger>("logger");
    const interceptor = await container.resolve<HttpErrorInterceptor>(
      "httpErrorInterceptor",
    );
    const app = await container.resolve<ServerApp>("app");
    const hostname = configService.get("HOST", "0.0.0.0");
    const port = configService.getNumber("PORT", 4444);
    const maxRequestBodySize = configService.getNumber(
      "MAX_REQUEST_BODY_BYTES",
      16_384,
    );
    if (!Number.isSafeInteger(maxRequestBodySize) || maxRequestBodySize < 1 || maxRequestBodySize > 16_384) {
      throw new Error("MAX_REQUEST_BODY_BYTES must be an integer between 1 and 16384");
    }

    const metricsPort = configService.getNumber("METRICS_PORT", 0);
    if (!Number.isSafeInteger(metricsPort) || metricsPort < 0 || metricsPort > 65535) {
      throw new Error("METRICS_PORT must be between 0 and 65535");
    }
    this.draining = false;

    this.instance = Bun.serve({
      hostname,
      port,
      maxRequestBodySize,
      idleTimeout: 10,
      fetch: async (req, server) => {
        if (this.draining) return new Response(null, { status: 503 });
        this.active += 1;
        metrics.active += 1;
        const started = performance.now();
        const route = routeLabel(req.url);
        let status = 500;
        // Bun applies this idle timeout to the actual request socket.
        server.timeout(req, 10);
        try {
          let admitted = req;
          if (req.body) {
            const reader = req.body.getReader();
            const chunks: Uint8Array[] = [];
            let size = 0;
            try {
              await withDeadline(async () => {
                while (true) {
                  const chunk = await reader.read();
                  if (chunk.done) break;
                  size += chunk.value.byteLength;
                  if (size > maxRequestBodySize) throw new RangeError("Body limit exceeded");
                  chunks.push(chunk.value);
                }
              }, 5_000);
            } catch (error) {
              void reader.cancel().catch(() => { });
              status = error instanceof RangeError ? 413 : 408;
              server.timeout(req, 1);
              return new Response(null, { status, headers: { Connection: "close" } });
            }
            const bytes = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
            admitted = new Request(req.url, { method: req.method, headers: req.headers, body: bytes });
          }
          const response = await app.fetch(admitted);
          status = response.status;
          return response;
        } finally {
          metrics.observe(route, status, (performance.now() - started) / 1000);
          metrics.active -= 1;
          this.active -= 1;
        }
      },
      error(error) {
        return interceptor.handleBunError(error);
      },
    });

    if (metricsPort) {
      this.metricsServer = Bun.serve({
        hostname: "127.0.0.1",
        port: metricsPort,
        maxRequestBodySize: 1,
        idleTimeout: 5,
        fetch: (request) => new URL(request.url).pathname === "/metrics" && request.method === "GET"
          ? new Response(metrics.render(), { headers: { "Content-Type": "text/plain; version=0.0.4", "Cache-Control": "no-store" } })
          : new Response(null, { status: 404 }),
      });
    }
    logger.info("Server started", { hostname, port });
  }

  async stop() {
    if (!this.instance) {
      return;
    }

    this.draining = true;
    await this.metricsServer?.stop(true);
    this.metricsServer = undefined;
    const instance = this.instance;
    try {
      await withDeadline(async () => {
        await instance.stop(false);
        while (this.active > 0) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }, 10_000);
    } catch (error) {
      await withDeadline(async () => { await instance.stop(true); }, 1_000);
      throw error;
    } finally {
      this.instance = undefined;
    }
  }
}
