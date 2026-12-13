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

## Installed in P1 (re-read with `npm view` on 2026-11-12, 10:13 IST; every version equal to the P0 plan)

| Package | Pinned | Where | Licence | Peer ranges | Note |
|---|---|---|---|---|---|
| `electron` | **45.3.1** | `apps/desktop` dev | MIT | — | Published 2026-11-12 02:09 UTC. pnpm 12.8.1 let it through and wrote `minimumReleaseAgeExclude: [electron@45.3.1]` itself (L-EMF2 held). Its postinstall (binary download) is allowed by `allowBuilds` (D-P1-02) |
| `electron-vite` | 6.0.0 | `apps/desktop` dev | MIT | `vite ^6 \|\| ^7 \|\| ^8`, `@swc/core ^1` (optional, not installed) | |
| `electron-builder` | 26.18.0 | `apps/desktop` dev | MIT | — | Pulls in `electron-winstaller@5.4.0` (Squirrel), whose build script is denied (D-P1-02) |
| `vite` | 8.3.8 | `apps/desktop` dev | MIT | `@types/node ^20.19.0 \|\| >=22.12.0` (22.20.5 ok), rest optional | |
| `@vitejs/plugin-react` | 6.3.0 | `apps/desktop` dev | MIT | `vite ^8.0.0`; babel and react-compiler peers optional, not installed | |
| `react`, `react-dom` | 19.3.1 | `apps/desktop` dev (bundled) | MIT | react-dom: `react ^19.3.1` | |
| `@types/react`, `@types/react-dom` | 19.3.0 | `apps/desktop` dev | MIT | `@types/react ^19.3.0` | |
| `zod` | 4.6.7 | `packages/protocol` | MIT | — | |
| `@playwright/test` | 1.65.0 | root dev | Apache-2.0 | — | Only `_electron` is used; no browser was downloaded |

All desktop dependencies are devDependencies because everything is bundled (D-P1-05).

### Install times on this network (2026-11-12)

| Step | Took | What happened |
|---|---|---|
| `pnpm install` with the P1 packages | 6 min 18 s | Registry requests of 12–105 s each, tarballs at 0–32 KiB/s, two "Will retry in 10s". Ended with `ERR_PNPM_IGNORED_BUILDS` for `electron-winstaller@5.4.0` (no decision in `allowBuilds`), so Electron's postinstall did not run either |
| `pnpm install` after `electron-winstaller: false` | 1 min 27 s | "Already up to date": pnpm does not re-run a build script it skipped earlier |
| `pnpm rebuild electron` | 2 s | Also did nothing (no download) |
| `node install.js` in `node_modules/electron` | 19 min 38 s | Downloaded `electron-v45.3.1-win32-x64.zip` (158,352,921 bytes) into `%LOCALAPPDATA%\electron\Cache`, about 70–170 KB/s |
| electron-builder's own tools on the first `pnpm package` | 4 min 36 s for the whole first `pnpm package`; 4 min 42 s for a later one | Downloaded `7zip-win-x64.tar.gz`, `nsis-resources-3.4.1.7z`, `nsis-3.0.4.1.7z` into its cache on the first run. No winCodeSign download (signing off; resources are edited with `resedit`). Most of the time is compressing ~310 MB twice (installer and portable) |

## Installed in P2 (re-read with `npm view` on 2026-11-12, 13:18 IST; every version equal to the P0 plan)

All in `apps/desktop` devDependencies: everything the renderer uses is bundled (D-P1-05).

| Package | Pinned | Licence | Peer ranges | Why |
|---|---|---|---|---|
| `tailwindcss` | 4.3.5 | MIT | — | The one stylesheet, built into a file at build time (CSP `style-src 'self'`, D-P2-02) |
| `@tailwindcss/vite` | 4.3.5 | MIT | `vite ^5.2.0 \|\| ^6 \|\| ^7 \|\| ^8` (8.3.8 ok) | Tailwind's Vite plugin. Brings `@tailwindcss/oxide` native binaries (MIT); no install script |
| `lucide-react` | 1.72.0 | ISC | `react ^16.5.1 … ^19.0.0`, `@types/react *` | Icons, as UpFork (UpFork is on 1.48.0; the latest was taken, same API) |
| `react-markdown` | 10.1.0 | MIT | `react >=18`, `@types/react >=18` | Markdown to React elements, never raw HTML (content renderer, D-P2-09); as UpFork |
| `remark-gfm` | 4.0.1 | MIT | — | Tables, task lists, strikethrough in content; as UpFork |
| `@fontsource-variable/geist` | 5.3.0 | OFL-1.1 | — | UpFork's sans face, bundled (D-P2-04) |
| `@fontsource-variable/geist-mono` | 5.3.0 | OFL-1.1 | — | UpFork's mono face, bundled |
| `@fontsource-variable/vazirmatn` | 5.3.0 | OFL-1.1 | — | The Persian content face (brief §6.6), bundled |

