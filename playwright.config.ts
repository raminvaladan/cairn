import { defineConfig } from "@playwright/test";

// P9: the installed app talks to UpFork. In the tests it never reaches upfork.dev: by default UpFork is a port of this
// machine where nothing listens (7310), so its background work fails at once; P9's spec starts its fake on 7312.
process.env["CAIRN_UPFORK_URL"] ??= "http://127.0.0.1:7310";

/**
 * End-to-end proofs of P1, run against the packaged build (`pnpm package:test` first), installed per-user by the global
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
  // S1: the isolation reporter looks at the machine between tests (leftover processes, ports, the person's data).
  reporter: [["list"], ["./tests/e2e/isolation-reporter.ts"]],
  outputDir: "test-results",
});
