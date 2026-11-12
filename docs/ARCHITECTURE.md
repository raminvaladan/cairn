# Cairn — architecture

First written in P0 (2026-11-12) from brief §3. Later phases change this file when they change the shape; the
brief (`docs/BRIEF.md`) stays the source of what, this file is the source of how.

## 1. Package map (brief §3.1)

A pnpm workspace. The packages are fixed; a phase may add internal folders, not top-level packages, without a line in
`docs/DECISIONS.md`. All are `private: true` and named `@cairn/<name>` (D-P0-04).

| Package | Name | Holds | May import (workspace) | May import Electron | May import Node |
|---|---|---|---|---|---|
| `packages/protocol` | `@cairn/protocol` | Zod schemas and types only: internal message format, session events, IPC messages, tool I/O, model passport. No logic | — | no | **no** (the renderer loads it) |
| `packages/db` | `@cairn/db` | SQLite access, migrations, repositories, JSONL export, backup store index | protocol | no | yes |
| `packages/providers` | `@cairn/providers` | OpenAI-compatible and Anthropic adapters, discovery, catalog, cost, scripted fake provider | protocol | no | yes |
| `packages/tools` | `@cairn/tools` | Every model tool, the three guards, the permission engine | protocol | no | yes |
| `packages/core` | `@cairn/core` | Agent loop, context manager, verification, knowledge engine, orchestration | protocol, db, providers, tools | **no** | yes |
| `apps/cli` | `@cairn/cli` | `cairn run`: one task, one session, exit code | core | no | yes |
| `apps/desktop` main + preload | `@cairn/desktop` | Electron main, preload bridge | protocol (core **only as a spawned process**) | yes | yes |
| `apps/desktop/src/renderer` | (same package) | React UI | protocol | no | **no** |
| `services/gateway` | `@cairn/gateway` | Model gateway (§9). Runs on UpFork's server, never shipped in the app | protocol | no | yes |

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
everything on screen is a projection of the log. P3 builds the store, P5 writes most events; this catalogue is a
draft that P3 turns into Zod schemas in `packages/protocol` and changes here when it does.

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
| `turn.started` | The loop begins a turn | `trigger` (`user`, `check_failed`, `resume`, `worker_result`) |
| `turn.ended` | The model stops, the user stops it, or a limit is hit | `reason` (`stop`, `cancelled`, `step_ceiling`, `loop_detected`, `error`), `steps` |
| `message.user` | User sends a message | `text`, `attachments[]` (references, never file contents), `lang` |
| `message.model.delta` | Model text arrives, **coalesced** (not per token) | `text`, `modelId` |
| `message.model.completed` | A model message ends | `messageId`, `modelId`, `stopReason` |
| `thinking.delta` | Thinking text arrives, coalesced | `text`, `modelId`, `redacted` (bool) |
| `tool.call.requested` | The model asks for a tool | `callId`, `tool`, `input` (secrets redacted), `modelId` |
| `permission.asked` | The gate needs the user | `callId`, `sentence` (plain), `detail` (command or diff), `risk` (`low`, `medium`, `high`), `mode` |
| `permission.answered` | User or rule answers | `callId`, `decision` (`allow`, `deny`), `by` (`user`, `rule`, `mode`), `ruleId?`, `remember` |
| `guard.refused` | A guard of §5.6 refuses | `callId`, `guard` (`confinement`, `destructive`), `reason` |
| `tool.started` | The tool begins running | `callId`, `pid?` |
| `tool.output.delta` | Command output, coalesced | `callId`, `stream` (`stdout`, `stderr`), `text`, `truncated` |
| `tool.result` | The tool finishes | `callId`, `ok`, `output` (capped), `outputRef?` (stored full output), `exitCode?`, `durationMs` |
| `file.backup.taken` | Before every write | `path`, `hash` (content address), `bytes`, `existed` (bool) |
| `file.changed` | After a write | `path`, `beforeHash`, `afterHash`, `added`, `removed` |
| `check.started` | A detected check begins | `checkId`, `kind` (`typecheck`, `lint`, `test`, `build`), `command` |
| `check.result` | A check finishes | `checkId`, `ok`, `exitCode`, `counts` (`passed`, `failed`, `skipped`), `durationMs`, `outputRef` |
| `tasklist.changed` | The task-list tool updates the list | `items[]` (`id`, `text`, `state`), `inProgressId` |
| `context.compacted` | The context manager summarises or drops items | `dropped[]`, `summarised[]`, `tokensBefore`, `tokensAfter` |
| `context.item.pinned` / `.unpinned` / `.dropped` | User or model touches a chip | `itemId`, `by` |
| `model.switched` | Model changes mid-session | `from`, `to`, `by` (`user`, `auto`, `fallback`), `reason` |
| `usage.recorded` | After each model request | `requestId`, `modelId`, `tokensIn`, `tokensOut`, `tokensCached`, `cost`, `currency`, `estimated` (bool) |
| `lesson.applied` | The knowledge engine puts a lesson in context | `lessonNumber`, `trigger` (`preflight`, `error`), `stepId` |
| `lesson.rated` | User says helped or did not | `lessonNumber`, `helped` (bool) |
| `skill.loaded` | A skill enters context | `skillId`, `version`, `source` |
| `worker.spawned` / `worker.reported` | Orchestration (P14) | `childSessionId`, `brief` / `childSessionId`, `claimed`, `verified` |
| `rewind.applied` | User returns to an earlier step | `toSeq`, `restored[]` (paths and hashes) |
| `proof.card` | A task finishes | `files[]`, `checks[]` (with real results or `not_run`), `build`, `screenshotRef?` |
| `error` | Anything fails | `where` (`provider`, `tool`, `core`, `db`), `code`, `message` (redacted), `retryable` |

Rules: payloads never hold a secret (P4 and P6 plant marker keys and search the log for them); file contents are not
stored, only hashes into the backup store (brief §3.5); deltas are coalesced before they are written, so a long reply
is tens of rows, not thousands.

## 5. Local data (brief §3.5)

SQLite, one file in the app's data directory, numbered migrations from the first table. The table list is in
`PLAN.md` under P3; the driver is chosen there (`docs/STACK.md` §SQLite). Backups live outside SQLite in a
content-addressed folder, `backups/<first two hex>/<sha256>`.

## 6. Known gaps in the enforcement (P0)

- A dynamic `import()` or `require()` whose argument is **not a string literal** cannot be checked by lint. Rare in
  this code base; P18's audit greps for them.
- Lint proves source imports. A runtime check that the packaged renderer cannot reach Node is P1's proof.