**Planned in P0 but not installed:** `radix-ui`, `class-variance-authority`, `clsx`, `tailwind-merge`, `cmdk`, `sonner`,
`motion`, `react-resizable-panels`, `zustand`, `shiki`, `@tanstack/react-virtual` (D-P2-01, D-P2-07).

`pnpm --filter @cairn/desktop add -D …` took **6 min 30 s** for 107 new packages (registry metadata requests of 15–114 s
each, tarballs at 6–38 KiB/s). pnpm wrote no `minimumReleaseAgeExclude` entry this time (nothing was under a day old).

**The fonts are licensed for this.** OFL-1.1 allows bundling and redistributing the fonts with any software,
commercial and Apache-2.0 included, as long as the fonts are not sold on their own and their copyright notice and
licence travel with them; the reserved font names bind only modified versions. P17's third-party notices must carry
the three OFL texts (`node_modules/@fontsource-variable/*/LICENSE`). Bundled: 15 woff2 subsets, 249,560 bytes in all
(`apps/desktop/out/renderer/assets/*.woff2`, measured after the P2 build).

## P2b (2026-11-12): no new dependency

The brand pipeline (`assets/brand/scripts/`: a PNG reader and writer on `node:zlib`, a scanline rasteriser, the
Fourier fit of the mark, the ICO writer) uses Node built-ins only, so no tracer, image library or icon tool was
installed and no licence question arises (the task ruled out any copyleft tracer). The icon is wired through
electron-builder's own `win.icon` and `nsis.installerIcon` / `uninstallerIcon` / `installerHeaderIcon` options
(26.18.0, read from its `scheme.json` on 2026-11-12). The motion is plain CSS (no `motion` package). Ramin's artwork in
`assets/brand/source/` is his own, made for Cairn Code.

## P4 (2026-11-12): no new npm dependency

The provider layer is built on Node's own `node:net`, `node:tls`, `node:http` and `node:dns` (D-P4-03); its schemas use
`zod` 4.6.7, already pinned (now also a direct dependency of `@cairn/providers`, MIT). No HTTP client, SSE library,
proxy agent or provider SDK was installed, so no licence question arises. The root `package.json` gained
`workspace:*` links to `@cairn/core`, `db`, `logging`, `protocol` and `providers` (local folders, nothing downloaded) so
the root `tests/` (the key proof) and the e2e suite can import them.

Test-time only, not a dependency: the `openssl` that ships with Git for Windows (`C:/Program Files/Git/usr/bin/
openssl.exe`, Apache-2.0) makes a throwaway self-signed certificate for the HTTPS tests in `network.net.test.ts`; the
tests skip, saying so, where it is absent. No key or certificate is committed.

### Provider documentation the adapters and fixtures were written from (all read 2026-11-12)

Nothing was taken from memory and no live API was called (no key). Each adapter cites these at the top of its file;
each fixture in `packages/providers/fixtures/` lists the pages it came from and says whether its body is copied as
printed (`verbatim`) or built from the documented field names (`constructed`).

