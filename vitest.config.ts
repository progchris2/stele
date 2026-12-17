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
      "@stele/core": resolve(import.meta.dirname, "packages/core/index.ts"),
    },
  },
});
