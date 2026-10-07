import path from "node:path";
import { defineConfig } from "vitest/config";

const root = import.meta.dirname;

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
      "@stele/core/kernel": path.resolve(root, "packages/core/kernel.ts"),
      "@stele/core/server": path.resolve(root, "packages/core/kernel.ts"),
      "@stele/core/router": path.resolve(root, "packages/core/router/definitions.ts"),
      "@stele/core/modules": path.resolve(root, "packages/core/modules/application-module.ts"),
      "@stele/core/resources": path.resolve(root, "packages/core/resources/lifecycle.ts"),
      "@stele/core/services/config": path.resolve(root, "packages/core/services/config.service.ts"),
      "@stele/core/services/logger": path.resolve(root, "packages/core/services/logger/index.ts"),
      "@stele/core/services/metrics": path.resolve(root, "packages/core/services/metrics.ts"),
      "@stele/core/services/deadline": path.resolve(root, "packages/core/services/deadline.ts"),
      "@stele/core/services/readiness": path.resolve(root, "packages/core/services/readiness.ts"),
      "@stele/core/DI": path.resolve(root, "packages/core/DI/container.ts"),
      "@stele/core/testing": path.resolve(root, "packages/core/testing/test-application.ts"),
      "@stele/core": path.resolve(root, "packages/core/index.ts"),
    },
  },
});