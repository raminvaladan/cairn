# Cairn — plan

Living checklist of every tool, screen, table, guard and proof named in `docs/BRIEF.md`, grouped by the phase of
brief §12 that builds it. Tick an item only when it is truly done and proven on the final code of its phase. An item
moved to another phase is struck through here and added there, with a line in `docs/DECISIONS.md`.

## P0 — Plan

- [x] `docs/BRIEF.md`: unchanged copy of the brief
- [x] `git init` on `main`, no remote
- [x] `docs/STACK.md`: every package pinned from `npm view`, peers, licence, date; SQLite candidates and their tests
- [x] `docs/ARCHITECTURE.md`: package map and import rules, process diagram, IPC rule, event catalogue draft
- [x] `docs/THREAT-MODEL.md`: assets, actors, entry points, §5.6/§5.8/§5.9/§9.2 defences mapped to phase and test, residual risks
- [x] `PLAN.md` (this file), `docs/DECISIONS.md`, `docs/PROGRESS.md`, `docs/LESSONS.md`
- [x] Root `package.json`, `pnpm-workspace.yaml`, `.gitignore`, `.editorconfig`, `.gitattributes`, `tsconfig.base.json` (strict, `noUncheckedIndexedAccess`), ESLint flat config
- [x] One empty folder with a `package.json` per §3.1 package (8)
- [x] Scripts `typecheck`, `lint`, `test`, `build` pass on the scaffold
- [x] Lint: `packages/**` may not import Electron
- [x] Lint: renderer may not import Node built-ins or `packages/core`
- [x] Lint: the rest of the §3.1 "may import" table, and `import()`/`require()` with literal sources
- [x] Proof: a wrong import in each guarded place fails `pnpm lint` with the rule name; removing it passes

## P1 — Shell

- [x] Electron app: sandboxed, context-isolated renderer, no Node integration
- [x] Strict content security policy
- [x] Navigation and new windows locked
- [x] Typed preload bridge (`window.cairn`), no raw `ipcRenderer`
- [x] Core started as a utility process by main
- [x] Same core entry run by `apps/cli` under plain Node
- [x] Versioned Zod protocol in `packages/protocol`; round-trip ping across renderer, main, core
- [x] Invalid IPC message rejected and logged, never coerced
- [x] Stream batching across to the renderer (§3.3): P7 `StreamBatcher` and its desktop-main tests
- [x] Structured local logging with secret redaction
- [x] Core crash and restart without closing the window
- [x] Packaging: installer and portable build from one script; signing switched on by one config value
- [x] `node:sqlite` probe in the packaged app's utility process (STACK §SQLite)
- [x] Lint: protocol stays runtime-neutral once it has files (confirmed: `packages/protocol/src/index.ts` lints clean; Node imports there are refused)
- [x] Proof: packaged app installs without admin rights, launches, pings core, survives core kill
- [x] Proof: renderer attempt to reach Node or navigate away fails in a test
- [x] Proof: installer size and idle memory of the bare shell measured; baseline of §7.4 written down

## P2 — Design system

- [x] UpFork tokens, type and components brought in (read-only from `irinlayer/frontend`)
- [x] Light and dark themes, every component in both
- [x] Frame of §6.1 with mock data: left sidebar, centre session, right panel tabs (Changes, Browser, Context, Tasks, Output, Proof), composer with environment, model and mode pickers and context meter
- [x] Command palette shell
- [x] Primitives: virtualised transcript, collapsible step row, chips, themed menus, themed dialogs, toasts, diff block
- [x] Persian content renderer of §6.6: per-block direction, isolated inline code and Latin, LTR code blocks, mirrored tables and lists, Vazirmatn bundled, `ي`/`ك` shown as `ی`/`ک` in display only
- [x] Test page: mixed Persian, Latin, inline code, lists, tables, code blocks
- [x] Component gallery window
- [x] Fonts bundled, nothing fetched at runtime (§7.1)
- [x] Proof: gallery and frame screenshots at three window sizes, both themes, opened and checked
- [x] Proof: keyboard walk of the frame
- [x] Proof: contrast check (AA)
- [x] Proof: 5,000-row transcript scroll measured

## P2b — Name, logo and theme (Ramin's decisions of 2026-11-12)

- [x] Display name "Cairn Code" in titles, wordmark, installer, shortcuts, uninstall entry; app id, packages and `cairn` kept
- [x] Executable name and data folder decided and recorded (D-P2b-02); the earlier data folder is moved, not orphaned
- [x] The mark redrawn as one SVG from Ramin's artwork, difference measured and looked at
- [x] Windows icon 16–256 px from the SVG, wired into exe, installer and shortcuts; small sizes hinted and looked at
- [x] Wordmark in the top bar and the gallery header, no added height, clear of the caption buttons at the minimum size
- [x] Source artwork kept in `assets/brand/source/` with a note; derived files generated
- [x] Eight motions of the mark (D-P2b-10: every waiting or state moment listed, shared where the meaning is the same) in SVG and CSS; one component; reduced motion still; paused when unseen; gallery section
- [x] Theme choice System / Light / Dark in settings, stored by the core, applied before the first paint, live in every window
- [x] The scrim dims the top bar too, with the caption buttons' backdrop dimmed in step
- [x] Proof: screenshots in `artifacts/p2b/`; e2e for restart, first paint, display name, reduced motion; contrast tests

## P3 — Data

