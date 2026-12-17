import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withValidation, type StandardSchemaV1 } from "../http/validation";
import { Kernel } from "../kernel";
import { ConfigService } from "../services/config.service";
import { InMemoryLoggerAdapter, Logger } from "../services/logger";

async function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = createServer();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address();
      if (!address || typeof address === "string") {
        socket.close();
        reject(new Error("Expected allocated TCP port"));
        return;
      }
      socket.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

const bodySchema = {
  "~standard": {
    version: 1,
    vendor: "integration",
    validate(value: unknown) {
      return { value };
    },
  },
} satisfies StandardSchemaV1;

describe("VAL01 over real Kernel HTTP", () => {
  it("keeps route validation errors distinct from Kernel body admission", async () => {
    const port = await allocatePort();
    const directory = await mkdtemp(join(tmpdir(), "stele-validation-"));
    const routes = join(directory, "routes.yml");
    const server = new Kernel({
      routesFilePaths: [routes],
      routeHandlers: {
        validated: withValidation({ body: bodySchema }, () => new Response("ok")),
      },
      configService: new ConfigService({
        HOST: "127.0.0.1",
        PORT: String(port),
        METRICS_PORT: "0",
        MAX_REQUEST_BODY_BYTES: "16384",
      }),
      logger: new Logger(new InMemoryLoggerAdapter()),
    });

    try {
      await writeFile(routes, "routes:\n  - method: POST\n    path: /validated\n    handlerKey: validated\n");
      await server.start();
      const url = `http://127.0.0.1:${port}/validated`;

      const invalid = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{",
      });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ code: "INVALID_JSON" });

      const unsupported = await fetch(url, { method: "POST", body: "{}" });
      expect(unsupported.status).toBe(415);
      expect(await unsupported.json()).toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });

      const oversized = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: "x".repeat(16_384) }),
      });
      expect(oversized.status).toBe(413);
      expect(await oversized.text()).toBe("");
    } finally {
      await server.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
