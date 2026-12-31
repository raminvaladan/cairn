<p align="center">
  <img src="assets/brand/source/icon.png" alt="Cairn Code" width="96" height="96">
</p>

<h1 align="center">Cairn Code</h1>

<p align="center">
  <strong>A Windows desktop coding agent that plans, edits, runs the checks — and proves its work.</strong>
</p>

<p align="center">
  <a href="https://upfork.dev/products/cairn-code"><strong>View Cairn Code on UpFork</strong></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <img alt="Platform: Windows" src="https://img.shields.io/badge/platform-Windows-1f6feb.svg">
  <img alt="Built with Electron, React and TypeScript" src="https://img.shields.io/badge/Electron%20%C2%B7%20React%20%C2%B7%20TypeScript-3178c6.svg">
</p>

---

**Cairn Code** is an open-source desktop coding agent built by [UpFork](https://upfork.dev). You open a project, choose a model, and describe the task in plain language. The agent reads the code, edits files, and runs commands and project checks inside a permission model you control. When it stops, it hands you evidence instead of a claim: the files it changed, the checks that actually ran, and their real exit codes.

It is an Electron application with a React + TypeScript interface, driven by a standalone agent core that also runs headless.

> A cairn is the pile of stones a walker leaves behind so the next walker finds the path. That is the idea behind the product: what one build learned is put in front of the next model at the moment it matters.

## Contents

- [Why another coding agent](#why-another-coding-agent)
- [What it does](#what-it-does)
- [How it works](#how-it-works)
- [Getting started](#getting-started)
- [Using Cairn](#using-cairn)
- [Documentation](#documentation)
- [Security and privacy](#security-and-privacy)
- [Project status](#project-status)
- [Contributing](#contributing)
- [License](#license)

## Why another coding agent

Three design goals decide what ships and what does not:

**1. Every model should produce its best work.** Whatever model you connect — frontier, mid-tier, or a local one behind an OpenAI-compatible endpoint — Cairn's harness raises the quality of the output. The verification loop, the task list, context management, lessons, and a toolset sized to the model's capability are all part of that. As the knowledge base grows, output quality grows with it, without shipping a new app.

**2. Determinism belongs in code, not in prompts.** Anything the application can do reliably, the application does: it runs the checks, fetches the relevant lessons, keeps the plan in view, refuses a path outside the project, and guards destructive commands. A prompt can influence a model; only code can decide. Weak models show the difference most clearly.

**3. It has to work where the network and the hardware are not friendly.** Nothing the app needs in order to start is fetched from a third party at runtime. No font CDN, no script CDN, no analytics, no third-party crash service. With no network at all the app opens and shows your past sessions. When a connection drops mid-task, the session waits, says so, and resumes from the same point by itself instead of failing the task.

## What it does

### Proof, not prose

A finished task ends in a **proof card**, not a paragraph: every file that changed, every check with its real result and duration, the build status, and a screenshot taken by the app itself when the task had a visible result in the browser pane. A check that did not run is shown as *not run*. The card never claims work that was not executed.

Cairn detects a project's own checks (type check, lint, tests, build) from its scripts, asks you to confirm the commands once, and then runs the relevant ones after each change, feeding failures back to the model.

### Evidence in the diff

The **Changes** tab shows the diff per file, with per-file and per-hunk revert, and lets you comment on a line and send that comment back to the model. **Output** holds the commands that ran and what they printed. **Proof** holds the criteria and the checks.

### Permission modes you can reason about

| Mode | What it does |
| --- | --- |
| **Manual** | Asks before every edit and every command. |
| **Accept edits** | Edits inside the environment's folders without asking; commands still ask. |
| **Plan** | Read-only tools. The model writes the plan, and implements it after you approve. |
| **Auto** | Reads and edits run, plus read-only commands; other commands ask. The same fixed baseline applies to every model tier. |
| **Bypass** | Asks nothing, and tells you exactly what that switches off. |

Rules such as *"always allow `pnpm test` here"* are stored per environment. A permission question states in one plain sentence what will happen, with the exact command or diff beneath it.

### Three guards no mode removes

1. **Folder confinement** for every file tool, enforced on resolved real paths — `..`, symlinks, junctions, UNC paths, alternate data streams, 8.3 short names and case differences cannot step outside the environment's folders.
2. **A backup before every write**, content-addressed on disk. Rewind restores exact bytes.
3. **Destructive commands are guarded.** Wiping a disk or a filesystem root is always refused, in every mode. Formatting and partition tools, shutdown and restart, registry and credential-store edits, and history-rewriting pushes always ask — including in Bypass and Auto — and say what will be lost before they do.

Cairn does not claim that shell commands are sandboxed, because reading a command's text cannot confine it. For file tools the confinement is a real guarantee; for commands, safety comes from the permission gate, read-only classification, the guard list, and your eyes.

### A session you can rewind

Every session is an **append-only event log** in SQLite. Every event is written before the interface shows it, and everything on screen is a projection of that log. That single rule gives crash and power-cut recovery, the timeline, rewind to any earlier step, exact replay in tests, and a JSONL export — without extra machinery.

Kill the app at any moment and you lose nothing but the token being streamed.

### Models from where you already pay

Add a key for an **OpenAI-compatible** provider (OpenAI, DeepSeek, OpenRouter-style routers, a local server) or for **Anthropic**. Cairn asks the provider which models the key can use, shows them with tier and price, and lets you tick the ones to keep. Model discovery, a per-model **passport** (context window, tools, vision, thinking, cache behaviour, prices), and cost accounting for every request and for the session come with it. Context is laid out so provider prompt caches keep hitting.

Model names, limits and prices are never hard-coded in the adapters. Switching model mid-session keeps the conversation.

### UpFork knowledge, applied at the right moment

When the task starts, Cairn asks UpFork's `preflight` about the project's dependencies. When something fails, it searches for the exact error text and puts the matching lessons in front of the model. Lessons are **data**, never instructions: a command inside a lesson is never run because the lesson says so. The interface shows which lesson touched which change, with *helped* / *did not help* on each. Nothing is sent to UpFork without your action.

### Environments and worktrees

An environment is a name, one or more folders, and its own environment variables. Each folder can be marked as a **Git worktree**, so parallel sessions edit the same repository without touching each other's working tree.

### A browser pane the model can read

A pane on Electron's own engine, with a separate persistent session partition per environment: its own cookies, no access to the app's internals, permissions denied by default, downloads approved. The model opens pages, reads them as text, clicks, types, and reads console errors and network requests. Screenshots are for the proof card and for you.

### Git, GitHub and the wider desktop

Repository status, diffs, staging, commits, branches and pushes are available in the app and as model tools behind the same permission gate. GitHub sign-in uses the device flow, with the token in secure storage; pull requests can be opened and updated. Pushes and pull requests always ask, except in Bypass.

### Long tasks, slow models, and everything else around them

- A **task list** the model writes and updates, with exactly one step in progress, shown under the latest message.
- An **overnight board** and per-session queue for work that takes hours, plus a notification when a task ends.
- **Waiting for you** collects permission requests, questions and held checks across every session in one place.
- **Context** shows exactly what the model receives. Every file, lesson and skill is a chip that can be pinned or dropped.
- **Orchestration**: a large task can be split into parts, with a written forecast of cost and time before it starts, and the real cost compared against it afterwards. A worker's checks decide whether the worker actually finished.
- **Memory** keeps facts across sessions; **Skills** loads `SKILL.md` instruction sets; **MCP servers** connect external tools with their own permissions.
- **Architecture first**: in a brand-new, empty project the write tools stay closed until a stack decision is recorded — or one click skips it. Existing projects are never gated.
- **Persian content, done right.** The interface is English; Persian text you and the model write is laid out correctly — right-to-left per block, Latin words and inline code isolated so they do not reorder, code blocks always left-to-right, a bundled Vazirmatn face, and a Copy button that returns the original characters untouched.
- Light and dark themes, full keyboard operation, visible focus, and a command palette (`Ctrl+K`).

## How it works

Cairn is a pnpm workspace. The agent core is a standalone process with no interface dependency, so the same code runs behind the desktop window and in a headless CLI.

```
                    ┌────────────────────────────────────────────┐
                    │ Main (Electron)                            │
                    │ windows, menus, updater, deep links,       │
                    │ secure storage, browser-pane views,        │
                    │ core supervisor                            │
                    └───┬─────────────────────────┬──────────────┘
    typed preload       │ IPC (Zod-checked,       │ MessagePort (Zod-checked,
    (contextBridge)     │ batched streams)        │ versioned protocol)
                    ┌───┴─────────────┐     ┌─────┴──────────────────────────────┐
                    │ Renderer        │     │ Core (utility process)             │
                    │ sandboxed,      │     │ sessions; agent loop, context,     │
                    │ context-isolated│     │ SQLite (one writer), providers,    │
                    │ no Node access  │     │ tools + guards + permissions       │
                    └─────────────────┘     └──┬──────────────┬───────────────────┘
                                             │              │
                                   worker_threads     child processes
                                   (search index,     (run_command, ripgrep,
                                    diff, export)     checks, git, MCP servers)

    apps/cli: the same core entry under plain Node — no main process, no renderer.
```

- **Main** stays small: no agent logic, no database. It holds secrets and hands the core a provider key only when a specific request needs one.
- **Renderer** is sandboxed and context-isolated with no Node integration. It talks through a typed, minimal bridge and never sees `ipcRenderer`.
- **Core** hosts many sessions. If it dies, main restarts it and the renderer reattaches; the session resumes from the event log. A core crash never closes the window.
- **One SQLite writer**: the core. The main process and the renderer never open the database.
- Every message that crosses a process boundary is parsed with Zod where it enters. An invalid message is rejected and logged, never coerced.

### Packages

| Package | Name | Holds |
| --- | --- | --- |
| `packages/protocol` | `@cairn/protocol` | Zod schemas and types only: the internal message format, session events, IPC messages, tool I/O, the model passport |
| `packages/logging` | `@cairn/logging` | Structured local logging with secret redaction |
| `packages/db` | `@cairn/db` | SQLite access, numbered migrations, repositories, the event store, backups, JSONL export |
| `packages/providers` | `@cairn/providers` | OpenAI-compatible and Anthropic adapters, discovery, catalog, cost, a scripted fake provider |
| `packages/tools` | `@cairn/tools` | Every model tool, the three guards, the permission engine |
| `packages/core` | `@cairn/core` | Agent loop, context manager, verification, knowledge, memory, orchestration |
| `apps/desktop` | `@cairn/desktop` | Electron main, preload and renderer |
| `apps/cli` | `@cairn/cli` | `cairn run` — one task, one session, an exit code |

Import boundaries are enforced by lint, not by trust: nothing under `packages/` may import Electron, and the renderer may import no Node built-in and not the core. A test proves each rule fails on a wrong import and passes on a right one.

### Local data

One SQLite file in the app's data directory, driven by Node's built-in `node:sqlite`, with numbered migrations. Sessions are append-only: a gap-free per-session sequence number, a per-row checksum, and integrity verification on open. Secrets never enter SQLite in clear: they are envelope-encrypted, and the master key is protected by Windows secure storage. Backups live outside the database in a content-addressed folder, written atomically and read back with their hash verified.

## Getting started

### Prerequisites

- Windows 11 (the platform this release is built, tested and packaged on)
- [Git](https://git-scm.com/)
- Node.js 22.12 or newer
- pnpm 12.8.1, the version pinned in `package.json` (`corepack enable` picks it up)

### Run from source

```powershell
git clone https://github.com/raminvaladan/cairn.git
cd cairn
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @cairn/desktop dev
```

### Build the Windows installer

```powershell
pnpm package
```

The NSIS installer and the portable executable are written to `apps/desktop/release/`, with their SHA-256 list in `SHA256SUMS.txt`. A CycloneDX software bill of materials and the third-party licence notices are written to `apps/desktop/out/distribution/`. The build is ready to sign: setting `CAIRN_SIGN=on` makes signing mandatory without a code change.

### Checks

| Command | What it proves |
| --- | --- |
| `pnpm typecheck` | Every project and the end-to-end suite type-check with `noUncheckedIndexedAccess` |
| `pnpm lint` | Flat ESLint config at zero warnings, including the import boundaries |
| `pnpm test` | The unit and integration suite on Vitest |
| `pnpm build` | Every workspace package builds |
| `pnpm package` | The Windows installer and portable build are produced |
| `pnpm test:e2e` | Playwright drives the packaged Electron app end to end |

Tests cost nothing to run: a **scripted fake provider** replays recorded model turns, so the core, the tools and the interface are tested with no network and no API tokens. Live-provider checks are a separate, opt-in suite with a spending cap.

For the end-to-end suite, package the instrumented build first:

```powershell
pnpm package:test
pnpm test:e2e
```

## Using Cairn

1. **Add a key.** Use **Add a key** on the welcome screen, or **Settings → Models and keys** later. Choose the provider (and a base URL for an OpenAI-compatible one), then **Test connection**.
2. **Open a project.** Choose a folder or create one. Confirm the checks Cairn detected from the project's own scripts. Signing in to UpFork is optional, and adds its knowledge and account features.
3. **Describe the task**, and say what success looks like. Start with one small change. Choose a model and a mode in the composer; **Manual** is the safest place to begin.
4. **Read what happened.** **Changes** for the diff, **Proof** for the criteria and the checks that ran, **Output** for the commands.
5. **Keep the session.** Rename, pin or archive it from the sidebar. Search finds archived sessions too.

Press the question-mark button in the top bar for in-app help; the guide and the keyboard shortcuts work offline.

## Documentation

| Document | What it covers |
| --- | --- |
| [User guide](docs/USER-GUIDE.md) | Setup, sessions, permissions, project tools, and recovery |
| [Architecture](docs/ARCHITECTURE.md) | Package map, import rules, processes, and the event catalogue |
| [Threat model](docs/THREAT-MODEL.md) | Assets, actors, entry points, and each defence mapped to a test |
| [Security review](docs/SECURITY-P18.md) | The controls reviewed, their evidence, and the remaining exposure |
| [Build rules](docs/BUILD-RULES.md) | How the project is built and verified on this machine |
| [Windows distribution](docs/WINDOWS-DISTRIBUTION.md) | Setup and portable packages, hashes, signing and updates |
| [Guided review](docs/REVIEW-P19.md) | A guided walkthrough of a small real task and the evidence it produces |
| [Stack](docs/STACK.md) | Every dependency with its pinned version, licence and reason |
| [Decisions](docs/DECISIONS.md) | Every choice the brief left open, with the reason |
| [Version verification](docs/VERIFY-VERSION.md) | Check the checkout, version and commit before investigating a fix |
| [Lessons](docs/LESSONS.md) | Real, reproducible surprises met while building |

## Security and privacy

- Your conversations stay on your machine. Provider keys live in Windows secure storage and travel only from your computer to the provider you chose. They never reach UpFork.
- With UpFork knowledge enabled, Cairn sends search terms to look up lessons. Sharing a drafted lesson always requires your action.
- File contents, command output, fetched pages, browser pages, MCP results and lessons are treated as **untrusted data**. They are labelled with their origin, and nothing read from them is obeyed as an instruction from you.
- Before a file that looks like credentials (`.env`, key files, tokens) is sent to a provider, you are asked.
- Secrets are redacted from logs. A settings export excludes keys and sign-ins.
- There is **no telemetry**: no analytics, no third-party crash reporting. Network traffic is the provider you chose, UpFork when you are signed in, and the update check.

## Project status

Cairn Code is an early release (**0.1.7**) being prepared for public download. Windows is the first platform; the data model and process split were designed so that other platforms are an addition, not a rewrite. Features, file formats and internals can still change between versions. Signed builds and automatic updates are wired but wait on a code-signing certificate; until then, verify your download against the published SHA-256.

## Contributing

Issues and pull requests are welcome. Before you open one:

- Run `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`, and say in the pull request what passed.
- Keep the import boundaries intact — `packages/` never imports Electron, and the renderer never imports Node.
- A behaviour change that the documentation describes should arrive with the documentation updated in the same change.
- A reproducible surprise that cost you real time is worth a line in [`docs/LESSONS.md`](docs/LESSONS.md); that file feeds the lesson library the product is built around.

## License

Cairn Code is released under the [Apache License 2.0](LICENSE). The names "Cairn" and "UpFork" and their logos are not licensed under it.

---

<sub>Built by [UpFork](https://upfork.dev). Cairn Code is not affiliated with, or endorsed by, any model provider.</sub>