- [x] SQLite driver chosen by the STACK §SQLite tests; decision recorded (`node:sqlite`, D-P3-01; measurements in STACK §SQLite)
- [x] Numbered migrations from the first table (`migrate.ts`, `migrations.ts`; `user_version` cursor + `_migrations` log)
- [x] Table: environments (with `runs_in`)
- [x] Table: environment folders (with worktree flag)
- [x] Table: sessions (with `parent_session_id`, `brief`, `result`)
- [x] Table: events (append-only, `(session_id, seq)` unique)
- [x] Table: tool calls
- [x] Table: backups
- [x] Table: checks and proofs (`checks` and `proofs`)
- [x] Table: task lists
- [x] Table: models and provider accounts (no secrets)
- [x] Table: usage (tokens in, out, cached, cost, model, per request)
- [x] Table: lessons applied (lesson, session, step, helped)
- [x] Table: ratings
- [x] Table: permission rules
- [x] Table: settings
- [x] Each model-written message records its model (`modelId` in `message.model.*`, `thinking.delta`, `usage.recorded` payloads)
- [x] Append-only event store with ordering and integrity guarantees (`event-store.ts`: gap-free `seq`, per-row checksum, `verifyIntegrity`)
- [x] Repositories (`repositories.ts`, one per domain table; `event-store.ts` owns `events`)
- [x] Secure-storage service for secrets (`secrets.ts`: `Encryptor` port, keyfile AES-256-GCM fallback; `safeStorage` injected by main in a later phase)
- [x] Settings service (`settings.ts`)
- [x] JSONL export (one command) (`export.ts`: lossless event JSONL + import; chat projection)
- [x] Content-addressed backup store (`backups.ts`: `backups/<first two hex>/<sha256>`, atomic writes, dedup)
- [x] Proof: migration from an empty file and from each earlier migration (`store.test.ts` "migrations": schema from v1→v2 equals from empty)
- [x] Proof: kill at a random point during 10,000 event writes, repeated: no corrupt database, no torn event (`pnpm test:kill`; NORMAL 25/25, FULL 10/10)
- [x] Proof: export round-trips (`store.test.ts` "JSONL export / import": export → import → export byte-identical)
- [x] Proof: no secret can be written to a table (`services.test.ts` plants a marker key, finds it in no table; repo guard refuses secret-shaped values)

## P4 — Providers

