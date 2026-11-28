import { defineConfig, devices } from "@playwright/test";

// E2E tests run against the built single file opened from file:// (SPEC §9).
// Build first: `bun run build`.
export default defineConfig({
  testDir: "test/e2e",
  testMatch: "**/*.spec.ts",
  timeout: 60_000,
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  use: { acceptDownloads: true },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    // WebKit needs host libraries Playwright only ships for Ubuntu/Debian.
    ...(process.env.CI || process.env.PW_WEBKIT ? [{ name: "webkit", use: { ...devices["Desktop Safari"] } }] : []),
  ],
});
