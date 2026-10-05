import { describe, expect, it } from "bun:test";
import { createServer as createTcpServer } from "node:net";
import { Server } from "../server";
import { ConfigService } from "../services/config.service";
import {
  InMemoryLoggerAdapter,
  Logger,
} from "../services/logger";

async function availablePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createTcpServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to allocate a port"));
        return;
      }
      server.close((error) => {
        if (error) reject(error);
        else resolvePort(address.port);
      });
    });
  });
}

function testServer(
  port: number,
  metricsPort = 0,
  logger = new Logger(new InMemoryLoggerAdapter()),
): Server {
  return new Server({
    routesFilePaths: [],
    configService: new ConfigService({
      HOST: "127.0.0.1",
      PORT: String(port),
      METRICS_PORT: String(metricsPort),
    }),
    logger,
  });
}

async function assertPortReusable(port: number): Promise<void> {
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: () => new Response("available"),
  });
  await probe.stop(true);
}

describe("Server lifecycle", () => {
  it("serializes simultaneous start and stop calls", async () => {
    const port = await availablePort();
    const adapter = new InMemoryLoggerAdapter();
    const server = testServer(port, 0, new Logger(adapter));

    await Promise.all(Array.from({ length: 20 }, () => server.start()));
    const response = await fetch(`http://127.0.0.1:${port}/missing`);
    expect(response.status).toBe(404);
    expect(
      adapter.entries.filter((entry) => entry.message === "Server started"),
    ).toHaveLength(1);

    await Promise.all(Array.from({ length: 20 }, () => server.stop()));
    await assertPortReusable(port);
  });

  it("rolls back the primary listener when the metrics port is occupied", async () => {
    const primaryPort = await availablePort();
    const metricsPort = await availablePort();
    const blocker = Bun.serve({
      hostname: "127.0.0.1",
      port: metricsPort,
      fetch: () => new Response("occupied"),
    });
    const server = testServer(primaryPort, metricsPort);
    let blockerActive = true;

    try {
      await expect(server.start()).rejects.toThrow();
      await assertPortReusable(primaryPort);

      await blocker.stop(true);
      blockerActive = false;
      await server.start();
      await server.stop();
      await assertPortReusable(primaryPort);
      await assertPortReusable(metricsPort);
    } finally {
      await server.stop();
      if (blockerActive) {
        await blocker.stop(true);
      }
    }
  });

  it("completes a stop requested while startup is in progress", async () => {
    const port = await availablePort();
    const server = testServer(port);

    const starting = server.start();
    const stopping = server.stop();
    await Promise.all([starting, stopping]);

    await assertPortReusable(port);
    await server.stop();
  });
});
