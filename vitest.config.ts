import { defineConfig } from "vitest/config";

// Workspace packages resolve to their TypeScript source (the `source` export condition), so tests need no prebuild.
const conditions = ["cairn-source", "node", "import", "module", "default"];
const include = ["tests/**/*.test.ts", "packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts"];
// Tests that bind Cairn's test ports (7311–7313, BUILD-RULES) are named `*.net.test.ts` and run one file at a time,
// so two files never fight over a port (D-P4-12).
const NET = "**/*.net.test.ts";

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: conditions } },
  test: {
    // Other builds share this laptop; a 5 s default flakes under load (UpFork lesson L-VPZW).
    testTimeout: 20_000,
    projects: [
      { extends: true, test: { name: "unit", include, exclude: [NET, "**/node_modules/**"] } },
      { extends: true, test: { name: "net", include: include.map((g) => g.replace("*.test.ts", "*.net.test.ts")), fileParallelism: false } },
    ],
  },
});
