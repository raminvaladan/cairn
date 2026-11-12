# Cairn — stack

Every version below was read from `npm view <pkg> version license peerDependencies engines` on **2026-11-12**
(registry `https://registry.npmjs.org/`, the default on this machine). None is from memory. A phase that adds or
moves a package updates its row, with the date it read it.

**Installed** means it is in `package.json` now. **Planned** means pinned here for the phase that installs it; that
phase re-reads `npm view` before installing and updates the row if the latest moved.

## Toolchain on this machine (measured 2026-11-12)

| Tool | Version | Note |
|---|---|---|
| Node | 22.23.1 | Runs lint, tests and `apps/cli`. Root `engines.node` is `>=22.12.0` (the floor of electron-vite, vite, vitest) |
| pnpm | 12.8.1 installed; 12.18.0 latest on npm | `packageManager` is `pnpm@12.8.1`, the version actually used. Upgrade is a one-line change (D-P0-07) |
| npm | 11.7.0 | Only for `npm view` |
| git | 2.52.0.windows.1 | |
| Electron's own Node | 24.22.2 (Electron 45.3.1, Chromium 156.0.8078.96) | From `releases.electronjs.org/releases.json`, read 2026-11-12. The core runs on this in the app and on Node 22 in `apps/cli` |

## Installed in P0 (root `devDependencies`)

