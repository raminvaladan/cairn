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
**Settled by Ramin, 2026-11-12:** the gateway is built in UpFork's private repository, not here. The orchestrator
removed `services/gateway`, its workspace entry and its lint row after P1; phase P15 runs in that repository.
The same day he chose the licence of this repository: **Apache-2.0** (`LICENSE`, and `license` in every
`package.json`).

**D-P0-13. Vitest `testTimeout` 20 s.** Other builds load this laptop; UpFork lesson L-VPZW reports random 5 s
timeouts under load with Vitest 5.

**D-P0-14. Line endings LF in the repository** (`.gitattributes` `* text=auto eol=lf`, `.editorconfig`), so diffs and
content hashes (backups, checksums) do not depend on the checkout's platform.

## P1 (2026-11-12)

**D-P1-01. A ninth workspace package, `packages/logging` (`@cairn/logging`).** Main, the core and the CLI all need the
same logger and, above all, the same redaction. Main may not import core (brief §3.1) and protocol holds no logic, so
the one shared place is a small package of its own: Node only, no Electron (lint rule 1 covers it, being under
`packages/`), no workspace imports, never loaded by the renderer. Added to `BOUNDARIES` in `eslint.config.js`
(`core`, `desktop` may import it; `cli` reaches it only through core; the renderer area may not) with five more cases
in `tests/lint-boundaries.test.ts`. The renderer now has its own row (`renderer: allows protocol`) instead of reusing
desktop's, so desktop's new right to import logging does not leak into the renderer.

**D-P1-02. pnpm build scripts: `allowBuilds` in `pnpm-workspace.yaml`, `electron: true`, `electron-winstaller: false`.**
pnpm 11 replaced `onlyBuiltDependencies` with `allowBuilds` (read in pnpm 12.8.1's own `CHANGELOG.md`, 2026-11-12:
"Those settings were replaced by `allowBuilds` in pnpm 11 and silently ignored since"). Electron's postinstall fetches
its binary, so it is allowed. `electron-winstaller` (Squirrel.Windows, pulled in by electron-builder) is explicitly
denied: Cairn builds NSIS and portable only. Left undecided, pnpm 12 fails the install with `ERR_PNPM_IGNORED_BUILDS`.
pnpm also wrote `minimumReleaseAgeExclude: [electron@45.3.1]` itself (UpFork lesson L-EMF2 held): kept, removable once
45.3.1 is older than the release-age window.

**D-P1-03. The CLI reaches the core only through `@cairn/core`.** Brief §3.1 lets `apps/cli` import core and nothing
else, so the code that forks the core and parses its messages (`pingCore`, `packages/core/src/client.ts`) lives in core,
and core re-exports `PROTOCOL_VERSION`. The CLI forks the built `dist/entry.js` with a Node IPC channel; the same
entry, started by main, talks over Electron's `parentPort`. Neither transport needs an import of Electron.

**D-P1-04. Workspace packages export a `source` condition.** `exports` maps `source` → `src/*.ts`, `types` →
`dist/*.d.ts`, `default` → `dist/*.js`. electron-vite, Vitest and the root `typecheck` resolve `source`, so tests and
the app build need no prebuild of the packages; plain Node (the CLI) gets `dist/`. Per-package `tsconfig.json` files
(`rootDir: src`, `outDir: dist`) build with `tsc`, in dependency order through `pnpm -r run build`.

**D-P1-05. The packaged app carries no `node_modules`.** electron-vite bundles main, core, preload and renderer with
`externalizeDeps: false`; every desktop dependency is a devDependency, so electron-builder packs only `out/**` and
`package.json`. With pnpm's symlinked layout this avoids electron-builder's node_modules collection entirely, and what
ships is exactly what the bundles hold. Main and preload are not minified (their stack traces reach the log); the
renderer is.

