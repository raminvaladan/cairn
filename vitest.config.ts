import { defineConfig } from "vitest/config";

// Workspace packages resolve to their TypeScript source (the `source` export condition), so tests need no prebuild.
const conditions = ["source", "node", "import", "module", "default"];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: conditions } },
  test: {
    include: ["tests/**/*.test.ts", "packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts", "services/*/src/**/*.test.ts"],
    // Other builds share this laptop; a 5 s default flakes under load (UpFork lesson L-VPZW).
    testTimeout: 20_000,
  },
});