| Package | Pinned | Licence | Peer ranges | Why |
|---|---|---|---|---|
| `typescript` | **6.0.3** | Apache-2.0 | — | `latest` is **7.0.2**, but `typescript-eslint@8.72.2` peers `typescript >=4.8.4 <6.1.0`. 6.0.3 is the newest version inside that range (D-P0-01) |
| `typescript-eslint` | 8.72.2 | MIT | `eslint ^8.57.0 \|\| ^9.0.0 \|\| ^10.0.0`, `typescript >=4.8.4 <6.1.0` | Parser and rules for TS in flat config |
| `eslint` | 10.14.0 | MIT | `jiti *` (optional, only for a TS config file; ours is JS) | |
| `@eslint/js` | 10.0.1 | MIT | `eslint ^10.0.0` | |
| `globals` | 17.14.0 | MIT | — | Node and browser globals per area |
| `vitest` | 5.1.0 | MIT | `vite ^6.4 \|\| ^7 \|\| ^8` (pulled in as its own dependency), `@types/node ^22.0.0 \|\| >=24.0.0` | engines `node ^22.12.0 \|\| ^24 \|\| >=26` |
| `@types/node` | 22.20.5 | MIT | — | `latest` is 26.6.6. Pinned to the 22 line, the lower of the two runtimes the core runs on (Node 22 for the CLI, Electron's Node 24); code typed against 22 runs on both (D-P0-06) |

`pnpm install` in P0: 130 packages, **3 min 28 s** on this network (most of it one 8.9 MB native binary,
`@rolldown/binding-win32-x64-msvc`, which vitest's vite needs). Electron's binary was **not** installed: a lint-only
scaffold does not need it.

## Planned, by the phase that installs them

| Package | Pinned (latest on 2026-11-12) | Licence | Peer ranges | Phase |
|---|---|---|---|---|
| `electron` | 45.3.1 | MIT | — (engines `node >= 22.12.0`) | P1. Published 2026-11-12 02:09 UTC, under a day old today. pnpm 12's default `minimumReleaseAge` may refuse or self-exclude it (UpFork lesson L-EMF2); P1 records what pnpm did |
| `electron-vite` | 6.0.0 | MIT | `vite ^6 \|\| ^7 \|\| ^8`, `@swc/core ^1` (optional) | P1 |
| `electron-builder` | 26.18.0 | MIT | — | P1 (installer + portable, signing off by one config value) |
| `vite` | 8.3.8 | MIT | `@types/node ^20.19.0 \|\| >=22.12.0`, rest optional | P1 |
| `@vitejs/plugin-react` | 6.3.0 | MIT | `vite ^8.0.0` | P1 |
| `react`, `react-dom` | 19.3.1 | MIT | react-dom: `react ^19.3.1` | P1 (empty window), P2 |
| `@types/react`, `@types/react-dom` | 19.3.0 | MIT | `@types/react ^19.3.0` | P1 |
| `zod` | 4.6.7 | MIT | — | P1 (protocol) |
| `@playwright/test` | 1.65.0 | Apache-2.0 | — (engines `node >=20`) | P1 (Electron driving via `_electron`). The browser download is not needed for Electron tests |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 | MIT | `vite ^5.2 \|\| ^6 \|\| ^7 \|\| ^8` | P2 |
| `@modelcontextprotocol/sdk` | 1.32.2 | MIT | `zod ^3.25 \|\| ^4.0`, `@cfworker/json-schema ^4.1.1` (optional) | P9 |
| `@vscode/ripgrep` | 1.18.0 | MIT | — | P6. Fetches its `rg` binary per platform at install (`@vscode/ripgrep-win32-x64` etc.); P6 records the download on this network |
| `@electron/rebuild` | 4.2.1 | MIT | — | P3, only if `better-sqlite3` wins |

### Component base (P2), from UpFork's own frontend

UpFork's `frontend/package.json` (read 2026-11-12, read-only) uses Radix, cva, clsx, tailwind-merge, lucide, cmdk,
sonner, motion, react-resizable-panels, zustand, shiki, react-markdown, Geist fonts. Latest on npm today:

| Package | Latest | UpFork uses | Licence |
|---|---|---|---|
| `radix-ui` | 1.8.1 | 1.8.1 | MIT |
| `class-variance-authority` | 0.7.1 | 0.7.1 | Apache-2.0 |
| `clsx` | 2.1.1 | 2.1.1 | MIT |
| `tailwind-merge` | 3.7.0 | 3.7.0 | MIT |
| `lucide-react` | 1.72.0 | 1.48.0 | ISC |
| `cmdk` | 1.1.1 | 1.1.1 | MIT |
| `sonner` | 2.0.8 | 2.0.8 | MIT |
| `motion` | 14.12.0 | ^13.4.4 | MIT |
| `react-resizable-panels` | 4.21.0 | 4.14.5 | MIT |
| `zustand` | 5.1.0 | 5.0.15 | MIT |
| `shiki` | 4.6.0 | 4.4.3 | MIT |
| `react-markdown` / `remark-gfm` | 10.1.0 / 4.0.1 | same | MIT |
| `@tanstack/react-virtual` | 3.14.26 | — (for the virtualised transcript, §7.6) | MIT |
| `@fontsource-variable/geist`, `-geist-mono` | 5.3.0 | ^5.3.0 | OFL-1.1 |
| `@fontsource-variable/vazirmatn` | 5.3.0 | — (Persian content font, §6.6) | OFL-1.1 |

P2 decides which of these Cairn needs and whether to match UpFork's version or take the latest.

## SQLite driver: two candidates, decided by test (brief §3.6)

Not decided in P0, by rule: "decide by a test that runs in the packaged app, not by reading docs".

| | `node:sqlite` (built in) | `better-sqlite3` 13.1.1 (MIT, engines `node >=22`) |
|---|---|---|
| Where it comes from | Electron's Node 24.22.2 | Native addon; must be rebuilt for Electron's ABI (`@electron/rebuild`) and unpacked from asar |
| What we know today | On this machine's Node 22.23.1, `require("node:sqlite")` works and prints `ExperimentalWarning: SQLite is an experimental feature`. Its status in Node 24.22.2 inside Electron is **not yet checked** | Mature, synchronous API, used widely in Electron apps |
| Cost | No install, no native build, nothing in the installer | A native build per Electron upgrade and per platform; adds to installer size |

**What P1 must test** (in the packaged app, utility process): `node:sqlite` opens a file, runs a WAL-mode
transaction, and whether it prints an experimental warning or needs a flag. Record the result here.

**What P3 must test before choosing** (both drivers, same harness):
1. WAL mode plus `synchronous=FULL` (or `NORMAL`) survive a process kill at a random point during 10,000 event
   writes, repeated: no corrupt database, no torn event (the P3 proof).
2. Throughput of appending coalesced events in a transaction, and read latency of a 5,000-event session.
3. Runs identically under plain Node 22 (`apps/cli`) and Electron's Node (the core in the app).
4. Installer size difference (P1 baseline) and that `electron-builder` packs the choice with no admin rights.
5. Behaviour of `PRAGMA integrity_check` after the kill test.

Choose `node:sqlite` if it passes 1–5 and is not experimental (no warning, no flag) on both runtimes; otherwise
`better-sqlite3`. Record the measurements in this file and the decision in `docs/DECISIONS.md`.

## Licences

- Every direct dependency above is MIT, Apache-2.0, ISC or OFL-1.1 (fonts). **None is GPL, AGPL or source-available.**
- Transitive tree installed in P0 (`pnpm licenses list`, 130 packages): MIT 96, Apache-2.0 14, BSD-2-Clause 6,
  ISC 6, BSD-3-Clause 2, MPL-2.0 2, BlueOak-1.0.0 1. No GPL, AGPL or source-available licence.
- **Flagged for review:** `lightningcss@1.33.0` and `lightningcss-win32-x64-msvc@1.33.0` are **MPL-2.0** (file-level
  copyleft: modified MPL files must stay MPL; using it unmodified as a build tool puts no terms on our code). They come
  in through vite and are build-time only, not shipped in the app. Recorded, not blocking.
- P17 produces the full SBOM and the third-party notices for the shipped app; P18 audits it.
