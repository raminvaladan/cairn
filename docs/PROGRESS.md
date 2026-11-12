# Cairn — progress

Build log, one section per phase, newest last. Each ends with a Handover for the next phase.

## P0 — Plan (2026-11-12)

### What was written

| File | What |
|---|---|
| `docs/BRIEF.md` | Unchanged copy of `C:\Ramin\Cairn\CAIRN-BRIEF.md` (`cmp` identical) |
| `docs/STACK.md` | Toolchain measured; 7 packages installed and ~30 planned, each from `npm view` on 2026-11-12 with peers and licence; the two SQLite candidates and the tests P1 and P3 must run to choose; licence review of the installed tree |
| `docs/ARCHITECTURE.md` | §3.1 package map with the full import table and how lint enforces it; process diagram (main, renderer, core utility process, workers, child processes, browser pane, CLI); IPC rule of §3.3; first-draft event catalogue (envelope + 30 event types with when and fields) |
| `docs/THREAT-MODEL.md` | 12 assets, 8 actors, 12 entry points; every defence of §5.6 (G1–G3), §5.8 (U1–U6), §5.9 (B1–B6), §9.2 (K1–K5) and 10 others mapped to phase and planned test; 9 residual risks, the shell-command limit first |
| `PLAN.md` | Checklist of every tool, screen, table, guard and proof in the brief, by phase P0–P21, U1, U2. Only P0's items ticked |
| `docs/DECISIONS.md` | D-P0-01 … D-P0-14 |
| `docs/LESSONS.md` | P0.1, P0.2 |
| Scaffold | `package.json` (scripts `typecheck`, `lint`, `test`, `build`), `pnpm-workspace.yaml`, `.gitignore`, `.editorconfig`, `.gitattributes`, `tsconfig.base.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `pnpm-lock.yaml`, and one folder with a `package.json` for each of the 8 packages of §3.1 |
| `tests/lint-boundaries.test.ts` | 48 cases proving every import boundary fails on a wrong import and passes on a right one |

**Installed:** root devDependencies only (typescript 6.0.3, typescript-eslint 8.72.2, eslint 10.14.0, @eslint/js
10.0.1, globals 17.14.0, vitest 5.1.0, @types/node 22.20.5). `pnpm install`: 130 packages, **3 min 28 s**, most of
it one 8.9 MB native binary of vite's bundler. **Electron's binary was not installed** (not needed for a lint-only
scaffold).

### Checks (run on the final code, 2026-11-12 09:48)

| Check | Result |
|---|---|
| `pnpm typecheck` | exit 0 (`tsc -p tsconfig.json --noEmit`; checks `eslint.config.js`, `vitest.config.ts`, `tests/`) |
| `pnpm lint` | exit 0, 0 warnings (`--max-warnings 0`) |
| `pnpm test` | 1 file, **48 passed**, 0 failed, 2.49 s |
| `pnpm build` | exit 0. **Builds nothing yet**: no package has a `build` script in P0 (D-P0-11); pnpm printed `Scope: 8 of 9 workspace projects` |
| Whole chain `pnpm typecheck && pnpm lint && pnpm test && pnpm build` | exit 0, 9.4 s wall |
| Secret scan (regex for `sk-…`, `sk-ant-`, `ghp_`, `github_pat_`, `AKIA…`, private-key headers, Slack and Google key shapes, `password/secret/api_key/token = "…"`) over the repository outside `node_modules` | 0 matches |
| `git remote -v` | prints nothing (see the commit check below) |

### Proof: a wrong import in each guarded place fails lint; removing it passes

Run one at a time (output trimmed to the essential lines):

```
### 1. packages/core/src/wrong-import.ts imports electron
$ eslint . --max-warnings 0
C:\Ramin\Cairn\Cairn\packages\core\src\wrong-import.ts
  1:1  error  'electron' import is restricted from being used by a pattern. Cairn §3.1: nothing under packages/
              may import Electron. Core must run with no window (CLI, tests, server)  no-restricted-imports
✖ 1 problem (1 error, 0 warnings)
exit=1
### after removing it
$ eslint . --max-warnings 0
exit=0

### 2. apps/desktop/src/renderer/wrong-import.ts imports node:fs and @cairn/core
$ eslint . --max-warnings 0
C:\Ramin\Cairn\Cairn\apps\desktop\src\renderer\wrong-import.ts
  1:1  error  'node:fs' import is restricted from being used by a pattern. Cairn §3.1/§3.2: the renderer is
              sandboxed and may not import Node built-ins. Ask main through the preload bridge  no-restricted-imports
  2:1  error  '@cairn/core' import is restricted from being used by a pattern. Cairn §3.1: the renderer may not
              import packages/core. Core runs in its own process; talk to it over IPC  no-restricted-imports
  2:1  error  '@cairn/core' import is restricted from being used by a pattern. Cairn §3.1: apps/desktop may import
              only @cairn/protocol  no-restricted-imports
