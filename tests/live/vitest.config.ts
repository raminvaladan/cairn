import { defineConfig } from "vitest/config";

// L1: the live suite (`pnpm test:live`): real models, the network, a key in the environment. Its own config, so the
// default suites never include it (their globs end in `.test.ts`; these files end in `.live.ts`).
const conditions = ["cairn-source", "node", "import", "module", "default"];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: conditions } },
  test: {
    include: ["tests/live/**/*.live.ts"],
    // A model's run of every task three times takes hours: no per-test limit beyond the suite's own session ceiling.
    testTimeout: 12 * 3_600_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    maxConcurrency: 8,
  },
});