**D-P1-06. Pages are served from a privileged `app://cairn/` scheme, not `file://`.** It gives the CSP a real response
header, a precise `'self'`, path confinement to `out/renderer`, and lets main check every IPC sender's origin. The CSP
is also emitted as a `<meta>` in the built page (by a build-only Vite plugin, so `dev` keeps Vite's inline preamble);
`dev` gets a relaxed policy for the dev server only, never in a packaged build.

**D-P1-07. Signing is off but ready, by one value: `CAIRN_SIGN=on`.** `apps/desktop/electron-builder.config.cjs` sets
`win.signExecutable` and `win.forceCodeSigning` from it. On: electron-builder signs the executables and installers with
the certificate in its standard variables (`CSC_LINK`/`CSC_KEY_PASSWORD`, or `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD`),
and the build **fails** if it cannot sign, so an unsigned file cannot ship while signing is meant to be on. Off (the
default): nothing is signed and no certificate is looked for, while version resources are still written. Buying the
certificate is Ramin's (brief §2.2). Azure Trusted Signing would be `win.azureSignOptions` instead; not set up.

**D-P1-08. Electron fuses flipped at package time, except the inspector one.** `runAsNode` off,
`enableNodeOptionsEnvironmentVariable` off, cookie encryption on, embedded asar integrity validation on, load app only
from asar on, extra `file://` privileges off. `enableNodeCliInspectArguments` stays **on** because the P1 proofs drive
the packaged build with Playwright's `_electron`, which attaches through the Node inspector. Turning it off means a
release build that Playwright cannot drive; P18 decides between a fused release build tested over CDP only and
keeping it on. Recorded as a known gap.

**D-P1-09. Installer: NSIS one-click, per-user (`perMachine: false`, `allowElevation: false`, `packElevateHelper:
false`, `requestedExecutionLevel: asInvoker`); portable: `requestExecutionLevel: user`.** One-click because there is
nothing to choose in P1; installs to `%LOCALAPPDATA%\Programs\Cairn`. Only the `en-US` Chromium locale pack is shipped
(brief §1: English interface). Artifacts: `Cairn-Setup-<version>-x64.exe`, `Cairn-Portable-<version>-x64.exe`.

**D-P1-10. `--cairn-data-dir=<dir>` puts every file the app writes under one folder.** Used by the tests (each run its
own folder) and useful for a portable setup later. `--cairn-probe-sqlite` asks the core to run the `node:sqlite`
probe once and log the result; it is a diagnostic, reachable only from the command line, not from the renderer.

**D-P1-11. The SQLite probe travels on its own diagnostic message (`diag.sqlite`).** The task asks for one real message
pair (ping/pong); the probe needed a way to run inside the packaged core, and a message the renderer cannot send was
the least surprising one. It runs `getBuiltinModule("node:sqlite")`, WAL, `synchronous = FULL`, a 100-row transaction,
and reports warnings it saw. The data layer is P3's.

**D-P1-12. End-to-end proofs are a separate suite, `pnpm test:e2e` (Playwright), run after `pnpm package`.** The
root `pnpm test` stays fast and needs no packaged build; the e2e suite installs the real installer silently into a
temporary folder, runs every test against that installed copy, and uninstalls it at the end. Each test uses its own
data folder.

**D-P1-13. "Network disabled" is proved by a dead proxy plus Chromium's net log, not by unplugging the laptop.**
Turning off the adapter needs administrator rights and would cut the other builds running on this laptop. The test
starts the installed app with `--proxy-server=http://127.0.0.1:9` (nothing listens there, so any request Chromium made
would fail), records `--log-net-log`, and samples the TCP connections of every Cairn process at startup and after 60 s.
The app starts and shows its screen; the net log lists no URL outside `app://`; no Cairn process holds a remote
connection. Node-side requests (the core, main) would show up in the TCP sample.

**D-P1-14. The P1 window has no application menu.** `Menu.setApplicationMenu(null)` removes the default menu and its
DevTools and reload accelerators. P2 brings a real menu with the design.

**D-P1-15. The §7.4 budgets, set from the P1 baseline (this laptop, on mains).** Each later phase measures the same
way (`test-results/p1-metrics.json` from `pnpm test:e2e`) and records the numbers in its PROGRESS; going over a
budget needs a line here saying why. Installer ≤ **120 MiB** (baseline 107.4 MiB); portable ≤ **110 MiB** (97.7 MiB);
idle private memory of all Cairn processes 60 s after start ≤ **200 MiB** (169.4 MiB); launch to a usable screen
(main's uptime at the first answered ping, offline start) ≤ **2.5 s** (1.5 s). The headroom is for P2's fonts and
components; it is not room to spend without noticing. Electron itself is most of the installer (`Cairn.exe` alone is
239 MB unpacked), so the installer number moves mainly with Electron upgrades.
