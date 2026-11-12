import { defineConfig } from "@playwright/test";

/**
 * End-to-end proofs of P1, run against the packaged build (`pnpm package` first), installed per-user by the global
 * setup. `pnpm test:e2e`. Serial: each test starts its own app instance and some kill processes.
 */
export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // Other builds share this laptop; startup can be slow under load.
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  outputDir: "test-results",
});
