import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: "http://127.0.0.1:8000",
    headless: true
  },
  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:8000",
    reuseExistingServer: true,
    timeout: 120_000
  }
});
