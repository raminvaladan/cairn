# Cairn — architecture

First written in P0 (2026-11-12) from brief §3. Later phases change this file when they change the shape; the
brief (`docs/BRIEF.md`) stays the source of what, this file is the source of how.

## 1. Package map (brief §3.1)

A pnpm workspace. The packages are fixed; a phase may add internal folders, not top-level packages, without a line in
`docs/DECISIONS.md`. All are `private: true` and named `@cairn/<name>` (D-P0-04).

| Package | Name | Holds | May import (workspace) | May import Electron | May import Node |
|---|---|---|---|---|---|
| `packages/protocol` | `@cairn/protocol` | Zod schemas and types only: internal message format, session events, IPC messages, tool I/O, model passport. No logic | — | no | **no** (the renderer loads it) |
| `packages/logging` | `@cairn/logging` | Structured local logging with secret redaction (added in P1, D-P1-01) | — | no | yes (never loaded by the renderer) |
| `packages/db` | `@cairn/db` | SQLite access, migrations, repositories, JSONL export, backup store index | protocol | no | yes |
| `packages/providers` | `@cairn/providers` | OpenAI-compatible and Anthropic adapters, discovery, catalog, cost, scripted fake provider | protocol | no | yes |
| `packages/tools` | `@cairn/tools` | Every model tool, the three guards, the permission engine | protocol | no | yes |
| `packages/core` | `@cairn/core` | Agent loop, context manager, verification, knowledge engine, orchestration | protocol, logging, db, providers, tools | **no** | yes |
| `apps/cli` | `@cairn/cli` | `cairn run`: one task, one session, exit code | core | no | yes |
| `apps/desktop` main + preload | `@cairn/desktop` | Electron main, preload bridge | protocol, logging (core **only as a spawned process**) | yes | yes |
| `apps/desktop/src/renderer` | (same package) | React UI | protocol | no | **no** |

The model gateway (brief §9) is **not in this repository**: its code is closed and lives in UpFork's private
repository (Ramin, 2026-11-12). Cairn reaches it only over HTTP, through the provider layer.

### Import rules, and how they are enforced

All of them live in one table in `eslint.config.js` (`BOUNDARIES`), and `tests/lint-boundaries.test.ts` proves each
one fails on a wrong import and passes on a right one (48 cases in P0).

1. **Nothing under `packages/` imports Electron** (`electron`, `electron/*`, `@electron/*`). Rule:
   `no-restricted-imports`, message "Cairn §3.1: nothing under packages/ may import Electron".
2. **The renderer imports no Node built-in** (every name in `module.builtinModules`, its subpaths, and `node:*`) **and
   not `packages/core`** (`@cairn/core`, its subpaths, or a relative path into `packages/core`). Same rule.
3. The rest of the "may import" column above: each area may import only the workspace packages listed for it, by
   package name or by a relative path into another package's folder. `packages/protocol` also may not import Node
   built-ins, because the renderer loads it.
4. The same groups apply to `import("x")` and `require("x")` with a literal source, through the local rule
   `cairn/no-restricted-dynamic-import` (static `no-restricted-imports` does not see them; checked in P0).

Flat config replaces a rule's options instead of merging them, so every area's entry lists all the patterns that
apply to it; that is why the config builds them from one table rather than stacking blocks.

## 2. Processes (brief §3.2)

```
                      ┌────────────────────────────────────────────┐
                      │ Main (Electron)                            │
                      │ windows, menus, updater, deep links,       │
                      │ secure storage (safeStorage), browser-pane │
                      │ views, core supervisor                     │
                      └───┬─────────────────────────┬──────────────┘
        contextBridge     │ IPC (Zod-checked,       │ MessagePort (Zod-checked,
        typed preload     │ batched streams)        │ versioned protocol)
                      ┌───┴─────────────┐     ┌─────┴──────────────────────────────┐
                      │ Renderer        │     │ Core (utility process)              │
                      │ sandboxed,      │     │ many sessions; agent loop, context, │
                      │ context-isolated│     │ db (SQLite, one writer), providers, │
                      │ no Node         │     │ tools + guards + permission engine  │
                      └─────────────────┘     └──┬──────────────┬───────────────────┘
                                                 │              │ spawn, own the tree, kill the tree
                                       worker_threads      child processes
                                       (search index,      (run_command, ripgrep,
                                        diff, tokenizer,    checks, git, MCP stdio
                                        export)             servers)

   Browser pane: a WebContentsView owned by main, session partition `persist:env-<id>`, no preload,
   no bridge; the core drives it only through main (P10).

   apps/cli: the same core entry under plain Node, no main and no renderer; stdin/stdout instead of a port.
```

- **Main** stays small: no agent logic, no SQLite. It holds secrets (brief §1: never in the renderer, never in
  SQLite) and hands the core a provider key only when the core asks for a specific request (P4 decides the exact
  hand-off and records it here).
- **Core** is one utility process hosting many sessions. If it dies, main restarts it and the renderer reattaches;
  sessions resume from the event log (§4). The window never closes because of it.
- **Renderer** crash: main reloads it; it rebuilds every view from the log through the core.
- **One SQLite writer**: the core. Main and renderer never open the database.
- Ports in development and tests: 7310 renderer dev, 7311 tests, 7312 local gateway, 7313 local fake provider.

## 3. IPC (brief §3.3)

- One schema-first protocol in `packages/protocol`, carrying a `protocolVersion` integer. Every message has
  `{ v, id, kind, ... }`. A peer that sees an unknown major version refuses the connection with a plain error.
- **Every message is parsed with Zod where it enters**: in preload for renderer→main, in main for core→main and
  preload→main, in core for main→core. An invalid message is **rejected and logged** (with the schema error and the
  message kind, never its payload, which may hold secrets), never coerced or partially used.
- Requests carry an `id`; responses carry `replyTo`. Cancellation is a message, not a dropped promise.
- Streams (model text, command output) are **batched** before crossing to the renderer: coalesced to at most one
  batch per animation frame (16 ms) or 32 KB, whichever comes first, so a fast stream cannot starve the UI. The
  numbers are configuration, measured in P7.
- The preload exposes a typed, minimal surface (`window.cairn`), never `ipcRenderer` itself.

## 4. The session is an event log (brief §3.4): first-draft catalogue

Every session is an append-only sequence of events in SQLite. An event is **written before the UI shows it**;
everything on screen is a projection of the log. P3 built the store and turned this catalogue into the Zod schemas in
`packages/protocol/src/events.ts` (`EventPayloads`, `EventEnvelope`, and the typed `StoredEvent`/`NewEvent`); P5 writes
most events. Keep this table and those schemas in step.

### Envelope (every event)

| Field | Type | Meaning |
|---|---|---|
| `id` | ULID text | Globally unique, sortable |
| `sessionId` | ULID | Owning session |
| `seq` | integer | Gap-free, strictly increasing per session; `(sessionId, seq)` unique. Ordering and torn-write detection |
| `type` | text | One of the names below |
| `v` | integer | Schema version of this event type |
| `ts` | ISO-8601 UTC | Wall clock at write |
| `turnId` | ULID, nullable | The turn it belongs to |
| `stepId` | ULID, nullable | The timeline step (tool call, check) it belongs to |
| `parentId` | ULID, nullable | Event this one answers (a result to its call, an answer to its question) |
| `payload` | JSON | Type-specific fields, below |
| `checksum` | text | Hash of the canonical envelope + payload, for the integrity check of P3 |

### Events