| Provider | Page | Used for |
|---|---|---|
| Anthropic | https://platform.claude.com/docs/en/api/overview | Headers (`x-api-key`, `anthropic-version`), request-id |
| Anthropic | https://platform.claude.com/docs/en/api/versioning | `anthropic-version: 2026-10-21`; it removes `temperature`, `top_p`, `top_k` |
| Anthropic | https://platform.claude.com/docs/en/api/messages | Body fields, content blocks, `tool_choice`, `thinking`, top-level `cache_control`, usage fields, `stop_details` |
| Anthropic | https://platform.claude.com/docs/en/build-with-claude/streaming | Event order; the text and tool_use streams (verbatim fixtures); mid-stream `error` |
| Anthropic | https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons | `stop_reason` values incl. `refusal`, `pause_turn`, `model_context_window_exceeded` |
| Anthropic | https://platform.claude.com/docs/en/api/errors | Status → type table (402 billing, 529 overloaded, …), error body, spend-cap 429, prefill 400, forced-tool 400, thinking rules |
| Anthropic | https://platform.claude.com/docs/en/api/rate-limits | `retry-after`, `anthropic-ratelimit-*` |
| Anthropic | https://platform.claude.com/docs/en/build-with-claude/prompt-caching | Breakpoints (≤ 4), automatic top-level breakpoint, TTLs, minimum lengths |
| Anthropic | https://platform.claude.com/docs/en/build-with-claude/working-with-messages | Plain-text response (verbatim fixture); prefill unsupported on 4.6+ |
| Anthropic | https://platform.claude.com/docs/en/build-with-claude/context-windows | "prompt is too long" (400) |
| Anthropic | https://platform.claude.com/docs/en/api/models/list | `GET /v1/models`, `max_input_tokens`, `max_tokens`, pagination |
| Anthropic | https://platform.claude.com/docs/en/about-claude/pricing | Example catalog prices |
| OpenAI | https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create | Request and response, `max_completion_tokens`, `stream_options`, usage fields, streaming example (verbatim) |
| OpenAI | https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events | Chunk fields incl. `delta.refusal`, `tool_calls[].index` |
| OpenAI | https://developers.openai.com/api/docs/guides/function-calling | Streamed `delta.tool_calls` fragments (verbatim fixture) |
| OpenAI | https://developers.openai.com/api/docs/guides/error-codes | 401, 403 region, 429 kinds by `error.code`, 503 overloaded |
| OpenAI | https://developers.openai.com/api/docs/guides/rate-limits | `Retry-After`, `x-ratelimit-*`, `x-request-id` |
| OpenAI | https://developers.openai.com/api/docs/guides/prompt-caching | Automatic prefix caching, `cached_tokens` / `cache_write_tokens` |
| OpenAI | https://developers.openai.com/api/reference/resources/models/methods/list | `GET /v1/models` |
| OpenAI | https://developers.openai.com/api/docs/pricing | Example catalog prices |

`platform.openai.com/docs/api-reference/*` answered 403 to the reading tool; the same official reference was read at
`developers.openai.com`. Not in today's OpenAI pages, so marked unproved: the literal error body
`{"error":{message,type,param,code}}` (built from the named fields), the `context_length_exceeded` code, a literal
final usage chunk, a literal streamed refusal. Not in today's Anthropic pages: a full "prompt is too long" message, a
"credit balance" message, a literal refusal response.

## Planned, by the phase that installs them

| Package | Pinned (latest on 2026-11-12) | Licence | Peer ranges | Phase |
|---|---|---|---|---|
| `electron` | 45.3.1 | MIT | — (engines `node >= 22.12.0`) | **Installed in P1** (above) |
| `electron-vite` | 6.0.0 | MIT | `vite ^6 \|\| ^7 \|\| ^8`, `@swc/core ^1` (optional) | **Installed in P1** (above) |
| `electron-builder` | 26.18.0 | MIT | — | **Installed in P1** (above) |
| `vite` | 8.3.8 | MIT | `@types/node ^20.19.0 \|\| >=22.12.0`, rest optional | **Installed in P1** (above) |
| `@vitejs/plugin-react` | 6.3.0 | MIT | `vite ^8.0.0` | **Installed in P1** (above) |
| `react`, `react-dom` | 19.3.1 | MIT | react-dom: `react ^19.3.1` | **Installed in P1** (above) |
| `@types/react`, `@types/react-dom` | 19.3.0 | MIT | `@types/react ^19.3.0` | **Installed in P1** (above) |
| `zod` | 4.6.7 | MIT | — | **Installed in P1** (above) |
| `@playwright/test` | 1.65.0 | Apache-2.0 | — (engines `node >=20`) | **Installed in P1** (above) |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 | MIT | `vite ^5.2 \|\| ^6 \|\| ^7 \|\| ^8` | P2 |
| `@modelcontextprotocol/sdk` | 1.32.2 | MIT | `zod ^3.25 \|\| ^4.0`, `@cfworker/json-schema ^4.1.1` (optional) | P9 |
| `@vscode/ripgrep` | 1.18.0 | MIT | — | P6, direct dep of `@cairn/tools`. The `rg` binary ships as a **platform optional dependency** (`@vscode/ripgrep-win32-x64@1.18.0`, carrying ripgrep **15.0.0**), present at install (25 s on this network, no postinstall download, nothing fetched at run time, D-P6-10). `rgPath` resolves it; `glob` uses no ripgrep |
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