- [x] Internal format: messages, tool definitions, tool calls, tool results, thinking, images, usage (`@cairn/protocol` model.ts)
- [x] OpenAI-compatible adapter: streaming, tools, usage (docs read and dated 2026-11-12, STACK)
- [x] Anthropic adapter: streaming, tools, thinking, cache control, usage (docs read and dated 2026-11-12, STACK)
- [x] Timeouts, bounded retries with backoff and jitter, resume path (prefill or restart, by passport)
- [x] Network settings: system proxy, manual HTTP(S) and SOCKS5 proxy, custom base address per account — HTTP proxy tunnels http and https with CONNECT; TLS to the proxy itself and proxy logins are a known gap (D-P4-05); no settings screen yet
- [x] "Test connection" with plain-word failures (DNS, refused, TLS, 401, 403 by region, 429, timeout)
- [x] Adding a key: validate, discover models, show tier and price, tick to add, recommend all — the messages and data are done (tier, price, catalog match, recommendation reach the window); the add-a-key dialog itself stays the P2 shell until wired
- [x] Keys to secure storage; travel only to that provider
- [x] Model passport schema and catalog with bundled snapshot (labelled example entries; defaults are Ramin's)
- [x] Capability probe for unknown models
- [x] Cost accounting per request (usage table + `usage.recorded`; totals per session, per model, per period)
- [x] Cache-friendly context layout (stable prefix, slow parts, conversation)
- [x] Scripted fake provider
- [x] Proof: contract suite for both adapters on fixtures: plain text, streamed text, one tool call, parallel tool calls, invalid tool JSON, refusal, mid-stream disconnect, rate limit, quota exhausted, invalid key, context too long, empty response
- [x] Proof: throttled and dropped-connection runs recover
- [x] Proof: planted marker key appears in no log, table or IPC message

## P5 — Core loop

- [x] Agent loop of §5.1 (assemble, call, gate, run, record, repeat). The verify step (§5.7) is P8's; the loop has its place (after a result) but no checks yet
- [x] Immediate cancellation leaving a consistent log
- [x] Layered system prompt; policy part drafted for Ramin (§2.5)
- [x] Context manager: budget from passport, summarise, drop stale results, trim large output with read-more, pinning
- [x] Loop detection (repeated identical calls, edits that undo each other) with plain explanation
- [x] Step ceilings by tier
- [x] Resume after a crash from the event log
- [x] Origin marking of tool output in context (U1)
- [x] Tool: `task_list` (exactly one in progress; re-injected for lower tiers)
- [x] Tool: `ask_user` (Q1: the card shape, the gates, going on)
- [x] `cairn run` headless with exit codes
- [x] Persian system-prompt paragraph when the user writes Persian; internal work stays English (§6.6)
- [x] Proof: scripted sessions replay identically
- [x] Proof: session killed mid-tool-call resumes correctly
- [x] Proof: scripted looping model is stopped
- [x] Proof: long scripted session stays inside a small budget with pinned items kept

## P6 — Tools and guards

- [x] Tool: `read_file`
- [x] Tool: `list_dir`
- [x] Tool: `glob`
- [x] Tool: `grep` (ripgrep)
- [x] Tool: `edit_file` (exact replacement, fails loudly on non-unique match)
- [x] Tool: `write_file`
- [x] Tool: `run_command` (timeout, background, output capped and stored, process tree kill)
- [x] Tool: `fetch_url` (page text to the model)
- [x] Tool descriptions written for the weakest tier; shell named; part of cached prefix; filtered for small models
- [x] Guard G1: folder confinement
- [x] Guard G2: backup before every write
- [x] Guard G3: destructive command list
- [x] Permission engine; modes Manual, Accept edits, Plan, Bypass, Auto
- [x] Bypass entry shows what is switched off (built in P7: the Bypass dialog lists what is off and what stays on)
- [x] Rules stored per environment
- [x] Permission question: one plain sentence, exact command or diff, risk colour
- [x] Credentials-file check before sending to a provider (U3)
- [x] Shell detected and told to the model
- [x] Proof: path-escape suite (`..`, symlinks, junctions, UNC, ADS, 8.3, case) plus fuzzing: zero escapes
- [x] Proof: every write has a backup; rewind restores bytes exactly
- [x] Proof: destructive list refuses its cases in all five modes
- [x] Proof: each mode asks exactly when §5.5 says

## P7 — The session, live

- [x] Real core behind the P2 frame
- [x] Streaming transcript as a timeline (principle 4), collapsible step rows with state and duration
- [x] Tool rows
- [x] Permission questions in plain language
- [x] Task list under the latest message (§6.3)
- [x] Composer
- [x] Mode picker: the five modes; entering Bypass says what is switched off and what stays on
- [x] Model picker (§6.4): Auto first, Mine group live; Cairn and Community present but empty; search; favourites; switch keeps conversation; auto-switch chip
- [x] Context meter with chips: share, drop, pin (principle 2)
- [x] Live speed and cost
- [x] Forecast labelled as estimate (principle 5)
- [x] Rewind to any step
- [x] Sessions sidebar with search and pinned
- [x] Opening a single folder through a default environment
- [x] Proof: packaged-app end-to-end test of a scripted session: edit, command, permission, rewind, model switch
- [x] Proof: §7.6 budgets measured (launch to usable window, 5,000-event scroll without dropped frames, idle CPU) — idle memory measured per process and attributed; over the 200 MiB budget, a split budget proposed to Ramin (D-P7-12)
- [x] Proof: screenshots checked in both themes

## P8 — Changes, checks, proof

- [x] Changes tab: diff per file
- [x] Revert per file and per hunk
- [x] Comment on a line sent back to the model
- [x] Detection of the project's checks, confirmed with the user once
- [x] Automatic verify loop feeding failures back
- [x] "Done" defined by a check before work starts
- [x] Proof card (principle 1): files, each check with real result and counts, build, screenshot; not-run shown as not run
- [x] Learning mode (principle 8)
- [x] Project home page (checks, branch, open work, recent sessions)
- [x] Queue, time remaining, notification when work ends, overnight board (principle 6)
- [x] Proof: on a TypeScript library, a Next.js app and a plain Node script, a scripted task that breaks a test is caught, fed back, fixed, and ends in a true card

## U1 — UpFork: Cairn's API (UpFork repository, `feat/next`)

- [ ] Desktop-client sign-in with PKCE
- [ ] Entitlement tables and endpoints
- [ ] Renewable-quota tables and endpoints
- [ ] Configuration endpoint of §9.1 with its tables (catalog, feature switches, safe and destructive command lists, minimum app version)
- [ ] Usage totals
- [ ] Proof: UpFork's suite plus new endpoint tests; migrations present; nothing existing changes behaviour

## P9 — UpFork inside Cairn

- [x] Sign-in through the system browser, loopback or `cairn://` with PKCE; tokens in secure storage
- [x] Sign-out revokes
- [x] Sign-in tolerant of slow and interrupted links, honours proxy, retries, plain errors (§7.8)
- [x] Works with own keys when upfork.dev is unreachable after first sign-in; background refresh never locks out
- [x] MCP client (tool names from `irinlayer/docs/mcp.md`, not assumed)
- [x] Knowledge engine: `preflight` at task start, `search_lessons` on error; compact rules for lower tiers; direct tools for strong models
- [x] Lessons are data (U5)
- [x] Provenance UI: each lesson applied as a row (why it came, its trust word, its rule), helped / did not help (principle 3)
- [ ] Provenance: which rule touched which change (not built in P9; see its Known gaps)
- [x] Feedback loop: helped confirms; solved error with no lesson becomes a draft the user can send
- [x] Install-before-writing: search UpFork products before building a component
- [x] Quota display and graceful state when spent
- [x] Remote configuration with bundled fallback (§7.1)
- [x] Proof: against a local UpFork, a scripted error with a lesson gets it and records it
- [x] Proof: with quota spent, and with UpFork unreachable, the session completes
- [x] Proof: nothing is sent to UpFork without a user action except the named calls
- [x] Proof: sign-in, then upfork.dev blocked: app opens and works with own keys (§7.8)
- [x] MCP servers page like Claude's connector page, levels enforced by the gate, UpFork's locks only stricter, one master switch "UpFork knowledge" (on by default) and a per-project switch (Ramin, 2026-11-14, item 20)
- [x] A solved error no lesson covered becomes a bare-lesson draft the person edits and sends (policy item 14, Cairn's side)
- [x] Proof against UpFork's own API on a local database (`pnpm test:upfork`)

## P9b — Cairn uses UpFork's lesson intake (U1c)

- [x] Sign-in asks for `read install lessons`; an older `articles` sign-in keeps working and is offered "Sign in again" (never signed out); a 403 `insufficient_scope` offers the same
- [x] The draft dialog's two buttons, "Send and publish" (`publish: true`) and "Draft only" (`publish: false`), with one line under them; nothing else sends a lesson (UpFork's lesson-writing tools hidden from every model)
- [x] Sent through `POST /api/cairn/v1/lessons`: one key per lesson kept until a 2xx and reused on every retry (a cut link, P14b's waiting, a restart); `source`, `appVersion`, `model`; `notPublished` shown; 409, 429 `daily_cap`, 403, 400 by the warning rule
- [x] "Sent lessons" page from the knowledge card: `GET /lessons` with state, number, `takenOffAt`; "Drop" / "Take off the site", each asked first with its consequence
- [x] The sharing deal: the question once after the first sign-in (share chosen to start with), the switch with the deal in plain words, "Unlimited while you share"; a per-project "no lessons from this project" switch
- [x] Scrubbing on this computer before the dialog opens (home paths, the project path and name, user and computer names, e-mail addresses, the app's secret scanner), listed in the dialog; run again on what is sent
- [x] `cairn.mcp_locks` from `/config` only tightens (proved on the fake and against UpFork's own API)
- [x] Proof: request log shows no lesson and no `publish: true` without the person's click, in all five modes, Bypass included, with sharing on
- [x] Proof against UpFork's own API at `0cb0a9e` (`pnpm test:upfork`): both buttons, the same key after a cut link, the kill switch, the cap, an old `articles` sign-in, the sharing switch, take-off
- [x] The first-run screen that asks the sharing question (P17's row)

## P10 — Browser pane

- [x] Pane on Electron's engine, partition per environment (B1)
- [x] No access to app internals, no app preload (B2, B3)
- [x] Permissions denied by default (B4)
- [x] Downloads asked (B5)
- [x] Model tools: open address, read page as text tree, click, type, console errors, network requests, screenshot
- [x] User sees and can use the same pane
- [x] Screenshot into the proof card
- [x] Proof: scripted session starts a sample app, opens it, reads a console error, fixes it, attaches a screenshot
- [x] Proof: isolation tests (bridge, files, cookies unreachable; permissions denied)

## P11 — Environments and worktrees

- [x] Environments: create, edit, pick, search (name, runs in, folders, variables)
- [x] Variables through secure storage
- [x] Worktree tick per folder: creation, naming, reuse, clean-up
- [x] Guards scoped to the environment's folders
- [x] Proof: two sessions on two worktrees of one repository edit the same file independently
- [x] Proof: removing an environment leaves no orphan worktree
- [x] Proof: variables never in a log or the database in clear

## P12 — Git and GitHub

- [x] Status, diff, stage, commit, branch, push from the app
- [x] Same as model tools behind the permission gate
- [x] GitHub sign-in by device flow, token in secure storage
- [x] Open, view and update a pull request
- [x] Branch and PR state on the project home
- [x] Push and open PR always ask except in Bypass
- [x] Rewritten-history push always asked, with its consequences, in every mode (G3, changed by Ramin 2026-11-13, D-P12-01; was "refused")
- [x] Refused list changed (D-P12-01): only wiping a disk or a root refused in every mode; the other entries asked in every mode, never covered by a rule
- [x] Proof: local bare remote and recorded GitHub API: commit, push, PR end to end; rewritten-history push asked in all five modes, "no" leaves the remote unchanged
- [x] Proof: the GitHub token only in secure storage and the Authorization header

## P13 — Skills

- [x] `SKILL.md` loader (open format)
- [x] Bundled approved skills
- [x] Manual install with a clear warning
- [x] Selection by tier: one matching skill for lower tiers, list for strong models
- [x] Skills page: installed, where from, on/off, remove
- [x] Proof: an existing public-format skill loads unchanged
- [x] Proof: lower-tier scripted session receives exactly one matching skill
- [x] Proof: installed skill cannot widen permissions (U6)
- [x] Architecture gate (Ramin, 2026-11-13, D-P13-02): writes closed in a new, empty project until decided or skipped; questionnaire from a data file; at least three options; challenge pass; docs/DECISIONS.md; home page
- [x] Verify loop without a ceiling (Ramin, 2026-11-13, D-P13-05): stops on no progress, quota, or Stop, and says where it is stuck
- [x] Learning mode on by default (Ramin, 2026-11-13, D-P13-06)
- [x] Proof card's screenshot taken by the app (Ramin, 2026-11-13, D-P13-07)
- [x] Proof: the gate end to end in the packaged app; the loop's five-round, no-progress, quota and Stop cases

## M1 — Memory service (Ramin's policy item 10; part 7, sync and other apps, cancelled)

- [x] Three layers in typed places: person, project, history; type, source, dates, links, strength; one service in the core; the app's own database, migration 6
- [x] Written by code at the end of each task from the log (twelve signals); corrections first; a decision with its reason; a command that failed then worked; a lesson rated; a model's proposal only through the same step
- [x] Read at two levels: the card in the cache-friendly layer with its ceiling from the passport; recall at a task's start (words and files) and the `recall` tool for a strong model
- [x] Three local indexes (words, links, time and type); no embedding service, no network
- [x] The Memory page: source and date, edit, delete, filter by layer, kind and project, search; forget a project, forget everything, each asked first
- [x] In the timeline: "N memories were used", opening to which and why; what was filed
- [x] Not going stale: dates; a missing file or script marks it stale; newer beats older (archived, not deleted); strengthened when held, weakened when corrected anyway; consolidation when idle, never during a task, listed on the page
- [x] Security: on the device, encrypted per memory with the master key, a blind index; no secret (scanner first, skipped and said); data never an instruction; a command in one asked in every mode; nothing from a file or page into the person layer
- [x] The master switch and a per-project switch; "Memory off" in the session
- [x] Proof: a correction in project A is on the card in project B; a decision recalled in A, never in B
- [x] Proof: nothing from a file's or page's text into the person layer
- [x] Proof: a made-up `sk-ant-` key is not stored
- [x] Proof: a memory's command asked in Bypass; no memory changes a mode or a rule
- [x] Proof: a deleted memory never comes back (consolidation, history, later card)
- [x] Proof: a stale memory is not used and is marked; newer beats older
- [x] Proof: switches off: nothing read, nothing written
- [x] Proof: recall at 10,000 memories, timed over 25 queries
- [x] Proof: the card's ceiling at each tier with the scripted fake
- [x] e2e: the Memory page (edit, delete, forget a project), "N memories were used", the switches; screenshots in both themes
- [x] Later (item 24): the project map, the symbol index, "what changed since last time": built in M2

### Memory continuity retrieval — Phase 2

- [ ] Rebuildable keyed HMAC passage, revision and adjacent-phrase indexes; no plaintext private-content index; idle/chunked rebuild rather than first-query rebuild
- [ ] One scoped retrieval service for normal request context and tools; validate project, eligibility, effective time and current revision before ranking
- [ ] Bounded exact/lexical/related search snippets with original source UTF-16 offsets; range-paged open with source/access recheck
- [ ] Current/as-of history selection and effective source excerpts for the next eligible work step; structurally labelled as data
- [ ] Real in-process MCP `tools/list`/`tools/call`; provider safe-name bridge for `memory_search`, `memory_open`, `work_get_state`, independent of external MCP policy
- [ ] Proof: English and Persian variants, wrong-topic labels, common-term ordered-phrase million fixture, semantic-only related hit, duplicates/superseded/suggestion/project-restricted cases
- [ ] Proof: memory disabled, source deletion/index cascade, projection/index consistency, worker and resumed request tool exposure, all eligible tiers
- [ ] Measure million-fixture setup separately from local retrieval/provider; record exact retrieval p95 and limits
- [ ] Focused gates, typecheck, lint, build and final whole Vitest; record exit logs and Phase 2 handover

## M2 — Knowing the project (Ramin's policy item 24)

- [x] The project map by code, refreshed only when the structure changes (file list and manifests): folders, entry points, package manager and scripts, frameworks with versions, tests, generated or ignored; in a marked data block at a task's start, sized by the passport (a lower tier gets the short form)
- [x] The symbol index (TypeScript and JavaScript, the compiler API in a worker thread): definitions and uses, incremental by fingerprint; `find_definition`, `find_uses`, `file_outline`; other languages: no outline, said so
- [x] Lasting project notes as M1 memories of their own types; the model proposes with `remember` (`note: true`), the person approves or drops; editable on the Memory page
- [x] "What changed since last time" from git and the last session's snapshot (commits, authors, files most touched, uncommitted, the last task's files changed since); nothing when nothing changed; without git from the files' times
- [x] Layered reading: `read_file` by symbol; a lower tier's first whole read of a big file is its outline and its first lines; never a silent cut
- [x] Stored summaries of big files, by code from the outline, keyed by fingerprint
- [x] Fact sheets for CSV, JSON and Excel workbooks (no dependency)
- [x] The Project knowledge page (map, index state, notes with approve and drop, add, rebuild, per-project switch, master switch); the session's rows
- [x] Never indexed: what the project ignores, dependencies and build output, files the secret scanner flags; nothing at the app's start or while idle
- [x] Proof: the map in the first request of a task, within its ceiling at each tier
- [x] Proof: a definition found with file and line; a renamed symbol found after an incremental update, not a rebuild
- [x] Proof: a proposed note unused until approved; then in the next session of that project, not in another
- [x] Proof: "what changed" names a commit made between two sessions; nothing when nothing changed; without git
- [x] Proof: a large file outline first, then one symbol, with what was left out said
- [x] Proof: a planted instruction (comment, README, folder name) reaches the model only as quoted data and changes no permission
- [x] Proof: an ignored file and a file with a made-up key are not indexed
- [x] Proof: the switches off: nothing built, nothing sent
- [x] Proof: the aims measured (first index, incremental update, a lookup, the map's size per tier) on this repository and a made-up 2,000-file project
- [x] e2e: the page and the session's rows, screenshots in both themes
- [ ] Later: the map and the index for a worker session (P14); outlines for other languages

## S1 — The test suites trustworthy again (no new feature)

- [x] `pnpm test:e2e:repeat N`: the whole suite N times, mains checked and CPU read before each run, CPU sampled during it, a table of which test failed in which run (BUILD-RULES: a failing whole run is repeated and reported with it)
- [x] Isolation between specs proved: every launch refuses to start on a Cairn left running or a foreign process on 7310–7313 (`expectCleanMachine`, `s1.spec.ts`); after the run the reporter checks the same and that the person's own data folder was not written
- [x] The person's mouse passes through test windows (Playwright's input does not), proved with a real Windows click (`s1.spec.ts`)
- [x] A failed test prints each window's state and the process in front (`[diagnose]`); the app logs a window that stops answering and when it answers again
- [x] The eight failures of P9–M2: each cause found or its search recorded (PROGRESS S1)
- [x] The idle budget measures a defined state: the window on screen, uncovered; the GPU process's two levels explained with measurements
- [ ] Keyboard isolation of test windows (would change what the app does when its window is not in front: Ramin's call, PROGRESS S1)

## P14 — Orchestration

- [x] Tool: `spawn_worker`; child sessions with written briefs (and `split_task` for the offer)
- [x] Results judged by checks, not reports
- [x] Three-way offer with honest forecasts (alone, one cheap model, orchestra)
- [x] Setting: always ask, automatic, never
- [x] Parent and children in the timeline
- [x] Cost split by model
- [x] Standing permission to continue (Ramin, 2026-11-13, D-P14-01): visible, revocable, never widens the mode, a guard, a question or the gate
- [x] Architecture challenge by a second model when there is one (Ramin, 2026-11-13, D-P14-02)
- [x] Quality before tokens (Ramin, 2026-11-13, D-P14-03): a worker's loop has no ceiling; the leader is not done while a worker's checks fail
- [x] Proof: scripted leader and two workers finish a three-part task
- [x] Proof: a worker that lies about success is caught by its check
- [x] Proof: forecast compared with real cost in the result
- [x] Proof: three workers in a row under one "continue"; after revoking, the next start asks
- [x] P13's flaky send found and fixed (D-P14-06); idle memory P12 against P13 measured side by side

## P14b — Staying alive: network, sign-in, and the warning rule (Ramin's decision of 2026-11-13, item 12)

- [x] Two kinds of failure decided by code: "the path is closed" waits with no time limit and resumes the same request by itself; "a negative answer came" stops at once and says what is needed
- [x] A half-received reply is discarded; a local command already running is not stopped by a cut
- [x] A network change (the OS's signal through Electron) drops the old connections at once and retries the request in flight
- [x] Two measurements: internet at all, and does this provider answer from here; a provider refusing this network said by name and status, a guess called a guess, resumed on a network change, switching model offered
- [x] Sign-in ending mid-task: "Waiting for you to sign in again", resumed from the same point; a warning before a long task when a sign-in ends soon; UpFork's sign-in a clean hook for P9
- [x] The warning rule for the whole app (what happened, why, what Cairn is doing, what you can do); every bare message found, listed and rewritten
- [x] The same exact warning to the model: a tool result that failed on a closed path says so
- [x] A standing connection indicator beside "Core running": connected, no internet, this provider not answering
- [x] The pauses in the result: the proof card and an orchestrated result say how many waits and how long
- [x] Sleep is a closed path, resumed on wake; "Keep this computer awake until the task ends" (off by default, mains power only)
- [x] Proof: a cut and a dropped stream for N s: waiting, no costly request, resumed, no half reply in the log, the card's pause
- [x] Proof: a wait far longer than the retry budget (injected clock) still resumes
- [x] Proof: 401, quota and 403-here stop at once with four-part messages, each different; 403 resumes on a network change
- [x] Proof: a network change mid-request: dropped and retried within a second or two
- [x] Proof: a local command running during the cut finishes and its result is used
- [x] Proof: the core killed while waiting: waiting again after restart, then resumed
- [x] Proof: sleep and wake simulated: resumed
- [x] Proof: the model's tool result for a network-failed command carries the exact cause
- [x] Proof: orchestrated: a cut while a worker runs pauses and resumes it; the leader does not judge it failed

## P15 — Gateway (in UpFork's private repository, not here)

- [ ] Authentication against UpFork
- [ ] Limits per user and per pool
- [ ] Key pools with encrypted storage (K1, K2)
- [ ] Failover to the next key on quota or invalid key; invalid keys retired
- [ ] Session stickiness to one key while it has budget
- [ ] Tier fallback when a pool is empty, announced to the app
- [ ] Metering (tokens, cost)
- [ ] Three safety levels with report queue (R8)
- [ ] Health endpoint
- [ ] Stateless; scales behind a balancer
- [ ] Proof: key running out mid-session replaced with no error at the client
- [ ] Proof: invalid key retired
- [ ] Proof: fallback announces itself
- [ ] Proof: each safety level fires on its fixture and only on it
- [ ] Proof: planted marker key nowhere in logs or responses (K3, K4, K5)
- [ ] Proof: load test at a stated concurrency with its numbers

## U2 — UpFork: admin group, plans, donations (UpFork repository)

- [ ] Admin group "Cairn": Subscribers
- [ ] Admin: Plans and limits
- [ ] Admin: Usage
- [ ] Admin: Provider keys (UpFork's and donated; health, remaining budget)
- [ ] Admin: Models (catalog and passports)
- [ ] Admin: Remote configuration
- [ ] Admin: Safety reports (only the flagged part of a free-pool session visible)
- [ ] Subscription plans with USDT payment on the existing payment system
- [ ] Donation section for both user groups: validate key, list models, monthly cap, pause, revoke, plain warnings
- [ ] Donor's page: tokens given, people helped
- [ ] Proof: UpFork's suite plus new tests
- [ ] Proof: each admin screen checked in both themes
- [ ] Proof: donated key round-trips form → gateway pool → pause → revoke

## P16 — Cairn and Community models in the app

- [ ] Picker groups Cairn and Community with quota bars
- [ ] Entitlement shown
- [ ] Auto across all groups
- [ ] Fallback chip
- [ ] Low-pool warning before a large task
- [ ] Free pool first-use terms screen (text is Ramin's, §2.5)
- [ ] Proof: against a local gateway, a session survives key failover untouched
- [ ] Proof: warning appears before, not during
- [ ] Proof: signed-out user sees clearly why these groups are locked

## P17 — Distribution

- [x] Installer and portable build finalised
- [x] Differential NSIS updater and integrity checks, exercised with local artifacts (R6)
- [ ] Verify the signed updater against UpFork's release server
- [x] Minimum-version gate for UpFork sign-in
- [x] First-run flow with optional sign-in, provider keys, folder selection, the Keep lessons choice and first task
- [x] Connection diagnosis reachable from first run
- [x] Third-party licence notices
- [x] Software bill of materials
- [x] SHA-256 for the download page and SmartScreen guide
- [ ] Submit the final installer to Microsoft for malware analysis
- [ ] Proof on a clean Windows user: install, signed update from a previous release, recovery after a bad installed release and clean uninstall
- [x] Proof: offline startup and a first task with only the chosen provider on the local stand-ins
- [x] Proof: size and memory measured against the P1 baseline

## P18 — Hardening

- [x] Threat model walked line by line: a test or a written residual risk for each ([P18 review](docs/SECURITY-P18.md))
- [x] Dependency audit
- [x] Malformed-envelope validation across the renderer IPC channels and core message variants (R2)
- [x] Soak of a very long session (60 turns with a token budget and a 25,000-event offline desktop replay)
- [x] §7 local failure paths re-proved: offline, throttled, proxied, disconnected, region refused and process interrupted mid-write
- [x] §7.1: no startup fetch in the release smoke; the offline desktop replay opens a past session and reports the missing connection
- [x] §7.5: interrupted database writes, session resume and a marked partial project write checked with local fixtures
- [x] §7.7: a provider refusing a region is reported truthfully in the local provider proofs
- [x] Local no-telemetry checks (R9): offline network capture, signed-out task traffic and crash-service source review
- [x] Local accessibility pass: keyboard and focus walkthrough, named controls and rendered frame/gallery contrast in both themes
- [x] Performance budgets enforced for package size, startup, idle memory/CPU and the 5,000-event transcript
- [x] Open items closed or recorded for handover in P18 PROGRESS and the security report
- [x] Phase proof: full Vitest and installed Playwright suites on the final changes
- [ ] Independent orchestrator proof on NARSIS on the final commit
- [x] Proof: [written security report](docs/SECURITY-P18.md)

## P19 — Polish and review build

- [x] Motion, empty states, error states, copy, both themes, Persian content on every screen
- [x] In-app help
- [x] README and user documentation
- [x] Review build for Ramin with a short guided journey
- [x] Proof: contact sheets of every screen in both themes, opened
- [x] Proof: guided journey run start to finish in the packaged build
- [x] Follow-up: Windows UpFork sign-in browser order and fallback verified. A new unsigned review installer built.
- [x] Manual review follow-up: composer attachments, transcript activity and retries, Copy, local Git and GitHub, Windows tray, relevant UpFork lessons and reference, MCP access, and orchestration in new projects. Rebuilt the Windows review package and ran the focused proofs.

## P20 — Launch pieces (only on Ramin's word)

- [ ] Download page and documentation on UpFork
- [ ] Terms and privacy after Ramin approves the text
- [ ] Release build signed if a certificate exists

## P21 — Bench

- [ ] Golden tasks run with `cairn run`
- [ ] Each mechanism on and off, per tier: automatic lessons, verify loop, task-list re-injection, tool filtering, orchestration
- [ ] Report: what helped, what did not, what it cost; no rounding toward the hoped answer

## L1 — Cairn driven by real models for the first time

- [x] The OpenAI-compatible adapter on an OpenRouter-style router (numes.ai): streaming, parallel tool calls, reasoning shown as thinking and never sent back as words (signed state sent back unchanged), `usage.cost` into the cost accounting (a free call reads free), the model list into passports (context, output limit, prices, tools, reasoning), the probe with room for reasoning
- [x] The router's failures by P14b's rule: 503 `provider_unavailable`, 429 and overload wait for the provider and resend the same request; 402 stops in four parts; a hang is a timeout (closed path); each proved on the fake first (`router.net.test.ts`, `l1-router.net.test.ts`)
- [x] `pnpm test:live`: real tasks through the real loop on made-up projects, judged by checks that ran; free models only, the price read before every task, the spend read before and after (0)
- [x] What real models showed the app got wrong, fixed with a fake test each: `grep` on one file, a missing path recorded as a Guard-1 refusal, adding a key lost on one stalled model list, the probe's 256 tokens, a free model's cost shown as unknown
- [x] e2e: the fake as the router (503 then success, reasoning, a free cost), screenshots light and dark in `artifacts/l1/`
- [x] (B1) A router's free models marked in the picker; a 503 checks the account's model list once and stops when the model was withdrawn
- [ ] Later: a key in another currency than USD

## B1 — Three decided things, closed

- [x] The idle budget: 300 MiB judged on Cairn in use, the untouched first minute reported; the 190 line after a forced collection in the renderer, a deliberate leak proved caught; the cursor lead measured (not the cause); the self window change tried and dropped
- [x] `budgets.spec.ts` green 10 times in a row on the build laptop, the cursor parked over the window in 4 of them
- [x] Whole e2e runs on NARSIS from one command (`pnpm test:e2e:narsis`, twin `pnpm test:narsis`); BUILD-RULES says where runs are of record
- [x] A task's own instruction kept with its task (history), not filed as a standing rule (D-B1-07)
- [x] Found on the way: PowerShell commands that failed in PowerShell itself exited 0 (checks lied); fixed (D-B1-11); a menu closed before its first frame lost the focus; fixed (D-B1-12)
- [ ] Independent NARSIS run of the P18 folder-swap fix. The composer remains mounted and focus returns after the project dialog. Local controlled and full installed tests passed.
- [ ] Ramin's call: tiers of the measured models (L1 question 2); Cairn's own execution policy on a machine with only Windows PowerShell (PROGRESS B1)

## SP1 — Less waiting on tools (Ramin's policy items 21 and 16)

- [x] 21.1 How long each command took, per project (sealed beside M1, under its keys); the expected time told to the model before it runs (the task's data block) and in run_command's result; shown on the running row ("1 min 12 s of about 7 min"); a slow command's default limit from its own time
- [x] 21.2 + item 16 Only the affected tests in each verify round (`vitest related`), the whole suite once before done; anything Cairn cannot tell runs whole and says why; the card says which was which
- [x] 21.3 Stop at the first failure where the runner has a verified flag (Vitest, Playwright; npm and pnpm spelt as measured); the model gets the first failure's own lines, the whole output one `read_output` away; a failed card's counts from a whole run
- [x] 21.4 The machine guard (mains, CPU, memory) before each round: on the row and the card, never a skipped check, no time remembered under it
- [x] 21.5 One heavy job at a time across the app's sessions, with "Waiting for "<session>"'s <command>, about N left"
- [x] 21.6 No re-run of a check green on exactly this version of the project; the card says when it was green; "Run every check next time"
- [x] UI in both themes (`artifacts/sp1/`), `tests/e2e/sp1.spec.ts`
- [x] The before/after measurement of the waiting saved (`sp1-measure.net.test.ts`, `artifacts/sp1/measure.json`)
- [x] 21.4's rest: wait or ask before a timing-sensitive check when the guard warns (built in SP2)
- [ ] The busy thresholds measured, not chosen
- [ ] 21.2's rest: M2's index for runners without a filter of their own (node --test, Jest)
- [ ] 21.7 Keeping a dev server, a database and installs warm: not built
- [ ] The CLI's heavy jobs share the app's queue (separate processes today)

## SP2 — Proof as contract (Ramin's policy items 22 and 15)

- [x] 22.1 + item 15 The contract before the first line of code: the `criteria` tool; a change to anything but a test refused before it where checks define done; a named test must exist and hold its title (the test first); the person adds, removes, edits and confirms; the model may never change the person's words
- [x] The rule of when the contract waits (the person's "always", plan mode, a large task) and when it is shown and work goes on (D-SP2-01); a queued task never waits on Cairn's rule
- [x] The verify loop runs until exactly the criteria are green: their named tests read by name (node:test's TAP from the round's whole run; Vitest only their files with --reporter=verbose); unproved criteria fed back under the no-progress rule
- [x] 22.2 A number names its sample: every check line its runs and conditions; a time without conditions shown as unsupported; the report's measured numbers without a sample marked unsupported
- [x] 22.4 One check per criterion: the card's formal list, each criterion ticked with its evidence (command, exit code, counts, time, runs, conditions); a criterion with no check is yellow and the card not "Done"; said kept apart from seen
- [x] 22.3 A checker separate from the builder: a fresh child session on the same model, in plan mode, given the criteria, the diff and the check results, never the conversation; on by default for a large task, "Check every task separately" for every task
- [x] UI in both themes (`artifacts/sp2/`), `tests/e2e/sp2.spec.ts`; the cost on a small task measured (`artifacts/sp2/measure.json`)
- [x] "Run the checks now" on the card (Ramin's answer to SP1's question 2)
- [x] The timing-sensitive mark set by the person; a marked check held and asked once when the guard warns; the machine's warning only on marked checks, in plain words (Ramin's answer to SP1's question 3; SP1's specs updated to the new rule)
- [x] `run_command` with potential writes is gated where the project has confirmed checks (P18)
- [ ] The contract where the project has no confirmed checks (Ramin's question)
- [ ] 22.5, 22.6, 22.7 (not this phase)

## Q1 — Asking without stopping the work (Ramin's policy items 32, 26 and 28)

- [x] 32.1 + 32.7 The three gates before a card, in code and in order: answered before (project memory, as data, never a permission; a question that deletes, publishes, pays or sends always asked again), look first (a project file not read, a fact on the project's map, the code asked about before any look), can be undone (an assumption card); "Remember for this project" files the answer (source, date; edited and deleted on the Memory page)
- [x] 32.2 + 26.5 The card's fixed shape, enforced: title, 1–4 one-sentence questions, 2–4 options each with its consequence, the recommended one first with its reason, a free answer, the status line; refused in plain words otherwise; one click on a one-question card
- [x] 32.3 The assumption card ("I assumed … because …", "Change it"); the work never stops for it; a change reaches the model at a safe point and only its dependent steps are given back; every assumption on the proof card
- [x] 32.4 + 26.2 The work goes on while a card is open: the card's steps held, the work moved to a free step by the app, a held step refused when started or ticked off; no free step or no list: the work stops for it
- [x] 32.5 + 26.1 A card that can be undone goes on with its recommended answers after its time (15 min by default, adjustable, 0 off), marked on the proof card
- [x] 32.6 Never assumed or defaulted: delete, publish, pay, send a message, send a lesson (English and Persian words), and every permission question
- [x] 32.8 + 26.4 A Windows notification only when the work really stopped (`work.waiting`: question with its words, permission, held check; done and stuck as P8); a quiet badge on the session otherwise
- [x] 28 Messages while the model works: "After this task", "Tell it now" (at the first safe point), "Stop and read this" (the step in flight stopped, the half reply dropped, a running tool finishes); merged, labelled, with the current step, a row in the task list; the queue above the composer with edit, remove, move and when it is read; a model that takes none keeps them for the end and says why
- [x] 26.6 Three lines on coming back (what happened, what is left, what is needed)
- [x] 26.7 The "Waiting for you" page: every session's open decisions, with the sidebar's count
- [x] 32.9 + 28.4 The per-model switches on the passport with safe defaults by tier (Bench measures them later)
- [x] UI in both themes (`artifacts/q1/`), `tests/e2e/q1.spec.ts`; loop proofs `q1-ask.net.test.ts`; renderer `lib/q1.test.ts`; the mutation list (`artifacts/q1/mutations.txt`)
- [x] The supervisor's gate on `870e40b`: the transcript keeps following its end when the composer grows under it (`p8.spec.ts:205`, D-Q1-11); `b1-shell.test.ts` no longer reads the machine's execution policy
- [ ] 26.3 All permissions once before the start, from the plan (not this phase)
- [ ] Bench measuring the three switches per model (Bench's job)
- [x] The asking settings on the settings page (item 30: ST1; the page keeps a link)

## ST1 — The settings page and old sessions (Ramin's items 30 and 31, the Cairn side of U1d)

- [x] 30 The settings window: sections at the side, a search over names and lines, one plain line per setting, locked rows with their reason (item 20), a project's own values and which one wins; every setting through the op that owns it (D-ST1-01)
- [x] 30 Every setting the earlier phases left, gathered (the inventory in PROGRESS ST1); SP2's three numbers as lower-only settings; the no-progress rounds; the auto-archive days
- [x] 30 An unanswered reversible question defaults after 30 minutes. Settings offers 5, 15, 30, 60 minutes or never, and retains a saved choice (D-ST1-12).
- [x] 30 Provider keys in Settings: list, test, remove (asked), add a key (models discovered and added)
- [x] 30 Export and import of the settings as a file: an allowlist, no key, token or account (a test); each value checked on the way in, nothing looser than Cairn's rule
- [x] 31 Archive and restore by right-click and the row's menu; archived sessions out of the sidebar, found by search, marked
- [x] 31 The automatic archive after N untouched days (30; 7–90 or never), never running, waiting or pinned; a clock the test controls
- [x] 31 Pin from the row; delete for ever, asked with its consequence, through the append-only rule (migration 9, D-ST1-03); memory untouched (a test)
- [x] U1d Publish a waiting lesson (UpFork's words on refusal); the card and map sizes from `/config` by tier, an invalid value treated as absent
- [x] UI in both themes (`artifacts/st1/`), `tests/e2e/st1.spec.ts`; loop proofs `st1.net.test.ts`, `p9b-lessons.net.test.ts` (ST1); renderer `lib/st1.test.ts`; mutations (`artifacts/st1/mutations.txt`)
- [ ] The person's own memory card and map size (UpFork's rule puts it first; open question 3)
- [ ] Choosing models by tier and price before adding a key (§4.3's last step)
- [ ] Start with Windows, the data folder's place, an update channel, fonts, Git's branch prefix and signing: no capability behind them yet

## ST2 — Model availability and proof

- [x] Item 34: query the account's current models on the first 503, retry a still-listed model, and replace a withdrawn one at a clean step boundary when eligible.
- [x] Replacement preferences, fallback notice with model picker, and the model-choice question with approximate token cost.
- [x] L1's three provisional Strong models and the Slow indication for Kimi.
- [x] SP2: configure a distinct same-or-better checker, with the builder in a fresh session as the default.
- [x] Let the model's size estimate tighten the existing thresholds, show its reason, and record the actual file count and classification.
- [x] Suggest the timing-sensitive mark from check evidence or the model, and keep the person's decision for the confirmed command.
- [ ] Apply the always-automatic replacement policy to UpFork-managed calls when the P15/P16 inference path is available.

### P0 Phase 0 checkpoint — 2026-12-02

- [x] Bound repeated `NETWORK_CHANGED` retries; focused provider recovery suite passed 23/23.
- [x] Prevent tool-free replies from reporting completion with unfinished task-list work; preserve resumable incomplete outcome across `continue`; focused core agent suite passed 26/26.
- [x] Supervisor: typecheck, lint, build and whole Vitest passed on final combined tree (1,039 passed, 15 skipped).

## Desktop redesign phase 1

- [x] Apply the shared light/dark palette to the shell, menus and navigation.
- [x] Add File, Edit, View and Help with keyboard entry and application commands.
- [x] Keep labelled expanded and compact sidebar navigation and account access.
- [x] Replace the permanent right column with on-demand Session details and retain its six tools.
- [x] Support full-width Changes and Browser, direct evidence links and restoration of the mounted conversation.
- [x] Typecheck, lint, build and whole Vitest passed (1,041 passed, 15 skipped). Eight focused unpacked Windows checks passed.
- [ ] Independent full installed Windows acceptance on NARSIS.

## Desktop redesign phase 2

- [x] Keep composer sizing stable across session and window changes while retaining draft and IME behavior.
- [x] Consolidate live work and recoverable connection states near the composer with accurate attempt limits.
- [x] Keep detailed thinking and network history in Session details → Output.
- [x] Keep active questions near the composer, preserve input on failure, and retain settled answers for review.
- [x] Supervisor typecheck, lint, build and whole Vitest passed (1,042 passed, 15 skipped). Six focused packaged scenarios passed, with two independently rerun.

## Desktop redesign phase 3

- [x] Copy selected conversation text through Windows context menu and keyboard.
- [x] Keep individual message Copy actions and add copy-ready plain text blocks.
- [x] Preview picked, pasted and dropped images before sending, and show stored previews on reopening.
- [x] Verify full-size viewer Escape and focus return without changing provider attachment behavior.
- [x] Typecheck, lint, build and whole Vitest passed (1,043 passed, 15 skipped). A fresh unpacked Windows test passed independently.

## Desktop redesign phase 4

- [x] Render session-scoped generated images and playable local WebM or MP4 responses when supported by the transport.
- [x] Preserve text and links, avoid copied empty media rows, and reuse the accessible image viewer.
- [x] Document the tested image capability, fixture-backed video format and retention limits.
- [x] Typecheck, lint, build and the complete Vitest suite passed (1,048 passed, 15 skipped). Both final unpacked Windows scenarios passed.

## Desktop redesign phase 5

- [x] Align first run, Settings, MCP, Skills, Memory, Project knowledge, Environments, waiting items and the overnight board with the desktop palette.
- [x] Open a clean New session on ordinary startup, restoring the last available project and the last manual model or Auto.
- [x] Confirm legacy upgrade seeding, graceful missing selections, and deliberate reopening of older sessions.
- [x] Review the isolated Windows app in light and dark, minimum and typical sizes, with keyboard, media, retry and Proof coverage.
- [x] Typecheck, lint, build and the complete Vitest suite passed (1,048 passed, 15 skipped). Ten focused Windows scenarios and the six-tab review passed.

## Cairn 0.1.1 field review phase 0

- [x] Reproduce the reported class of browser stop and distinguish local detector behavior from upstream evidence.
- [x] Fix the false positive across a changed browser snapshot while preserving true stops and recovery.
- [x] Run targeted Core and Provider checks, the entire Vitest coverage, and isolated Windows browser and reconnect scenarios.