| Name | Written when | Payload fields |
|---|---|---|
| `session.created` | A session is opened | `environmentId`, `folders[]`, `title`, `mode`, `modelId`, `parentSessionId?`, `brief?` |
| `session.resumed` | Core reopens a session after a crash or restart | `lastSeq`, `reason` (`crash`, `restart`, `user`) |
| `session.ended` | The session is closed or archived | `result` (`done`, `stopped`, `failed`), `summary?` |
| `turn.started` | The loop begins a turn | `trigger` (`user`, `check_failed`, `resume`, `worker_result`, `continue` P5) |
| `turn.ended` | The model stops, the user stops it, or a limit is hit | `reason` (`stop`, `cancelled`, `step_ceiling`, `loop_detected`, `error`, `context_full` P5, `checks_failed` P8), `steps`, `detail?` (the plain explanation, P5) |
| `message.user` | User sends a message | `text`, `attachments[]` (references, never file contents), `lang`, `source?` (`checks`, `learning`, `queue`, `comments`: not typed by the person now, P8) |
| `message.model.delta` | Model text arrives, **coalesced** (not per token) | `text`, `modelId` |
| `message.model.completed` | A model message ends | `messageId`, `modelId`, `stopReason` (`cancelled` when the person cut it), `content?` (the whole message in the internal format, P5) |
| `message.model.abandoned` | A streamed message will not complete (P5) | `messageId`, `reason` (`restart`, `crash`, `failed`), `attempt?` |
| `thinking.delta` | Thinking text arrives, coalesced | `text`, `modelId`, `redacted` (bool) |
| `tool.call.requested` | The model asks for a tool | `callId`, `tool`, `input` (secrets redacted), `modelId` |
| `permission.asked` | The gate needs the user | `callId`, `sentence` (plain), `detail` (command or diff), `risk` (`low`, `medium`, `high`), `mode`; P12: `consequence` (what happens, what is lost, whether it can be undone) and `always: false` for the destructive entries asked in every mode (D-P12-01) and pull requests |
| `permission.answered` | User or rule answers | `callId`, `decision` (`allow`, `deny`), `by` (`user`, `rule`, `mode`), `ruleId?`, `remember` |
| `guard.refused` | A guard of §5.6 refuses | `callId`, `guard` (`confinement`, `destructive`), `reason` |
| `tool.started` | The tool begins running | `callId`, `pid?` |
| `tool.output.delta` | Command output, coalesced | `callId`, `stream` (`stdout`, `stderr`), `text`, `truncated` |
| `tool.result` | The tool finishes | `callId`, `ok`, `output` (capped), `outputRef?` (stored full output), `exitCode?`, `durationMs`, `code?` (`unknown_tool`, `invalid_input`, `denied`, `cancelled`, `interrupted`, `failed`, P5) |
| `question.asked` / `question.answered` | `ask_user` waits for the person (P5) | `callId`, `question`, `options[]` / `callId`, `text`, `by` (`user`, `cancelled`) |
| `file.backup.taken` | Before every write | `path`, `hash` (content address), `bytes`, `existed` (bool) |
| `file.changed` | After a write | `path`, `beforeHash`, `afterHash`, `added`, `removed` |
| `check.started` | A detected check begins | `checkId`, `kind` (`typecheck`, `lint`, `test`, `build`), `command`, `round?` (P8) |
| `check.result` | A check finishes | `checkId`, `ok`, `exitCode`, `counts` (`passed`, `failed`, `skipped`), `durationMs`, `outputRef`, `unit?` (`tests`, `errors`, `problems`), `countsFound?`, `stopped?` (`cancelled`, `timeout`), `tail?` (P8) |
| `done.defined` | A task starts with confirmed checks, or the person chooses (P8) | `checks[]` (`kind`, `command`), `by` (`cairn`, `user`) |
| `criteria.defined` | The model sets the task's acceptance criteria before its first change to a non-test file, or the person adds, removes, edits or confirms them (SP2) | `criteria[]` (`id`, `text`, `by`, `proof?`: `{check}` or `{test: {file, name}}`), `by` (`model`, `user`), `callId?`, `wait?` (`reason`), `confirmed?` |
| `verify.ended` | A verify round ends (P8; P13: no ceiling) | `round`, `ceiling?` (older logs), `outcome` (`passed`, `fed_back`, `no_progress`, `stopped`; `ceiling` in older logs), `failed[]`, `signature?`, `repeats?` |
| `file.reverted` | The person reverts a file or a hunk (P8) | `path`, `scope` (`file`, `hunk`), `hunk?`, `beforeHash`, `afterHash` (null: deleted) |
| `comment.added` | The person comments on a line of a change (P8) | `commentId`, `path`, `line`, `side` (`new`, `old`), `excerpt`, `text` |
| `queue.added` / `queue.removed` | A message is queued, sent or removed (P8) | `queueId`, `text` / `queueId`, `reason` (`sent`, `removed`) |
| `tasklist.changed` | The task-list tool updates the list | `items[]` (`id`, `text`, `state`), `inProgressId` |
| `context.compacted` | The context manager summarises or drops items | `dropped[]`, `summarised[]`, `tokensBefore`, `tokensAfter`, `step?` (`drop_stale`, `summarise`), `summary?`, `summaryItemId?` (P5) |
| `context.trimmed` | A large result is shown trimmed (P5) | `itemId`, `callId`, `shownChars`, `totalChars` |
| `loop.detected` | The loop detector stops a turn (P5) | `kind` (`repeated_call`, `undoing_edits`), `explanation`, `callIds[]` |
| `context.item.pinned` / `.unpinned` / `.dropped` | User or model touches a chip | `itemId`, `by` |
| `mode.changed` | The person changes the permission mode (P7) | `from`, `to`, `by` (`user`) |
| `model.switched` | Model changes mid-session | `from`, `to`, `by` (`user`, `auto`, `fallback`), `reason` |
| `usage.recorded` | After each model request | `requestId`, `modelId`, `tokensIn`, `tokensOut`, `tokensCached`, `cost`, `currency`, `estimated` (bool) |
| `lesson.applied` | The knowledge engine puts a lesson in context | `lessonNumber`, `trigger` (`preflight`, `error`), `stepId` |
| `lesson.rated` | User says helped or did not | `lessonNumber`, `helped` (bool) |
| `skill.loaded` | A skill enters context (P13) | `skillId`, `version` (SHA-256 prefix), `source`, `how?` (`selected` by code for a lower tier, `loaded` by a strong model) |
| `memory.recalled` | Memories put in front of the model (M1): the card (once per session), a task's start, the model's `recall` | `kind` (`card`, `task`, `tool`), `items` (`memoryId`, `layer`, `type`, `why`, `chars`; never the words), `stale?`, `off?` (`off`, `project_off`, `unavailable`), `callId?` |
| `memory.filed` | The filing step at the end of a task (M1) | `filed` (`memoryId`, `layer`, `type`, `how`), `confirmed`, `replaced`, `skippedSecret`, `strengthened?`, `weakened?` |
| `proof.screenshot` | The app took the card's screenshot itself (P13, D-P13-07) | `screenshotRef`, `url`, `auto: true` |
| `architecture.required` | A write was turned away in a new, empty project (P13, D-P13-02) | `callId`, `tool`, `folder`, `reason` |
| `architecture.answered` | The person answered the questionnaire | `answers[]` (`id`, `question`, `answer`, `assumption?`) |
| `architecture.proposed` | The model's comparison, accepted or turned away by code | `accepted`, `reason?`, `assumptions[]`, `options[]`, `preferred?`, `spikes?`, `modelId` |
| `architecture.challenged` | The challenge pass on the preferred option | `target`, `text`, `modelId` (the attacker), `writerModelId?`, `sameModel?` (P14) |
| `architecture.decided` | The person confirmed (docs/DECISIONS.md written) or skipped | `outcome` (`decided`, `skipped`), `chosen?`, `path?`, `hash?` |
| `worker.spawned` / `worker.reported` | Orchestration (P14): a worker started in a child session; how its checks judged it | `childSessionId`, `brief`, `callId?`, `title?`, `modelId?`, `folders?`, `environmentId?`, `by?` (`standing`, `user`) / `childSessionId`, `claimed`, `verified`, `verdict?`, `checks?`, `stuck?`, `changed?`, `covered?`, `byModel?`, `outcome?` |
| `orchestra.offered` / `orchestra.chosen` | P14: the three-way offer with forecasts, and the choice | `callId`, `parts`, `leaderModelId`, `workerModelId`, `options` (3: `choice`, `cost`, `tokensIn`, `tokensOut`, `calls`, `note`), `currency`, `cheaper`, `recommended`, `basis` / `callId`, `choice`, `by` (`user`, `auto`), `reason?` |
| `orchestra.permission` | P14: the task's standing permission to start workers, granted or taken back (D-P14-01) | `state`, `by`, `covers`, `folders` |
| `orchestra.result` | P14: the forecast beside the real cost, split by model | `choice`, `forecast`, `actual`, `currency`, `byModel`, `workers`, `failingWorkers` |
| `rewind.applied` | User returns to an earlier step | `toSeq`, `restored[]` (paths and hashes) |
| `proof.card` | A task that changed files finishes (built from the log by `session/proof.ts`, P8) | `files[]`, `checks[]` (real results, `not_run` or `stopped`; `command?`, `exitCode?`, `unit?`, `countsFound?`, `durationMs?`, `seq?`), `build`, `screenshotRef?`, `verdict?` (`done`, `failed`, `not_verified`), `fileStats?[]`, `rounds?`, `ceiling?`, `fromSeq?`, `stopped?` (`no_progress`, `quota`, `stopped`, `error`, `limit`), `stuck?`, `screenshotAuto?` |
| `error` | Anything fails | `where` (`provider`, `tool`, `core`, `db`), `code`, `message` (redacted), `retryable` |

