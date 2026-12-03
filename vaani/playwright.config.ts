import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run against a REAL Supabase stack (local `supabase start` in CI, or a
 * staging project) with the Edge Functions served. Nothing is mocked.
 * Required env: E2E_SUPABASE_URL, E2E_ANON_KEY, E2E_SERVICE_ROLE_KEY, E2E_DB_URL.
 * The app is built with VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY pointing at the same stack.
 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:4173",
    locale: "ta-IN",
    timezoneId: "Asia/Kolkata",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
  ],
  webServer: process.env.E2E_BASE_URL ? undefined : {
    command: "npm run preview -- --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
  },
});
