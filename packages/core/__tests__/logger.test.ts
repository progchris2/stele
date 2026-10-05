import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createApplicationContainer } from "@stele/DI/application-container";
import { ConfigService } from "@stele/services/config.service";
import {
  createLogger,
  InMemoryLoggerAdapter,
  Logger,
  PinoLoggerAdapter,
  type LogEntry,
} from "@stele/services/logger";

function captureDestination() {
  const chunks: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });

  return { chunks, destination };
}

describe("Logger", () => {
  it("delegates structured entries to its adapter", () => {
    const entries: LogEntry[] = [];
    const adapter = new InMemoryLoggerAdapter("info", (entry) =>
      entries.push(entry),
    );
    const logger = new Logger(adapter);

    logger.info("Request received", { method: "GET", pathname: "/" });

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: "info",
      message: "Request received",
      context: { method: "GET", pathname: "/" },
    });
    expect(entries[0]?.timestamp).toEqual(expect.any(String));
  });

  it("filters entries below the Pino configured level", () => {
    const { chunks, destination } = captureDestination();
    const logger = new Logger(
      new PinoLoggerAdapter({ level: "warn", destination }),
    );

    logger.debug("Debug message");
    logger.info("Info message");
    logger.warn("Warning message");

    expect(chunks).toHaveLength(1);
    expect(JSON.parse(chunks[0] ?? "{}")).toMatchObject({
      level: 40,
      msg: "Warning message",
    });
  });

  it("serializes errors with the Pino standard serializer", () => {
    const { chunks, destination } = captureDestination();
    const logger = new Logger(
      new PinoLoggerAdapter({ level: "error", destination }),
    );

    logger.error("Request failed", new Error("Database unavailable"), {
      requestId: "req-1",
    });

    expect(JSON.parse(chunks[0] ?? "{}")).toMatchObject({
      level: 50,
      msg: "Request failed",
      requestId: "req-1",
      err: {
        type: "Error",
        message: "Database unavailable",
        stack: expect.any(String),
      },
    });
  });

  it("writes pretty output through Pino without ANSI colors when disabled", () => {
    const { chunks, destination } = captureDestination();
    const logger = createLogger(
      new ConfigService({
        NODE_ENV: "development",
        NO_COLOR: "1",
      }),
      { destination },
    );

    logger.info("Ready", { port: 3000 });

    const output = chunks.join("");
    expect(output).toContain("INFO");
    expect(output).toContain("Ready");
    expect(output).toContain("port: 3000");
    expect(output).not.toContain("\u001b[");
  });

  it("writes colored pretty output through Pino when colors are enabled", () => {
    const { chunks, destination } = captureDestination();
    const logger = createLogger(
      new ConfigService({ NODE_ENV: "development" }),
      { destination },
    );

    logger.warn("Slow request", { durationMs: 1200 });

    const output = chunks.join("");
    expect(output).toContain("Slow request");
    expect(output).toContain("\u001b[");
  });

  it("resolves the provided logger as an application singleton", async () => {
    const config = new ConfigService({ LOG_LEVEL: "error" });
    const logger = new Logger(new InMemoryLoggerAdapter("error"));
    const container = createApplicationContainer(
      undefined,
      {},
      {
        configService: config,
        logger,
      },
    );

    const first = await container.resolve<Logger>("logger");
    const second = await container.resolve<Logger>("logger");

    expect(first).toBe(logger);
    expect(second).toBe(logger);
  });
});