Rules: payloads never hold a secret (P4 and P6 plant marker keys and search the log for them); file contents are not
stored, only hashes into the backup store (brief §3.5); deltas are coalesced before they are written, so a long reply
is tens of rows, not thousands.

## 5. Local data (brief §3.5)

SQLite, one file in the app's data directory, numbered migrations from the first table (`packages/db`: `migrate.ts`
with a `user_version` cursor, `migrations.ts`). The driver is the built-in `node:sqlite` (D-P3-01); journaling is WAL
with `synchronous=NORMAL` (D-P3-02). `migrate()` refuses a file newer than the build (`DatabaseTooNewError`, D-P3-13).
The append-only store is `event-store.ts`: a gap-free per-session `seq`, a per-row checksum over the canonical
envelope, and `verifyIntegrity` (the kill-test detector); migration 3 makes `events` append-only in the database with
`BEFORE UPDATE`/`BEFORE DELETE` triggers that raise (D-P3-12), and `_migrations` carries the same.

Every domain write passes one guard (`Ctx.write` → `assertNoSecret`, D-P3-14); `events` (the raw record) and `secrets`
(ciphertext) are the two writers that bypass it. **Secrets** are envelope-encrypted (D-P3-10): the main process
protects a 32-byte master key with Electron `safeStorage` (`apps/desktop/src/main/secure-storage.ts`), persisting only
the encrypted blob (`<userData>/secure/master.key.enc`), and hands the raw key to the core over the utility-process
channel (`diag.secret.*`); the core builds `createAesGcmEncryptor(key)` and keeps only ciphertext in the `secrets`
table. `packages/db` and the core never import Electron, so the seam is the raw key, not `safeStorage` itself. Backups
live outside SQLite in a content-addressed folder, `backups/<first two hex>/<sha256>`, written atomically (temp +
rename) and read back with their hash verified.

## 6. The shell as built (P1)

### Where things are

| Piece | Source | Built to |
|---|---|---|
| Main | `apps/desktop/src/main/index.ts` (window, hardening, IPC), `core-supervisor.ts`, `ipc.ts` | `out/main/index.js` (ESM) |
| Core entry (utility process) | `packages/core/src/entry.ts`, built by path from desktop's electron-vite config | `out/main/core.js` (ESM) |
| Preload | `apps/desktop/src/preload/index.ts` | `out/preload/index.cjs` (CJS: a sandboxed preload cannot be ESM) |
| Renderer | `apps/desktop/src/renderer/` (React) | `out/renderer/`, served at `app://cairn/` |
| CLI | `apps/cli/src/main.ts` → `cli.ts`; `@cairn/core`'s `pingCore` forks `packages/core/dist/entry.js` | `apps/cli/dist/` (tsc) |
| Logging | `packages/logging` (D-P1-01) | bundled into main and core; tsc for the CLI |

Everything the app runs is bundled; the packaged app holds no `node_modules` (D-P1-05). Workspace packages export a
`source` condition pointing at their TypeScript, used by electron-vite, Vitest and the root type check, and a
`default` condition pointing at `dist/`, used by plain Node (the CLI) (D-P1-04).

### Hardening defaults, each set explicitly in code

All in `apps/desktop/src/main/index.ts` unless named. Each line is something the code states, not a default relied on.

| Default | Where | Proof |
|---|---|---|
| `app.enableSandbox()` before ready: every renderer sandboxed | main | e2e: `require`, `process` undefined |
| `webPreferences`: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `nodeIntegrationInWorker: false`, `nodeIntegrationInSubFrames: false`, `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false`, `experimentalFeatures: false`, `navigateOnDragDrop: false`, `spellcheck: false`, `safeDialogs: true`, `devTools: !app.isPackaged` | `createWindow` | e2e |
| CSP as a response header of `app://cairn` **and** a `<meta>` in the built page: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` (the meta omits `frame-ancestors`, which a meta cannot carry). No remote origin | `CSP`, `registerAppProtocol`, `electron.vite.config.ts` | e2e: remote `fetch` fails |
| Pages load from a privileged custom scheme `app://cairn/` (standard, secure), path-confined to `out/renderer`; never `file://` | `registerAppProtocol` | e2e: page URL |
| Every `http(s)`/`ws(s)` request from any page is cancelled (`webRequest.onBeforeRequest`), except the dev server in `dev` | `hardenSession` | e2e: net log has no outbound URL |
| `will-navigate` and `will-redirect` always prevented; sub-frame navigation prevented; `will-attach-webview` prevented; `setWindowOpenHandler` → `deny`; on **every** web contents (`web-contents-created`) | `lockDown` | e2e: navigation, `window.open` |
| Permission requests, permission checks, device permissions and display capture all refused | `hardenSession` | code |
| Spell-check dictionary download off (`setSpellCheckerEnabled(false)`, `spellcheck: false`) | `hardenSession` | e2e net log |
| No application menu (no DevTools accelerator) | `onReady` | code |
| IPC handlers answer only frames whose URL is `app://cairn/…` (or the dev server in `dev`) | `ipc.ts` `isTrustedSender` | unit |
| Preload exposes a frozen `window.cairn` with four members (`protocolVersion`, `ping`, `getCoreStatus`, `onCoreStatus`); `ipcRenderer` is never exposed | preload | e2e: keys of `window.cairn` |
| Single-instance lock | main | code |
| Fuses at package time: `runAsNode` off, `enableNodeOptionsEnvironmentVariable` off, `enableCookieEncryption` on, `enableEmbeddedAsarIntegrityValidation` on, `onlyLoadAppFromAsar` on, `grantFileProtocolExtraPrivileges` off; `enableNodeCliInspectArguments` **on** in P1 (D-P1-08) | `electron-builder.config.cjs` | packaged e2e runs |

### Message path of the ping

`window.cairn.ping()` → preload parses `RendererPing` → `ipcRenderer.invoke("cairn:ping")` → main checks the sender and
parses `RendererPing` again → `CoreSupervisor.ping()` posts `{v, kind: "ping", id, sentAt}` to the utility process →
core parses `MainToCore` and answers `pong` with `CoreInfo` (version, pid, runtime, Node version) → main parses
`CoreToMain`, matches `replyTo`, returns `PingResult` (parsed before sending) → preload parses `PingResult` → page.
A rejection anywhere is logged with the boundary's name and the Zod issue paths and codes, never the payload. The
preload cannot write files, so it reports its own rejections to main on `cairn:report-rejection`, which main parses.

