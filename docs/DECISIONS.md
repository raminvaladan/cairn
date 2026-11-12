# Cairn — decisions

Every choice the brief left open, with the reason. Numbered `D-<phase>-<n>`. A later phase that reverses one adds a
new entry pointing back, never edits the old one.

## P0 (2026-11-12)

**D-P0-01. TypeScript 6.0.3, not the latest 7.0.2.** `typescript-eslint@8.72.2` (latest) declares a peer of
`typescript >=4.8.4 <6.1.0`, so 7.x is unsupported by the lint tooling. 6.0.3 is the newest release in that range.
Revisit when typescript-eslint widens its peer range (check `npm view typescript-eslint peerDependencies`).

**D-P0-02. Import boundaries enforced with ESLint's built-in `no-restricted-imports`, plus one small local rule,
not a plugin.** The built-in rule covers static imports and re-exports and puts its name in the output; a 40-line
local rule (`cairn/no-restricted-dynamic-import`) applies the same pattern groups to `import("x")` and `require("x")`,
which the built-in rule does not see (measured: LESSONS P0.2). No new dependency (eslint-plugin-import or
eslint-plugin-boundaries) is needed, so there is less to pin and audit.

**D-P0-03. The whole "may import" column of §3.1 is enforced, not only the two named rules.** It costs nothing more
because the config builds every area from one table, and it stops `db` from importing `core` (a cycle) or desktop
from importing `core` directly (which §3.1 forbids: core "only as a spawned process"). The renderer additionally may
import only `@cairn/protocol` among workspace packages, because every other package is Node-side.

**D-P0-04. Package names `@cairn/<folder>`, all `private: true`, version `0.0.0`.** Internal names only; nothing is
published to npm. The scope is not a claim on the public name (brief §2.7 stays open).

**D-P0-05. `packages/protocol` may not import Node built-ins either.** The renderer loads it (through desktop), so a
Node import there would break the renderer rule one step removed. Enforced in lint from P0.

**D-P0-06. `@types/node` on the 22 line (22.20.5).** The core runs on Node 22 under `apps/cli` and on Electron's
Node 24.22.2 in the app. Typing against the lower one means nothing compiles that is missing on either.

**D-P0-07. `packageManager: pnpm@12.8.1`**, the version installed and used, not 12.18.0 (latest). Pinning a version
that is not installed would make corepack try a download on this network for no gain in P0. P1 may move it.

**D-P0-08. Compiler strictness beyond the brief:** `exactOptionalPropertyTypes`, `noImplicitOverride`,
`noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `verbatimModuleSyntax`,
`isolatedModules`, on top of `strict` and `noUncheckedIndexedAccess`. Cheapest to turn on before the first line of
code; much more expensive later. Base config is `module`/`moduleResolution: NodeNext`; the renderer's config (P1)
overrides to `Bundler`.

**D-P0-09. Lint is not type-aware in P0** (`tseslint.configs.recommended`, not `recommendedTypeChecked`). Type-aware
rules need a `tsconfig` per area and slow every lint; there is no code to check yet. P1 may switch when it adds the
per-package tsconfigs.

**D-P0-10. The boundary proof is a test, not only a manual step.** `tests/lint-boundaries.test.ts` runs ESLint's API
on short source texts at real workspace paths (no files written), so the rules stay proven in every phase's test run.

**D-P0-11. Root `build` is `pnpm -r --if-present run build`.** On the P0 scaffold no package has a build script, so
it exits 0 having built nothing (stated plainly in PROGRESS). Each phase that adds a buildable package adds its own
`build`.

**D-P0-12. `services/gateway` stays in this workspace as brief §3.1 says**, though brief §1 says the server's code
stays closed while the app's code will be public. That conflict is Ramin's to settle (open question in PROGRESS);
nothing in P0 depends on the answer, and the folder holds only a `package.json`.

**D-P0-13. Vitest `testTimeout` 20 s.** Other builds load this laptop; UpFork lesson L-VPZW reports random 5 s
timeouts under load with Vitest 5.

**D-P0-14. Line endings LF in the repository** (`.gitattributes` `* text=auto eol=lf`, `.editorconfig`), so diffs and
content hashes (backups, checksums) do not depend on the checkout's platform.
