import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "test",
  timeout: 40_000,
  expect: { timeout: 12_000 },
  fullyParallel: true,
  workers: 3,
  reporter: "list",
  use: { channel: "chromium", baseURL: "http://localhost:8895", viewport: { width: 390, height: 844 } },
  webServer: { command: "bun test/servers.ts", url: "http://localhost:8895", reuseExistingServer: !process.env.CI, gracefulShutdown: { signal: "SIGTERM", timeout: 5000 } },
});