### Supervision

`CoreSupervisor` (`core-supervisor.ts`): the core says `hello` when it listens; status goes `starting` → `ready`. On
exit: pending requests fail at once, status `restarting` (pushed to the window on `cairn:core-status`), restart after
250 ms, doubling per consecutive crash up to 10 s; a core that lived 30 s resets the backoff. A renderer crash
(`render-process-gone`) reloads the page after 250 ms × n (at most 5 times); the core is untouched.

### Logging

`packages/logging`: JSON lines `{ts, level, src, msg, pid, data}` in `<userData>/logs/main.log` and `core.log` (the CLI:
`%APPDATA%/Cairn/logs/cli/`), rotated at 1 MiB keeping 4 old files, written synchronously so the last line before a
crash is on disk. Every message and value is redacted before it is serialised: by field name (`apiKey`, `token`,
`authorization`, `cookie`, `password`, …) and by shape (OpenAI, Anthropic, GitHub, Slack, AWS, Google, Groq, Hugging
Face keys, JWTs, PEM private keys, `Bearer`/`Basic` values, secrets in query strings, and any 32+ character run that
mixes letters and digits; pure hex is kept so hashes stay readable). There is no network sink.

### The renderer as built (P2)

| Piece | Source |
|---|---|
| Entries | `index.html` → `src/main.tsx` (the frame); `gallery.html` → `src/gallery.tsx` (the component gallery, opened by `--cairn-gallery`). Both load `src/boot.ts` first: the fonts, the one stylesheet, and a CSP-violation counter on `<html data-csp-violations>` |
| Styles | `src/styles/app.css` (tokens light and dark, motion, base) and `content.css` (Persian-aware content), built by Tailwind into one file |
| Logic (pure, unit-tested) | `lib/bidi.ts` and `lib/rehype-bidi.ts` (direction, isolation, Persian letters), `lib/virtual.ts` (windowing), `lib/layers.ts` (dismissal stack), `lib/contrast.ts` |
| Primitives | `ui/`: presence (exit animations), floating panel, menu and picker, dialog and toasts, tabs, chips, step row, context meter, transcript, diff block, content |
| Frame | `frame/`: Frame (layout, drawers, shortcuts, F6 regions), Sidebar, Session (transcript, task strip, composer), Panel, Palette, CoreStatus (P1's ping, its test ids kept) |
| Mock data | `mock/data.ts`, neutral examples only; it goes when real data arrives |

Main additions: `src/main/theme.ts` (window and caption-button colours; `titleBarStyle: "hidden"` with
`titleBarOverlay`, repainted on `nativeTheme` "updated"); `isDevServer` in `ipc.ts` (the dev server's page and its
`ws://` hot-reload socket, matched by host and port). **The packaged CSP is unchanged.** The dev-only policy (never in a
packaged build) now also allows `style-src 'unsafe-inline'`, because Vite's dev client injects each stylesheet as a
`<style>` element.

### Name, logo and theme (P2b)

| Piece | Source |
|---|---|
| Brand files | `assets/brand/`: Ramin's artwork in `source/`, `cairn-mark.svg` (fitted from `source/logo_light.png`), and `scripts/` that generate `apps/desktop/build/icon.ico` and `renderer/src/brand/mark-geometry.ts` (see `assets/brand/README.md`) |
| Mark and wordmark | `renderer/src/brand/CairnMark.tsx` (`CairnMark` with six motion states, `Wordmark`), `brand/motion.ts` (one moving mark at a time; on-screen and page-visible checks), `styles/brand.css` (keyframes, transforms only) |
| Theme choice | `renderer/src/ui/theme.ts` (`useThemeChoice`), `Segmented` in `ui/controls.tsx`; main holds the choice and applies it as `nativeTheme.themeSource`; the core stores it (`settings.theme.*`, key `appearance.theme`) |
| Data folder | `main/data-dir.ts`: `%APPDATA%\Cairn` (installed), `Cairn-dev` (dev), or `--cairn-data-dir`; moves the pre-P2b `%APPDATA%\@cairn\desktop` |
| Scrim | `useScrim` in `ui/presence.ts` tells main (`setScrim`); main fades the caption buttons' backdrop (`main/theme.ts`, `dimmed`, `scrimProgress`) |

New IPC (all parsed with Zod where they enter): renderer → main `cairn:get-theme`, `cairn:set-theme` (`ThemeRequest`),
`cairn:set-scrim` (`ScrimRequest`, one way); main → renderer `cairn:theme-changed` (`ThemeState`, to every window);
main → core `settings.theme.get` / `settings.theme.set`, core → main `settings.theme.result`. Startup order: the core
starts, main waits (bounded, 4 s) for one theme read, then creates the windows with that theme's background and caption
colours (D-P2b-05).

## 7. Known gaps in the enforcement (P0, P1)

- A dynamic `import()` or `require()` whose argument is **not a string literal** cannot be checked by lint. Rare in
  this code base; P18's audit greps for them.
- Lint proves source imports. P1 proves at run time, in the packaged app, that the renderer cannot reach Node.
- `apps/desktop/electron.vite.config.ts` names `packages/core/src/entry.ts` by path to build the utility-process entry.
  That is a build input, not an import, so lint does not see it; it is the one place desktop touches core’s files.

## 8. Providers (P4)

### `packages/providers` (Node only; imports only `@cairn/protocol` and `zod`)

| File | What |
|---|---|
| `transport.ts` | One HTTP/1.1 call: direct, HTTP CONNECT tunnel or SOCKS5, then TLS; connect / first-byte / idle / total timeouts; cancel destroys the socket (D-P4-03) |
| `sse.ts` | Incremental server-sent-events parser |
| `adapter.ts` | The adapter interface and the event vocabulary adapters read responses into |
| `anthropic.ts`, `openai.ts` | The two adapters: requests, streams, whole responses, errors, model listings, continuation |
| `runner.ts` | One model call to the end: assembling, retries with backoff and jitter, resume (prefill or restart), usage per attempt; ends in `done` or `failed`, never throws |
| `network.ts` | Defaults, routes (system / none / manual), Chromium rule parsing, the environment's proxy, the connection test |
| `discovery.ts` | Adding a key: validate, list (paginated), join the catalog; the capability probe |
| `catalog.ts`, `catalog-snapshot.ts` | Passports from the bundled snapshot (labelled examples), the conservative passport, the runtime-source seam |
| `cost.ts`, `layout.ts` | Cost from usage and passport; the cache-friendly context layout |
| `fake/` | The scripted fake provider (HTTP/HTTPS, both formats), the test proxies, a test passport, a CLI |
| `fixtures/` | The contract suite's recorded responses, written from the docs (`build.mjs` writes them) |

### Where a call goes

```
renderer ── window.cairn.providers.add({…, apiKey}) ──▶ preload (parse) ──▶ main (parse, ipc.ts)
   main ── providers.add {input.apiKey} ──▶ core (parse) ── ProviderService.add
   core: route = system ? (net.proxy.resolve ──▶ main ── session.resolveProxy ──▶ net.proxy.resolved) : manual | none
   core ── HTTPS (direct | CONNECT | SOCKS5) ──▶ the provider's own base address, key in its auth header only
   core: key ─▶ secrets (AES-256-GCM under the master key); account, models (unticked) ─▶ tables, no key column
   core ──▶ providers.add.result {account view: hasKey, models} ──▶ main ──▶ preload ──▶ renderer   (no key)
```

The master key travels once per core process (`secure.unlock`, right after `hello`, D-P4-07). Model calls
(`ProviderService.chat`, driven by P5) record usage and cost per attempt in `usage` and, in a session, as
`usage.recorded` events.

### Messages added (all in `@cairn/protocol`, parsed where they enter)

| Direction | Kinds |
|---|---|
| main → core | `secure.unlock`, `providers.list`, `providers.add`, `providers.test`, `providers.models.set`, `providers.remove`, `settings.network.get`, `settings.network.set`, `net.proxy.resolved` |
| core → main | `ok`, `providers.list.result`, `providers.add.result`, `providers.test.result`, `settings.network.result`, `net.proxy.resolve` |
| renderer ↔ main | channels `cairn:providers-list/add/test/set-models/remove`, `cairn:network-get/set`; bridge `window.cairn.providers.*`, `window.cairn.network.*` |
| removed | `diag.secret.set`, `diag.secret.get`, `diag.secret.result` |

No event type was added: cost uses the P3 `usage.recorded` event. Migration 4 adds `provider_accounts.format`,
`models.enabled` and an index on `usage(created_at)`.

## 9. The core loop (P5)

### `packages/core` (imports protocol, logging, db, providers, tools)

| File | What |
|---|---|
| `session/agent.ts` | `Agent`: runs a session action (`start`, `send`, `continue` with an optional model switch, `answer`, `resume`) until the turn ends; cancel; answer; pin, unpin and drop items. The loop of §5.1, driven by the log (D-P5-02) |
| `session/view.ts` | `SessionView`: the session's state rebuilt from its events, one at a time (conversation, open turn, calls without a result, waiting question, task list, pins, summary, trims, the loop detector's history) |
| `context/manager.ts` | Renders the conversation from the view (origin marks, trims, stubs, the summary with pinned items), plans compaction (drop stale results, then summarise), lists addressable items |
| `context/loop-detector.ts`, `context/tokens.ts` | The two kinds of going in circles; the token estimator |
| `prompt/system.ts`, `prompt/policy.draft.ts` | The layered system prompt; the policy part, a draft awaiting Ramin (brief §2.5) |
| `process.ts` | `CoreChild`: the core as a child process under plain Node (used by `cairn run` and the resume proof); the CLI's key file |
| `scripts/proof-host.mjs`, `scripts/resume-proof.mjs` | The crash proof: the built core with two test-only tools, ended abruptly at six points of a turn |

