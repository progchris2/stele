import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4646";

export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: {
    baseURL,
    browserName: "chromium",
    channel: process.env.BROWSER_CHANNEL,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "bun ../playground/main.ts --site",
      env: { HOST: "127.0.0.1", PORT: "4646", SITE_URL: baseURL, NODE_ENV: "production" },
      url: baseURL + "/health/ready",
      timeout: 15_000,
    },
    {
      command: "node scripts/preview.mjs",
      env: { PORT: "4647" },
      url: "http://127.0.0.1:4647/stele/",
      timeout: 15_000,
    },
  ],
});
