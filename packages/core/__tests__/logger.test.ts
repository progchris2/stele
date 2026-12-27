import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createApplicationContainer } from "../DI/application-container";
import { ConfigService } from "../services/config.service";
import {
  createLogger,
  InMemoryLoggerAdapter,
  Logger,
  PinoLoggerAdapter,
  type LogEntry,
} from "../services/logger";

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
  it("only loads the logger and formatter when selected", () => {
    // Use a clean module cache, independent of adapters used by other tests.
    const result = execFileSync("bun", ["-e", `
      import { InMemoryLoggerAdapter, PinoLoggerAdapter } from "./index.ts";
      const loaded = () => ["pino", "pino-pretty"].map(
        name => !!require.cache[require.resolve(name)]
      );
      new InMemoryLoggerAdapter();
      const memory = loaded();
      new PinoLoggerAdapter({ safe: true });
      const production = loaded();
      new PinoLoggerAdapter({ pretty: true });
      console.log(JSON.stringify([memory, production, loaded()]));
    `], { cwd: new URL("../", import.meta.url), encoding: "utf8" });
    expect(JSON.parse(result)).toEqual([[false, false], [true, false], [true, true]]);
  });

  it("skips preparing disabled log entries without affecting enabled levels", () => {
    const { destination, chunks } = captureDestination();
    const adapter = new PinoLoggerAdapter({ level: "warn", safe: true, destination });
    const unused = {
      get requestId(): string { throw new Error("disabled context was read"); },
    };
    adapter.debug("HTTP request", unused);
    adapter.info("HTTP request", unused);
    adapter.warn("HTTP request rejected", { status: 403 });
    expect(chunks).toHaveLength(1);
    expect(JSON.parse(chunks[0]!)).toMatchObject({ msg: "http_rejected", status: 403 });
  });

  describe.each(["safe adapter", "production factory"] as const)(
    "%s message mapping",
    (source) => {
      it.each([
        "constructor",
        "toString",
        "hasOwnProperty",
        "__proto__",
        "valueOf",
        "toLocaleString",
        "isPrototypeOf",
        "propertyIsEnumerable",
        "__defineGetter__",
        "__defineSetter__",
        "__lookupGetter__",
        "__lookupSetter__",
      ])(
        "maps inherited name %s to a fixed string event at every level",
        (message) => {
          const { chunks, destination } = captureDestination();
          const logger =
            source === "safe adapter"
              ? new Logger(
                  new PinoLoggerAdapter({
                    safe: true,
                    level: "debug",
                    destination,
                  }),
                )
              : createLogger(
                  new ConfigService({
                    NODE_ENV: "production",
                    LOG_LEVEL: "debug",
                  }),
                  { destination },
                );
          logger.log(message);
          logger.debug(message);
          logger.info(message);
          logger.warn(message);
          logger.error(message, new Error("error-secret"));
          expect(chunks).toHaveLength(5);
          for (const chunk of chunks) {
            const entry = JSON.parse(chunk);
            expect(typeof entry.msg).toBe("string");
            expect(entry.msg).toBe("application_event");
            expect(chunk).not.toContain("error-secret");
          }
        },
      );

      it.each([
        ["HTTP request", "http_request"],
        ["Unhandled HTTP request error", "http_error"],
        ["HTTP request rejected", "http_rejected"],
        ["Server started", "server_started"],
        ["OIDC authorization transaction created", "authorization_created"],
        ["unknown event", "application_event"],
      ])("preserves the own mapping for %s", (message, event) => {
        const { chunks, destination } = captureDestination();
        const logger =
          source === "safe adapter"
            ? new Logger(new PinoLoggerAdapter({ safe: true, destination }))
            : createLogger(new ConfigService({ NODE_ENV: "production" }), {
                destination,
              });
        logger.info(message);
        expect(JSON.parse(chunks.join("")).msg).toBe(event);
      });
    },
  );
  it("retains only known safe production fields, never raw errors or arbitrary PII", () => {
    const { chunks, destination } = captureDestination();
    const logger = createLogger(new ConfigService({ NODE_ENV: "production" }), {
      destination,
    });
    const cause = new Error("cause-secret");
    const error = new Error("message-secret", { cause });
    error.stack = "stack-secret";
    logger.error("Unhandled HTTP request error", error, {
      requestId: "123e4567-e89b-42d3-a456-426614174000",
      method: "POST",
      pathname: "/accounts?token=query-secret",
      status: 500,
      category: "unhandled",
      email: "pii-secret@example.test",
      Authorization: "Bearer auth-secret",
      Cookie: "cookie-secret",
      "Set-Cookie": "set-cookie-secret",
      password: "password-secret",
      body: { email: "body-secret@example.test" },
      custom: "extra-secret",
    });
    const output = chunks.join("");
    expect(JSON.parse(output)).toMatchObject({
      msg: "http_error",
      method: "POST",
      status: 500,
      requestId: "123e4567-e89b-42d3-a456-426614174000",
      category: "unhandled",
    });
    for (const secret of [
      "cause-secret",
      "message-secret",
      "stack-secret",
      "pii-secret",
      "auth-secret",
      "cookie-secret",
      "set-cookie-secret",
      "query-secret",
      "password-secret",
      "body-secret",
      "extra-secret",
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(JSON.parse(output)).not.toHaveProperty("pathname");
    expect(error.cause).toBe(cause);
    expect(error.message).toBe("message-secret");
    expect(error.stack).toBe("stack-secret");
  });

  it.each(["/reset/token-secret-ABC123", "/users/15551234567"])(
    "omits raw production path %s and hashes arbitrary IDs",
    (pathname) => {
      const { chunks, destination } = captureDestination();
      const logger = new Logger(
        new PinoLoggerAdapter({ safe: true, destination }),
      );
      logger.info("HTTP request", {
        requestId: "------------------------------------",
        method: "method-secret",
        pathname,
        category: "category-secret",
      });
      const entry = JSON.parse(chunks.join(""));
      expect(entry).not.toHaveProperty("requestId");
      expect(entry.requestIdHash).toBe(
        createHash("sha256")
          .update("------------------------------------")
          .digest("hex"),
      );
      expect(chunks.join("")).not.toContain(pathname);
      expect(entry).not.toHaveProperty("method");
      expect(entry).not.toHaveProperty("pathname");
      expect(entry).not.toHaveProperty("category");
    },
  );

  it.each(["not-a-digest-secret", "A".repeat(64), "a".repeat(63)])(
    "rejects malformed requestIdHash %s in safe mode",
    (requestIdHash) => {
      const { chunks, destination } = captureDestination();
      const logger = new Logger(
        new PinoLoggerAdapter({ safe: true, destination }),
      );
      logger.info("HTTP request", { requestIdHash });
      expect(JSON.parse(chunks.join(""))).not.toHaveProperty("requestIdHash");
    },
  );

  it("redacts known structured credential fields outside production without claiming arbitrary string safety", () => {
    const { chunks, destination } = captureDestination();
    const logger = new Logger(new PinoLoggerAdapter({ destination }));
    logger.info("Custom application message", {
      authorization: "auth-secret",
      cookie: "cookie-secret",
      "set-cookie": "set-cookie-secret",
      token: "token-secret",
      password: "password-secret",
      email: "email-secret",
      headers: {
        Authorization: "header-secret",
        Cookie: "header-cookie-secret",
        "Set-Cookie": "header-set-secret",
      },
      body: { arbitrary: "body-secret" },
      custom: "caller-owned-text",
    });
    const output = chunks.join("");
    for (const secret of [
      "auth-secret",
      "cookie-secret",
      "set-cookie-secret",
      "token-secret",
      "password-secret",
      "email-secret",
      "header-secret",
      "header-cookie-secret",
      "header-set-secret",
      "body-secret",
    ])
      expect(output).not.toContain(secret);
    expect(output).toContain("caller-owned-text");
  });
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