`packages/tools`: `tool.ts` (the interface, the registry and its checks, the permission-gate hook and its default),
`loop-tools.ts` (`task_list`, `ask_user`, `read_output`). `apps/cli`: `run.ts` (`cairn run`).

### One pass of the loop

```
view = SessionView(log)                     every decision below reads only this
  open turn?            no  → done
  cancelled?            yes → close: partial abandoned, unfinished calls get "cancelled", turn.ended
  loop.detected open?   yes → close (a crash between the finding and the end)
  partial message?      yes → message.model.abandoned (crash), next pass
  first call w/o result:
     question waiting   → answer given? question.answered + tool.result : wait (or stop: needs_user)
     permission waiting → answer given? permission.answered : wait (or stop)
     started earlier    → tool.result (interrupted)          never run twice (D-P5-04)
     else               → registry check → gate → tool.started → run (races the cancel) → tool.result
                          (+ tasklist.changed, file.changed, context.trimmed) → loop detector
  last model message without calls → turn.ended (stop)
  steps ≥ ceiling       → turn.ended (step_ceiling)
  else model step: plan compaction (context.compacted …) → request (stable | slow | tools | conversation [+ task list])
                   → stream: deltas (≥ 64 chars) … → message.model.completed + tool.call.requested (+ refusals)
```

Every event is appended (after any written by the provider service, such as `usage.recorded`), applied to the view,
and only then given to listeners, which are never awaited.

### Messages added (in `@cairn/protocol`, parsed where they enter)

| Direction | Kinds |
|---|---|
| main or CLI → core | `session.run` (`dir`, `run`: a `SessionAction`, `onQuestion`: `wait` or `stop`), `session.cancel` |
| core → main or CLI | `session.accepted`, `session.event` (one stored event, after it was written), `session.outcome` (`RunOutcome`) |

## 10. Tools and guards (P6)

### `packages/tools` (imports only `@cairn/protocol`, `zod`, `@vscode/ripgrep`; Node, no Electron, no db)

| File | What |
|---|---|
| `tool.ts` | The tool interface, the registry and its code checks (P5), plus the P6 additions: `ToolServices` (confinement roots, cwd, `backup`, shell, `commandEnv`, `allowPrivateNetwork`), `ToolContext.services`/`onOutput`, `BackupTaken`, and the gate hook's `refuse` variant |
| `confine.ts` | Guard 1: `Confiner` (`resolve`/`open`/`stat`), the single function every file tool goes through; canonical real paths, recheck at the open, `underRoot` for display |
| `fs-tools.ts` | `read_file`, `list_dir`, `glob` (pure-Node walk), `write_file`, `edit_file`; `writeConfined` (Guard 2: backup, atomic temp+rename, EOL/BOM kept); `FILE_TOOLS`/`FILE_TOOL_NAMES` |
| `grep.ts` | `grep` via ripgrep; `resolveRg` (override → bundled `rgPath` → PATH) |
| `run-command.ts` | `run_command`; `killTree` (taskkill /T on Windows, process group elsewhere), `BackgroundProcesses`, `childEnvironment` (OS allowlist + `commandEnv`, no `CAIRN_*`) |
| `fetch-url.ts` | `fetch_url`; `isPrivateAddress`, `htmlToText` |
| `destructive.ts` | Guard 3: `DESTRUCTIVE_RULES` (data), `parseCommand`/`splitPipeline`/`tokenize` (one wrapper level unwrapped), `classifyCommand` (destructive + read-only) |
| `secrets.ts` | The §5.8 credentials detection: `credentialName`, `credentialContent`, `looksLikeCredentials` |
| `permission.ts` | `PermissionEngine` (the five modes, the credentials check, stored rules, the question sentences), `matchPattern`, `rulePatternFor` |
| `shell.ts` | `detectShell`, `ShellInfo`, `shellLine` |
| `loop-tools.ts` | `task_list`, `ask_user`, `read_output` (P5) |
| `index.ts` | `createDefaultTools({ background })` (the file+command tools), `relevantToolNames` |

### Wiring in `packages/core`

