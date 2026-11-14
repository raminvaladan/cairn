// `pnpm test:upfork`: P9's and P9b's proofs against a local UpFork API, required (a missing API fails it instead of skipping).
// Start the API first (docs/PROGRESS.md, P9, "The local UpFork API"); CAIRN_UPFORK_API names it (default 127.0.0.1:5781).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const run = spawnSync(process.execPath, [fileURLToPath(new URL("../../node_modules/vitest/vitest.mjs", import.meta.url)), "run", "packages/core/src/upfork/p9-local-api.net.test.ts", "packages/core/src/upfork/p9b-local-api.net.test.ts"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CAIRN_UPFORK_PROOF: "1" },
});
process.exit(run.status ?? 1);
