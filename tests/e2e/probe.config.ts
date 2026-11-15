import { defineConfig } from "@playwright/test";

process.env["CAIRN_UPFORK_URL"] ??= "http://127.0.0.1:7310";

/**
 * S1's diagnostic probes (`*.probe.ts`), kept apart from the proofs: `pnpm test:e2e:probe`, against the unpacked
 * build named by CAIRN_E2E_EXE (no install). They measure and print; they assert nothing about the product.
 */
export default defineConfig({
  testDir: ".",
  testMatch: /.*\.probe\.ts$/,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 600_000,
  reporter: [["list"]],
  outputDir: "../../test-results/probe",
});