✖ 3 problems (3 errors, 0 warnings)
exit=1
### after removing it
$ eslint . --max-warnings 0
exit=0
```

The same boundaries are kept proven by `tests/lint-boundaries.test.ts` in every later run (no files written).

### Departures from the brief or the task

- **More than the two named lint rules**: the whole §3.1 "may import" table is enforced, plus `import()` and
  `require()` with literal sources, plus no Node in `packages/protocol` (D-P0-02, -03, -05). Cheap now, costly later.
- **TypeScript 6.0.3, not the `latest` 7.0.2**: the lint tooling's peer range stops below 6.1 (D-P0-01, LESSONS P0.1).
- **`pnpm build` builds nothing**: stated, not hidden (D-P0-11).
- Added `.gitattributes` (LF) and `vitest.config.ts`, not named in the row; both are needed by the scaffold.

### Known gaps

- Lint cannot check `import(x)` or `require(x)` with a computed argument (ARCHITECTURE §6, threat model residual 8).
- The renderer boundary is lint-only until P1 proves it at runtime in the packaged app.
- `node:sqlite` status inside Electron 45.3.1's Node 24.22.2 is not yet checked (STACK §SQLite: P1's probe).
- Licences are checked for the 130 installed packages only; the planned packages' transitive trees are checked when
  each is installed, and fully in P17/P18 (SBOM).
- An `@cairn/core` import in the renderer reports twice (renderer rule and desktop table rule). Harmless; the first
  message is the specific one.

### Open questions for Ramin (brief §2; not answered here)

1. **Public licence** (§2.1): Apache-2.0 proposed, not confirmed. No `LICENSE` file was added; `package.json` has no
   `license` field. Every dependency so far is MIT, Apache-2.0, ISC, BSD, BlueOak or OFL (fonts); two build-time
   packages are MPL-2.0 (`lightningcss`), not shipped.
2. **The gateway's code in a public repository.** Brief §1 says the server's code (gateway) stays closed, while §3.1
   places `services/gateway` in this workspace, which will be public. Options: keep it here and publish it, move it
   to UpFork's private repository before the first push, or keep a private copy and strip it from the public one.
   Nothing built depends on the answer before P15 (D-P0-12).
3. §2.2–§2.9 are untouched by P0 and still open: certificate, quota and prices, default providers, policy texts,
   terms and privacy, the name "Cairn", the remote and every push, telemetry (none until decided).

### UpFork lessons (preflight, called once with the planned dependency list)

| Lesson | What it says (short) | Used? | Held? |
|---|---|---|---|
| L-VPZW | Vitest tests time out at random at 5 s on a busy machine: raise `testTimeout` to 20 s | Yes: `vitest.config.ts` | Not tested under load yet; the suite runs in 2.5 s |
| L-EMF2 | pnpm 12 writes `minimumReleaseAgeExclude` entries itself for versions under a day old | Noted for P1: Electron 45.3.1 was published 2026-11-12 02:09 UTC | Not reached in P0 (no package under a day old installed); `pnpm-workspace.yaml` gained no entry |
| L-GPEG | ESLint 10 works with eslint-config-next's plugins despite their peer ranges | Not applicable (no Next.js config) | — |
| L-TPZF, L-NCZ9, L-TGAH | Playwright: batch `expect` in loops; scroll with the wheel before shots of pinned pages; shadcn's SidebarInset is a `<main>` | For P1/P2/P7 | — |
| L-X0AC, L-N221 | React: position-derived props defeat memo; key per-item state by id | For P2/P7 | — |
| L-GATW, L-AJE7 | shadcn `cn` drops custom text sizes; Next's CSS build rewrites oklch to lab | For P2 if those tools are used | — |

No failure in P0 needed `search_lessons`: nothing failed except my own first typecheck of `eslint.config.js` (a JSDoc
type, fixed by annotating the return type) and two test expectations whose wording I had written wrong.

### Lessons recorded

- **P0.1** Latest TypeScript (7.0.2) is outside typescript-eslint 8.72.2's peer range; newest usable is 6.0.3.
- **P0.2** `no-restricted-imports` lets `import("electron")` through (measured exit 0); covered by a local rule.

### Handover for P1

- Start from this commit. The workspace installs with `pnpm install` (root devDependencies only).
- **Package versions:** take them from `docs/STACK.md` "Planned", re-read `npm view` before installing, and update
  the rows. Electron 45.3.1 was under a day old on 2026-11-12: watch what pnpm 12's `minimumReleaseAge` does
  (L-EMF2) and record it. pnpm has blocked dependency install scripts by default since v10 (from memory, not checked in P0): Electron's binary download
  (and later `@vscode/ripgrep`, `better-sqlite3`) will need to be allowed in `pnpm-workspace.yaml`; check pnpm 12's
  current setting name in its docs rather than from memory.
- **Lint:** the boundary table is `BOUNDARIES` at the top of `eslint.config.js`. The renderer area is
  `apps/desktop/src/renderer/**`; keep the renderer there or move the constant. Main and preload are everything else
  under `apps/desktop`. Add per-package `tsconfig.json` files extending `tsconfig.base.json` (renderer with
  `moduleResolution: Bundler` and DOM libs); add them to the root `typecheck` (project references or a list).
- **Build:** give each package you make buildable a `build` script; the root runs them all.
- **Tests:** `vitest.config.ts` includes `tests/**` and `*/src/**/*.test.ts`. Playwright for Electron is separate.
- **SQLite:** run the `node:sqlite` probe of STACK §SQLite inside the packaged app's utility process and record it.
- **Ports:** 7310–7313 only, bound to `127.0.0.1`.
- Open question 2 (gateway code public or not) does not block P1.

### Stage times (2026-11-12, from command timestamps)

| Stage | Start | End |
|---|---|---|
| Read BUILD-RULES and the brief; copy brief; `git init` | 09:30 | 09:31 |
| `npm view` of all packages; preflight | 09:31 | 09:35 |
| Scaffold files; `pnpm install` (3 min 28 s, in background) | 09:35 | 09:40 |
| Lint boundaries, boundary test, dynamic-import probe and rule | 09:40 | 09:44 |
| ARCHITECTURE, STACK, THREAT-MODEL, PLAN, DECISIONS, LESSONS | 09:44 | 09:48 |
| Final checks, secret scan, PROGRESS, commit | 09:48 | 09:52 |