**P1 result (2026-11-12, measured).** In the **packaged** app (`Cairn-Setup-0.1.0-x64.exe`, installed per-user), the core
utility process ran `process.getBuiltinModule("node:sqlite")`, opened a file in the data folder, set
`PRAGMA journal_mode = WAL` (answered `wal`) and `synchronous = FULL`, created a table and inserted 100 rows in one
transaction, counted them back (100), and closed. Reported: `{"ok":true,"sqliteVersion":"3.53.4","journalMode":"wal",
"rows":100,"warnings":[],"nodeVersion":"24.22.2"}` (`test-results/p1-metrics.json`, e2e test "node:sqlite works inside
the packaged app's utility process"). **No flag was needed and no warning was emitted** (a `process.on("warning")`
listener was attached before the module loaded). Under plain Node 22.23.1 (the CLI today) the module works but
prints `ExperimentalWarning: SQLite is an experimental feature` (P0).

**Which driver P3 should use: `node:sqlite`**, provided P3 also moves the CLI's Node floor to 24 (the same major as
Electron 45's Node), so both runtimes load it without a warning; P3 still runs the kill, throughput and integrity tests
below before it commits. If the CLI must keep supporting Node 22, the rule above points to `better-sqlite3` instead.
That floor is P3's call; P1 does not decide it.

**What P3 must test before choosing** (both drivers, same harness):
1. WAL mode plus `synchronous=FULL` (or `NORMAL`) survive a process kill at a random point during 10,000 event
   writes, repeated: no corrupt database, no torn event (the P3 proof).
2. Throughput of appending coalesced events in a transaction, and read latency of a 5,000-event session.
3. Runs identically under plain Node 22 (`apps/cli`) and Electron's Node (the core in the app).
4. Installer size difference (P1 baseline) and that `electron-builder` packs the choice with no admin rights.
5. Behaviour of `PRAGMA integrity_check` after the kill test.

Choose `node:sqlite` if it passes 1–5 and is not experimental (no warning, no flag) on both runtimes; otherwise
`better-sqlite3`. Record the measurements in this file and the decision in `docs/DECISIONS.md`.

**P3 decision (2026-11-12): `node:sqlite`** (D-P3-01). It needs no native build and nothing in the installer, and
`@types/node@22.20.5` already ships `sqlite.d.ts` (`DatabaseSync`, `StatementSync`, `SQLInputValue`/`SQLOutputValue`).
P3 moves the CLI's declared floor to Node 24 (D-P3-07, `apps/cli` `engines.node >=24`), the same major as Electron
45's Node, where `node:sqlite` is stable with no warning and no flag — the P1 probe already saw that in the packaged
app (`3.53.4`, WAL). On this dev machine's Node 22.23.1 the module works but prints `ExperimentalWarning` (P1.4), so
the proof scripts run with `--disable-warning=ExperimentalWarning`; `pnpm test` still shows it (honest), and it does
not change any exit code. `better-sqlite3` was not installed.

**Measurements** (this laptop, on mains, CPU load 23 %, other builds running; `pnpm test:perf`, 10,000 events):

| Setting | append, one per transaction | append, one transaction | read 5,000 | verifyIntegrity 10,000 |
|---|---|---|---|---|
| `synchronous=NORMAL` (default, D-P3-02) | **3,351 ms (2,984/s)** | 288 ms (34,736/s) | 28.8 ms | 136 ms |
| `synchronous=FULL` | 51,308 ms (195/s) | 344 ms (29,076/s) | 28.9 ms | 158 ms |

The event store appends one event per transaction (an event is written before the UI shows it, §3.4), so FULL's
per-commit fsync — ~5 ms each here — is the hot-path cost, 15× NORMAL. WAL with NORMAL never corrupts and never
writes a torn event on a crash or a power cut (it can only lose the last in-flight transaction on a hard power loss,
which the resumable log tolerates), so it is the default; `synchronous: "full"` is available per database.

**Kill test (the §3.4/§7.5 proof, `pnpm test:kill`):** each cycle spawns a writer, SIGKILLs it mid-write, reopens
and checks `PRAGMA integrity_check` is `ok` and the log is gap-free with every checksum valid. **NORMAL 25/25**
(136–1,555 events committed before the kill) and **FULL 10/10** (6–65) — no corruption, no torn event.

