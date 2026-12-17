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
      "@stele/core": path.resolve(root, "packages/core/index.ts"),
    },
  },
});