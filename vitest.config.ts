import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["packages/**/*.{test,spec}.ts"],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "tests/application-origin/**",
    ],
  },
  resolve: {
    alias: {
      "stele-core/cli": resolve(import.meta.dirname, "packages/core/cli/config.ts"),
      "stele-core/scheduler": resolve(import.meta.dirname, "packages/core/cli/scheduler.ts"),
      "stele-sse/browser": resolve(import.meta.dirname, "packages/stele-sse/src/browser.ts"),
      "stele-sse/fetch": resolve(import.meta.dirname, "packages/stele-sse/src/fetch.ts"),
      "stele-sse": resolve(import.meta.dirname, "packages/stele-sse/src/index.ts"),
      "stele-websocket/client": resolve(import.meta.dirname, "packages/stele-websocket/src/client.ts"),
      "stele-websocket/examples/reservation": resolve(import.meta.dirname, "packages/stele-websocket/examples/reservation.ts"),
      "stele-websocket/examples/contract": resolve(import.meta.dirname, "packages/stele-websocket/examples/contract.ts"),
      "stele-websocket": resolve(import.meta.dirname, "packages/stele-websocket/src/index.ts"),
      "stele-tcp/client": resolve(import.meta.dirname, "packages/stele-tcp/src/client.ts"),
      "stele-tcp": resolve(import.meta.dirname, "packages/stele-tcp/src/index.ts"),
      "stele-udp/client": resolve(import.meta.dirname, "packages/stele-udp/src/client.ts"),
      "stele-udp": resolve(import.meta.dirname, "packages/stele-udp/src/index.ts"),
      "stele-grpc/client": resolve(import.meta.dirname, "packages/stele-grpc/src/client.ts"),
      "stele-grpc": resolve(import.meta.dirname, "packages/stele-grpc/src/index.ts"),
      "stele-transport/testing": resolve(import.meta.dirname, "packages/stele-transport/src/testing.ts"),
      "stele-transport": resolve(import.meta.dirname, "packages/stele-transport/src/index.ts"),
      "stele-cqrs": resolve(import.meta.dirname, "packages/stele-cqrs/src/index.ts"),
      "stele-events": resolve(import.meta.dirname, "packages/stele-events/src/index.ts"),
      "stele-upload": resolve(import.meta.dirname, "packages/stele-upload/src/index.ts"),
      "stele-auth": resolve(import.meta.dirname, "packages/stele-auth/src/index.ts"),
      "stele-redis": resolve(import.meta.dirname, "packages/stele-redis/src/index.ts"),
      "stele-core": resolve(import.meta.dirname, "packages/core/index.ts"),
    },
  },
});