- `session/agent.ts`: per call the `Agent` builds a `ToolServices` (roots = the session's folders, cwd = the first folder, `backup` → the injected `BackupStore`, the detected shell) and a gate — the injected one (tests) or a fresh `PermissionEngine` from the session's folders and stored rules. It writes the new events (below), stores a command's whole output in the backup store and sets `tool.result.outputRef`, coalesces a command's output into `tool.output.delta`, filters the tool definitions for a small model (`relevantToolNames`), and stores an "always" rule.
- `session/rewind.ts`: `rewindToSeq` restores files from the log + backup store (Guard 2's other half).
- `prompt/system.ts`: the environment block now names the shell (slow layer).
- `server.ts`: each data directory's `Agent` is built with `createDefaultTools` and a `BackupStore` at `<dir>/backups`; one `BackgroundProcesses` per directory, ended on `close`.

### Events P6 writes (catalogue §4, all already in the schema)

`guard.refused` (confinement or destructive), `file.backup.taken` (before `file.changed`), `file.changed`,
`permission.asked`/`permission.answered` (now from the real engine; an allow-by-rule is recorded too),
`tool.output.delta` (a command's output, coalesced), and `tool.result.outputRef` (a command's whole output in the
store). No new event types were needed — P3's catalogue already held them.

## 11. The session, live (P7)

```
renderer                       preload                 main                              core
live/store.ts ── op ─────────▶ parse SessionOp ──────▶ parse again ── session.op ──────▶ session/ops.ts → Agent
             ── run ─────────▶ parse SessionAction ──▶ runSession ─── session.run ─────▶ Agent.run (onQuestion: wait)
             ◀─ onStream ───── parse batch ◀───────── StreamBatcher ◀ session.event/outcome (and events ops wrote)
lib/timeline.ts (rows) ◀ applyAll(events by seq)          (≤ 1 batch / 16 ms or 32 KB)
```

| Piece | Where |
|---|---|
| Messages | `@cairn/protocol`: `SessionOp` / `SessionOpResult` (13 ops), `CoreSessionOp`, `CoreShutdown`, `SessionSummary`, `ContextItemView`, `FileDiff`, `SessionStreamBatch`; channels `cairn:session-op`, `cairn:session-run`, `cairn:session-cancel`, `cairn:pick-folder`, `cairn:session-stream`; event `mode.changed`; `ModelView` gains `id`, `maxOutputTokens`, `tools`, `vision`, `search` |
| Core | `session/ops.ts` (`runSessionOp`, `listSessions`, `sessionState`); `Agent.setMode`, `switchModel`, `rewind`, `contextView`, `output`, `diff`, `isWaiting`; `#environmentFor` (a folder's default environment); `session/diff.ts` (Myers); `SessionView.mode` and `.notes` (the rewind note in `buildMessages`); `server.ts` handles `session.op` and `shutdown` |
| Main | `CoreSupervisor.runSession` / `cancelSession` / `sessionOp` / `shutdown` / `setSessionSink`; `ipc.ts` `createSessionHandlers`, `StreamBatcher`; the folder dialog; quit waits for the core's shutdown |
| Renderer | `live/store.ts` (the one external store: list, accounts, favourites, timelines, runs, contexts); `lib/timeline.ts`, `lib/forecast.ts`, `lib/models.ts`; `frame/Session.tsx`, `TimelineRows.tsx`, `Composer.tsx`, `Sidebar.tsx`, `Panel.tsx`, `Frame.tsx`. `mock/data.ts` now feeds only the gallery |

What each surface reads: the timeline, the task strip, the status line (speed, cost, forecast) and the header's mark read
the session's `Timeline`; the sidebar reads `SessionSummary` (state derived in the core from the last turn events and
whether a run is live); the context meter and the Context tab read the `context` op (items from `contextItems`, the
budget from the passport, the fixed system-plus-tools share from the real request the model would get); a step's diff
reads the `diff` op; a command's whole output the `output` op.

## 12. Changes, checks, proof (P8)

```
model stops (no tool calls) ─▶ Agent.#afterStop
   files changed in the task? ─ no ─▶ learning mode? ─▶ close ─▶ next queued message?
        │ yes
        ▼
   done.defined (task) ─▶ checks/run.ts, each check ─▶ check.started / check.result (counts: checks/counts.ts)
        │ all pass ─▶ (SP2) the criteria's named tests: check.started scope criteria (read from the whole run on node:test,
        │             else only their files, Vitest --reporter=verbose) ─▶ unproved: fed back like a failed check
        │ all pass and every criterion proved ─▶ verify.ended passed ─▶ proof.card (session/proof.ts, from events only;
        │             SP2: contract, said, runs and conditions per check)
        │ a failure ─▶ verify.ended fed_back (signature, repeats) ─▶ turn.ended stop ─▶ turn.started check_failed + message.user source=checks
        │ the same signature N rounds in a row (P13, no ceiling) ─▶ verify.ended no_progress ─▶ proof.card (failed, stuck) ─▶ turn.ended checks_failed
```

| Piece | Where |
|---|---|
| Line diffs | `@cairn/tools` `line-diff.ts`: Myers on lines that keep their endings; `lineCounts` (the real +/− of a write), `hunksOf`, `revertHunk`. `core/session/diff.ts` uses it |
| Checks | `core/checks/detect.ts` (scripts and config, the package manager), `store.ts` (confirmed per environment, setting `checks.environment.<id>`), `run.ts` (shell, `CI=1`, tree kill, 10 min), `counts.ts` (Vitest, Jest, node:test, Mocha, tsc, ESLint), `git.ts` (branch from `.git/HEAD`) |
| Loop | `Agent.#afterStop`, `#runChecks`, `#writeCard`, `#doneEvents`; `SessionView.task` (`fromSeq`, `dirty`, `rounds`, `done`, `card`, `learningAsked`, `lastOutcome`), `.queue`, `.doneByUser`, `.commentsSinceTurn`; notes for `comment.added` and `file.reverted` |
| Changes | `core/session/changes.ts` (`changedFiles`, `fileState`, `fileChange`, `revertTarget`); `Agent.changes`, `revert` (backup first, then `file.backup.taken`, `file.changed` with no turn, `file.reverted`), `comment`, `setDone`, `queueAdd`, `queueRemove`, `environmentForFolder` |
| Ops | `changes`, `revert`, `comment`, `checks`, `checks.confirm`, `done`, `queue.add`, `queue.remove`, `home`; `prefs` adds `learning` and `notify`; `SessionSummary` adds `queued`, `verdict`, `lastTurnMs`; `ContextItemView.status` |
| Main | `main/notify.ts`: the work-ended notification (Electron `Notification`, AppUserModelId `dev.upfork.cairn`) |
| Renderer | `frame/ProofCard.tsx`, `Changes.tsx`, `ChecksCard.tsx`, `Pages.tsx` (home page, overnight board); `lib/remaining.ts`; `Timeline` rows `check`, `feedback`, `proof`, and `cards`, `done`, `queue`, `lessons`, `checking`, `fileSeq`, `pendingComments`; `taskState` |

## 13. The browser pane (P10)

```
model tool (core)                         main                                        the pane (its own partition)
browser_open/read/click/…  ─ browser.call ─▶ CoreSupervisor.answerBrowser ─▶ BrowserPanes.call ─▶ Pane: loadURL, or the DevTools
   (@cairn/tools, kind browser|read)  ◀─ browser.result ─┘                                        protocol on webContents.debugger
person's chrome (renderer) ─ window.cairn.browser.show/hide/nav/state/answerDownload ─▶ BrowserPanes ─▶ the same Pane
main ─▶ every window: cairn:browser-state, cairn:browser-download-ask, cairn:browser-reveal
```

| Piece | Where |
|---|---|
| Messages | `@cairn/protocol` `browser.ts`: `BrowserRequest` (open, read, click, type, console, network, screenshot, state), `BrowserReply`, `browser.call` (core→main) and `browser.result` (main→core), the renderer's requests, `BrowserState`, `BrowserDownloadAsk`, `BrowserReveal`; channels `cairn:browser-*`. `tool.result.screenshotRef`; session op `image` |
| Tools | `@cairn/tools` `browser-tools.ts`: the seven tools (origin `web`; open/click/type are kind `browser`), `paneAddressProblem`, `isLocalAddress`, `markWeb`; `ToolServices.browser` (`BrowserHost`). The engine's `browser` branch and `paneUrl` (`permission.ts`, D-P10-04) |
| Core | `server.ts` asks main (`browser.call`, 60 s bound, cancelled with the tool); `Agent` gives each call the session's environment's pane, reads the pane's address before gating a click or a typed text, stores a screenshot in the backup store; `proof.ts` attaches the last screenshot after the task's last change (D-P10-06); `Agent.image` reads back only hashes the session's log names |
| Main | `main/browser-pane.ts` (`BrowserPanes`, `Pane`: the view, the partition's hardening, guards, the DevTools protocol, downloads); `main/browser-text.ts` (pure: what may load, the page as a text tree, console and network rings, typed addresses, safe file names). `index.ts` exempts a pane's page from the app-wide lock-down and registers the `cairn:browser-*` handlers |
| Renderer | `frame/Browser.tsx` (chrome, notice line, download question, failed state, the page area that places the view), `frame/Screenshot.tsx` (on tool rows and the proof card), `Panel.tsx` (the tab per session environment), `Frame.tsx` (reveal), `ui/presence.ts` (`scrimCount`, `onScrimChange`) |

A pane is created on first use and lives until the app quits; hidden, its page keeps running. Nothing of it exists in a
run that never opens the browser.

## Environments and worktrees (P11)

```
renderer: Environments page / editor / composer picker
   │ session.op: environments · environment.save · environment.reveal · environment.removal · environment.remove
   │             folder.probe · worktree.remove                 (values cross only in save and in reveal's answer)
main ──▶ core/server.ts ──▶ environments/service.ts ── secret store (values, ciphertext)   ── repos (names, rows)
   ▲                         environments/worktrees.ts ── git (execFile, no shell, prompts off, bounded)
   └─ after environment.remove: BrowserPanes.forget(id): close the pane, clear the partition, delete its folder
      (or list it in pending-partition-removals.json and delete it at the next start)

session.run start { environmentId } ─▶ Agent.#create: a worktree per ticked folder ─▶ session.created
   { folders: [worktree path in place of each ticked folder], worktrees: [{ source, path, branch, base }] }
send / continue / resume ─▶ Agent.#ensureWorktrees (reuse: kept, restored from the branch, or rebuilt)
each tool call ─▶ ToolServices.commandEnv = the environment's variables ─▶ run_command (and checks) only
             ─▶ Masker over every tool result, streamed chunk, stored output and check output
```

| Part | Where |
|---|---|
| Core | `environments/service.ts` (`EnvironmentService`: list, save, reveal, variables for commands, removal plan, remove, a session's worktrees), `worktrees.ts` (naming, create, ensure, facts, remove; never deletes outside `<data folder>/worktrees`), `git.ts` (the git runner, `probeRepo`, `samePath`), `mask.ts` (`Masker`), `lock.ts` (one change at a time), `errors.ts` |
| Database | Migration 5: `environment_variables` (name and secret name only) and `worktrees` (one row per session and folder); both cascade with the environment |
| Main | `main/partition-cleanup.ts` (find, delete or defer the partition folder), `BrowserPanes.forget` (and no pane again for a removed environment in that run) |
| Renderer | `frame/Environments.tsx` (`EnvironmentsPage`, `EnvironmentEditor`, the removal and worktree questions); the composer's environment `Picker` in `frame/Session.tsx`; `Frame.tsx` pages `environments` and `environment` |

## Git and GitHub (P12)

```
window (Git tab, PR card, sign-in, home) ──session.op git.* / github.*──▶ main ──▶ core/server.ts ──▶ git/service.ts
model's git tools (packages/tools/git-tools.ts, kind "git") ──ToolServices.git──────────────────────┘     │
                                                                git/repo.ts ── environments/git.ts (P11 runner)
                                                                git/github.ts ── fetch to GitHub (device flow, REST)
                                                                              └─ secret store: github:token
```

| Where | What |
|---|---|
| Protocol | `git.ts`: `GitTarget` (a session or an environment), `GitStatus`, `GitFile`, `GitCommit`, `GitHubAccount` (login only, never the token), device-flow start/poll, `PullRequest`/`PullRequestView`/`PullRequestDraft`, and the 16 `git.*`/`github.*` session ops; `Channel.openExternal` (GitHub's origin only, main checks) |
| Tools | `git-tools.ts`: `git_status`, `git_diff`, `git_log`, `git_stage`, `git_unstage`, `git_commit`, `git_branch`, `git_push`, `github_pr_view`, `github_pr_open`, `github_pr_update`, all calling `ToolServices.git`; `permission.ts`: the `git` kind's mode table (`GIT_EFFECT`), the forced push as D-P12-01's case; `destructive.ts`: `category` `wipe`/`ask` and each entry's `consequence` |
| Core | `git/repo.ts` (`GitRepo`: status, diff, log, stage, unstage, commit, branch, push, base and commits of a branch; every output masked), `git/github.ts` (`GitHubService`: device flow, the token in secure storage, the REST calls, check runs), `git/service.ts` (`GitService`: the folder of a target, the window's ops, the model's `GitHost`, the PR draft by the session's model, `pushEnvFor`) |
| Main | `github-link.ts` (which addresses may open in the system browser) |
| Renderer | `frame/Git.tsx`: the Git tab, file groups with diffs, the commit box, the branch picker and new-branch dialog, the PR card and its dialog (the model's draft), the sign-in dialog, the Settings row, the home page's git line |
| Tests | `tests/e2e/github-standin.ts` (the recorded GitHub stand-in on 7312, shared by the core net test and the e2e), `packages/core/src/git/git.net.test.ts`, `tests/e2e/p12.spec.ts` |

## Skills and the architecture gate (P13)

| Where | What |
|---|---|
| `packages/core/skills/` | The bundled, approved skills (shipped to `<resources>/skills` by electron-builder's `extraResources`); `architecture-first/questions.json` is the questionnaire, a data file |
| `packages/core/src/skills/` | `skill-md.ts` (the open format, byte for byte), `service.ts` (bundled + installed, on/off in `skills.state`, install through a staging folder, `host()` for `load_skill`), `select.ts` (one skill for a lower tier, the list for a strong one), `ops.ts` (the window's ops) |
| `packages/core/src/architecture/` | `detect.ts` (new, empty project: conservative), `service.ts` (the gate's steps, each written to the log; `docs/DECISIONS.md`; the record per environment in `architecture.<environmentId>`) |
| `packages/tools/src/skill-tool.ts` | `load_skill` (a `loop` tool, origin `skill`), `skillHeader` (skill content, its source, what it cannot do) |
| `Agent` | `skills` (the slow layer gets the one skill or the list; `skill.loaded`), `architecture.blocked` (checked before the permission gate for write-like calls), `recordArchitecture` (only `architecture.*` events), the verify loop's signature and no-progress stop, `#autoShot` |
| Renderer | `frame/Skills.tsx` (page, install dialog with warning, remove), `frame/Architecture.tsx` (session card, the steps' dialog, home line), timeline notices `skill` and `architecture`, the card's `stuck` block and "taken by Cairn Code" |

## Orchestration (P14)

- `packages/core/src/session/orchestra.ts`: the two tools' definitions (`split_task`, `spawn_worker`; the loop answers
  both itself), the worker-model and second-model rules, the forecast (`forecastOffer`, its stated assumptions in
  `FORECAST`), the worker's first message, the claim reader, cost by model. No I/O.
- `Agent` (`session/agent.ts`): `#split` (the offer, then the question or the automatic choice), `#choose` (the
  standing permission, or the model switch for one cheaper model), `#spawn` (where the part belongs, standing or asked,
  a child session through `run(…, child)`, the leader's Stop passed on), `#judge` (the worker's card, or the checks
  run in its session), `#workersGate` (the whole task is not done while a worker's checks fail), `#orchestraResult`,
  `revokeStanding`. The orchestra's tools are hidden from the request unless the leader may orchestrate.
- `SessionView.orchestra` is the task's offer, choice, permission and workers, rebuilt from the log; it ends with the
  person's next message. A worker's view has `parentSessionId`; the sessions table has `parent_session_id` and `brief`
  since P3.
- A worker runs inside its leader's run: its events go out on the leader's stream with their own `sessionId` (the
  window routes by it), its questions are answered by the usual `answer` action on the worker's id, and the server's
  cancel finds a worker through the agent that runs it.
- Ops: `orchestra.revoke`; `prefs`/`prefs.set` carry `orchestra` (`ask` | `auto` | `never`). The window:
  `frame/Orchestra.tsx` (the offer, a worker's step, the banner, the result, the line back to the leader, the setting).

## Staying alive (P14b)

- **`@cairn/providers`**: `classifyFailure` (path closed, refused here, sign-in, busy, negative); the transport's
  `interrupt` signal (a network change drops the connection at once, code `network_changed`); the runner sends a call
  dropped so again at once, outside its retry budget. The fake gains `cut()`, `restore()`, `blockedHere` and `setKeys`.
- **`packages/core/src/connectivity.ts`**: `Connectivity`, one per core process: the OS signals from main, the
  network-generation signal handed to every call, the two measurements (internet; each provider from here), the waits
  (`waitUntil`: connection, provider_refused, sign_in) with backoff on an injectable `Clock`, and the status pushed to
  main (`connectivity.status`). `notices.ts` builds the four-part words.
- **The loop** (`Agent.#modelStep` → `#waitForPath`): a failed call whose class is waitable writes
  `message.model.abandoned` (`connection`) and `connection.waiting`, waits, writes `connection.resumed`, and lets the
  loop rebuild and send the same request. A failed command's result carries `#networkNote` when its output shows a
  network error.
- **Main**: `network-watch.ts` (`net.isOnline()` and the interface addresses every 3 s, powerMonitor suspend/resume,
  `app.emit("cairn-network", kind)` for tests) → `net.signal`; `keep-awake.ts` (powerSaveBlocker while a run is in
  flight on mains); the supervisor relays `connectivity.status` to the windows and resumes, after a core restart, the
  sessions that were waiting for the connection.
- **Window**: `ConnectionRow` beside "Core running", `WaitingBanner` above the composer (with the key re-entry),
  `NoticeParts` (the four parts, everywhere a notice carries them), the pauses line on the proof card and the
  orchestrated result, `KeepAwakeToggle` in the composer.
- **Events added**: `connection.waiting` (reason, account, provider, failure, notice), `connection.resumed` (reason,
  waitedMs, checks, how); `error.notice`; `proof.card.pauses` and `orchestra.result.pauses`; the abandoned reason
  `connection`. **Messages added**: `net.signal`, `providers.key.set` (main → core), `connectivity.status` (core → main);
  channels `connection*`, `providersSetKey`, `power*`.

## UpFork inside Cairn (P9)

```
window: MCP servers page (frame/Mcp.tsx), the session's knowledge rows (frame/Knowledge.tsx), the waiting banner
   │ session.op upfork.* / knowledge.* / lesson.* / mcp.*            ▲ events (lesson.applied, knowledge.*, lesson.*)
   ▼                                                                  │
main ── openExternal (UpFork's or GitHub's pages only) ── cairn://auth/callback → upfork.signin.callback
   ▼
core/server.ts ── upfork(dir): UpForkService ─┬─ UpForkHttp (the providers' transport: proxy, timeouts, interrupt)
                                              ├─ RemoteConfig (/api/cairn/v1/config, cached, bundled fallback, locks)
                                              ├─ UpForkAuth (PKCE, loopback/cairn://, secret store upfork:tokens)
                                              ├─ McpHub (@modelcontextprotocol/client: UpFork + added servers, levels)
                                              └─ KnowledgeEngine (preflight, search_lessons, search_products, quota)
Agent ── knowledge: AgentKnowledge ── #knowledgeAtStart (before a task's first model step), #knowledgeOnError (a failed
         command or check), #draftIfSolved (a later pass), MCP tools in the ToolRegistry's dynamic list (strong only)
PermissionEngine ── mcpDecision (the level, before rules and mode); the agent's lesson-command guard
```

| Where | What |
|---|---|
| Protocol | `upfork.ts`: `UpForkAccount` (never a token), `KnowledgeView`, `LessonHit` with `TrustWord`, `ProductHit`, `QuotaView`, `McpLevel`, `McpLock`, `McpToolView`, `McpServerView`, `LessonDraftFields`, the 17 ops; events `lesson.applied` (title, rule, trust, page, callId), `lesson.rated` (sent, words), `knowledge.checked`, `knowledge.products`, `lesson.drafted`, `lesson.sent`; `guard.refused` guard `mcp_blocked` |
| Tools | `tool.ts`: kind `mcp`, `McpToolMeta`, a tool's own `inputSchema`, `ToolRegistry`'s `dynamic` tools; `permission.ts`: `mcpDecision`; `destructive.ts`: `setServerDestructiveRules` (only adds) |
| Core | `upfork/http.ts`, `config.ts`, `auth.ts`, `mcp.ts`, `knowledge.ts`, `service.ts`; `session/view.ts`: lessons as data notes, the searched errors, the unsolved ones, drafts; `session/agent.ts`: the three knowledge points, the lesson-command guard, `recordKnowledge`, `knowledgeContext` |
| Main | `upfork-link.ts` (UpFork's origin, `cairn://` link from a second instance or `open-url`); the scheme registered only when a sign-in needs it |
| Renderer | `frame/Mcp.tsx` (the page, `UpForkSignIn`), `frame/Knowledge.tsx` (lesson, state, products and draft rows; the trust words), the "Knowledge off" mark in the header, the waiting banner's UpFork sign-in |
| Tests | `tests/e2e/upfork-fake.ts` (7312), `tests/e2e/mcp-fake.ts` (7311, the official server SDK), `tests/upfork/local-upfork.mjs` (a local UpFork API: members, consent, lessons, its own tables), `packages/core/src/upfork/p9-upfork.net.test.ts`, `p9-local-api.net.test.ts` (`pnpm test:upfork`), `upfork.test.ts`, `apps/desktop/src/main/upfork-link.test.ts`, `tests/e2e/p9.spec.ts` |

## M1 — the memory service

```
MemoryService (core/memory/service.ts, one per data directory, made on first use)
  ├─ MemoryStore (store.ts): memories (body AES-256-GCM, master key), memory_terms / memory_links (48-bit HMACs,
  │                          index key in secrets), memory_tombstones, memory_events (skips, consolidations)
  ├─ fileWindow (filing.ts): the events since the last memory.filed → candidates (twelve signals, by code)
  └─ text.ts: words normalised the same way for filing and search (English and Persian), paths, packages, commands
Agent ── memory: AgentMemory ── #memoryCard (before a session's first model call: memory.recalled card),
         #memoryAtStart (a task's start: memory.recalled task), #request (the card into the slow layer, recalled notes
         rendered from the store), recall/remember tools (strong only), the memory-command guard, #fileMemory (after
         turn.ended: memory.filed)
```

| Where | What |
|---|---|
| Protocol | `memory.ts`: `MemoryLayer`, `MemoryType`, `MemoryOrigin`, `MemoryState`, `MemoryLink`, `MemoryView`, `MemoryOverview`, `MemoryFilter`, the 7 ops; events `memory.recalled`, `memory.filed`; `permission.answered.words` |
| Db | migration 6 (`memories`, `memory_terms`, `memory_links`, `memory_tombstones`, `memory_events`) |
| Tools | `memory-tool.ts` (`recall`, `remember`, kind `loop`, origin `memory`), `ToolServices.memory` (`MemoryHost`), `ToolOutcome.memoryRecalled` |
| Core | `memory/service.ts`, `store.ts`, `filing.ts`, `text.ts`, `ops.ts`; `session/view.ts` (`memoryCard`, `memoryShown`, `memoryTurns`, notes that carry memory ids); `context/manager.ts` (`buildMessages` renders those notes from the store); `server.ts` (`memory(dir)`, the idle timer, `memoryOp`) |
| Renderer | `frame/Memory.tsx` (the page, `MemoryRowView`), the "Memory off" mark, the sidebar entry and the palette action; `lib/timeline.ts` `MemoryRow`, `memoryOff` |
| Tests | `packages/core/src/memory/m1-memory.net.test.ts` (10 proofs), `filing.test.ts` (4), `tests/e2e/m1.spec.ts` |

Clean places left for item 24 (not built): a project map and a symbol index would be new link kinds (`symbol`, `area`)
in `memory_links` and a `type` of their own, filled by a pass of their own; "what changed since last time" can be read
from the history layer's task memories (their files) plus git, at a task's start beside `#memoryAtStart`.