**Both runtimes (test 3):** the store runs under plain Node 22.23.1 here (dev and the proof scripts); under Electron
45's Node 24.22.2 `node:sqlite` is proven by P1's packaged probe, and P5 exercises `@cairn/db` inside the core there.

## Licences

- Every direct dependency above is MIT, Apache-2.0, ISC or OFL-1.1 (fonts). **None is GPL, AGPL or source-available.**
- Transitive tree installed in P0 (`pnpm licenses list`, 130 packages): MIT 96, Apache-2.0 14, BSD-2-Clause 6,
  ISC 6, BSD-3-Clause 2, MPL-2.0 2, BlueOak-1.0.0 1. No GPL, AGPL or source-available licence.
- **Flagged for review:** `lightningcss@1.33.0` and `lightningcss-win32-x64-msvc@1.33.0` are **MPL-2.0** (file-level
  copyleft: modified MPL files must stay MPL; using it unmodified as a build tool puts no terms on our code). They come
  in through vite and are build-time only, not shipped in the app. Recorded, not blocking.
- **P1 (2026-11-12, `pnpm -r licenses list`, 388 packages):** MIT 296, ISC 30, Apache-2.0 24, BSD-2-Clause 11,
  BSD-3-Clause 11, BlueOak-1.0.0 7, MPL-2.0 2 (lightningcss, as in P0), 0BSD 1, Python-2.0 1 (`argparse`, via the
  builder), CC-BY-4.0 1 (`caniuse-lite`, data), WTFPL 1 and WTFPL-or-ISC/MIT 3 (`sanitize-filename` and its helpers,
  inside electron-builder), MIT-or-CC0 1. **No GPL, AGPL or source-available licence.** All of the unusual ones are
  build tools. What ships in the app is Electron itself plus the bundles, whose third-party code is only `react`,
  `react-dom`, `scheduler` (MIT) and `zod` (MIT).
- **P5 (2026-11-12):** no new package. `zod` 4.6.7 (MIT, already pinned) is now also a direct dependency of
  `@cairn/tools` and a dev dependency of `@cairn/core` (its test kit). No GPL, AGPL or source-available licence added.
- P17 builds the release SBOM and the third-party notices from Electron Vite's bundled inputs and the packaged runtime. Electron's Chromium notices ship separately. P18 audits the shipped contents.

**P17 distribution, 2026-11-25.** `electron-updater@6.8.11` (MIT, verified with `pnpm view`, bundled by Electron Vite) handles the v26 NSIS blockmap, checksum and downloaded installer lifecycle. New lockfile transitives are `lodash.escaperegexp@4.1.2`, `lodash.isequal@4.5.0` and `tiny-typed-emitter@2.1.0`; their package licence texts are copied into the generated notices. Cairn requires a valid Windows Authenticode result and matching publisher before installing an update.

## P9 — the MCP client (2026-11-14, `npm view` the same day)

