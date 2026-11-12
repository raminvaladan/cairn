import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts", "services/*/src/**/*.test.ts"],
    // Other builds share this laptop; a 5 s default flakes under load (UpFork lesson L-VPZW).
    testTimeout: 20_000,
  },
});