| Package | Version pinned | Where | Licence | Its dependencies (installed) |
|---|---|---|---|---|
| `@modelcontextprotocol/client` | 2.4.0 (latest, published 2026-10-23) | dependency of `@cairn/core`, bundled into the core | Apache-2.0 | `@modelcontextprotocol/core` 2.4.0 (Apache-2.0), `zod` ^4.2.0 (uses our 4.6.7), `jose` 6.2.17, `cross-spawn` 7.0.6, `eventsource` 3.0.7, `eventsource-parser` 3.1.1, `pkce-challenge` 5.0.1 (all MIT) |
| `@modelcontextprotocol/server` | 2.4.0 | root dev dependency: the fake MCP servers of the tests only, never shipped | Apache-2.0 | `@modelcontextprotocol/core` 2.4.0, `zod` |
| `zod` | 4.6.7 (already pinned) | now also a root dev dependency (the tests' fake servers) | MIT | — |

- Why the 2.x client and not `@modelcontextprotocol/sdk` 1.32.2: it is the official TypeScript SDK's current
  generation (UpFork's own `scripts/mcp-check.mjs` already checks its server with both, `CLIENTS` in that file), its
  zod peer is 4 (ours), and it negotiates the protocol versions UpFork serves (stateless, 2025-11-25 and 2026-07-28).
  Only its Streamable HTTP transport is used; its OAuth helpers are not (Cairn's sign-in is UpFork's own, D-P9-02).
- Its `fetch` option is given Cairn's own transport (`UpForkHttp.fetch`), so every MCP request honours the proxy
  settings and the slow-link timeouts (§7.2, §7.8).
- `eventsource-parser` exports a `source` condition that points at its TypeScript source, which clashed with the
  workspace's own condition of the same name; the workspace's is now `cairn-source` (D-P9-15, LESSONS P9.1).
- The SDK is loaded with `import()` on the first MCP connection, so an idle core never carries it (D-P9-17): the core
  bundle is 680 KB and the SDK an 834 KB chunk.
- No GPL, AGPL or source-available licence added.

## M2 (2026-11-15): `typescript` becomes a runtime dependency of `@cairn/core`

| Package | Version pinned | Where | Licence | Why |
|---|---|---|---|---|
| `typescript` | **6.0.3** (the version already pinned at the root, P0) | `@cairn/core` `dependencies` | Apache-2.0 | The project index parses TypeScript and JavaScript with the compiler API (`ts.createSourceFile`, no program, no checker), D-M2-03. 7.x is the native port without this API (UpFork lesson L-GKRE). No new package was downloaded: the lockfile gained the importer line only |

It is bundled into a chunk of its own (`out/main/chunks/process-*.js`, about 8 MB) that only the indexer's worker thread
(`out/main/indexer.js`, a third main-process input) loads statically; the core reaches it by a dynamic import only
when the worker cannot start, so the idle core never holds it. The fact sheets (CSV, JSON, Excel) use `node:zlib` and
no package. No full-text index, no tree-sitter, no language server.

## M1 (2026-11-14): no new dependency

The memory service uses only what is already here: `node:sqlite` (the app's database, migration 6), `node:crypto`
(AES-256-GCM through `@cairn/db`'s encryptor, HMAC-SHA-256 for the blind index) and `@cairn/logging`'s `redactString`
(the secret scan). No full-text extension (FTS5 would keep every word in plaintext on disk, D-M1-03), no embedding
model, no vector store, no network. Nothing is loaded at the core's start: the service is made on a session's first
request or the page's first op, its index key read from secure storage then.


## L1 (2026-11-17): no new dependency

The live suite uses Vitest 5.1.0 (already pinned) with its own config (`tests/live/vitest.config.ts`) and Node 22's
`fetch`; the made-up projects use `node --test`, so nothing is installed. The provider read is numes.ai's OpenAI-shaped
API; its documentation was read on 2026-11-17 and the code that depends on it says so:

| Page | What depends on it |
|---|---|
| `numes.ai/docs/quickstart` | the base address `https://api.numes.ai/api/v1`, `usage.cost` |
| `numes.ai/docs/features/streaming` | `delta.reasoning`, `reasoning_details`, the final usage chunk, in-band errors, the 15 s keep-alive comment, the 10-minute request limit |
| `numes.ai/docs/features/reasoning` | reading one representation, the merge rule of streamed details, sending state back, the output limit covering reasoning |
| `numes.ai/docs/api-reference/errors` | the envelope (`error.code` the status, `metadata.error_type`), 402, 408, 429, 503 and which to retry |
| `numes.ai/docs/features/tool-calling`, `routing/provider-routing`, `routing/fallbacks`, `privacy/provider-data-policies`, `account/usage-accounting` | parallel calls by index, `stop` with calls, routing and what the upstream sees |

## M1 Phase 2 (2026-12-13): in-process MCP

| Package | Version | Where | Licence | Engine | Why |
|---|---|---|---|---|---|
| `@modelcontextprotocol/server` | **2.4.0** | `@cairn/core` runtime dependency | Apache-2.0 | Node `>=20` | Real in-process `McpServer` over `InMemoryTransport`; no listening process. `npm view @modelcontextprotocol/server@2.4.0 version license description` returned 2.4.0 / Apache-2.0 / the TypeScript server package on 2026-12-13. Installed manifest lists `@modelcontextprotocol/core` and `zod`; no peer dependencies. |

The provider-facing registry uses transport-safe native names (`memory_search`, `memory_open`, `work_get_state`); these map to the logical MCP names (`memory.search`, `memory.open`, `work.get_state`). Both share the same scoped operation handler and service. The SDK's `Client` and `InMemoryTransport` prove `tools/list` and `tools/call` in the focused Core test. No external MCP listener or policy dependency is added.
