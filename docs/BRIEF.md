# Cairn — product brief and build plan

**Owner:** Ramin (UpFork, upfork.dev). **Written:** 2026-11-11 by the orchestrator session, from the decision
notebook `C:\Ramin\irinlayer\irinlayer\docs\coding-app.md` (Persian). Where this brief and the notebook differ, the
notebook's later-dated entry wins and this file is corrected.

**How to use this file.** It is the single source of truth for what Cairn is and in what order it is built. Sections are
numbered so a phase can be told "read §1–§6 and your row in §12". One phase is one session. A phase session builds its
own row and nothing else. The orchestrator verifies every phase from git and from its own runs before the next begins.

---

## §0 Mission

Cairn is UpFork's desktop coding agent: an app where a developer opens a project, talks to an AI model, and the model
reads, edits, runs and verifies code under the developer's control. It is a complement to UpFork, not a separate
company: accounts, payment and the knowledge that makes it different all live in UpFork.

A cairn is the pile of stones a walker leaves so the next one finds the path. That is the product: every lesson a
builder recorded on UpFork is put in front of the model at the moment it matters, so the next build does not repeat
the mistake.

Three goals, in Ramin's words, that every design choice is judged against:

1. **Every model gives its own best output.** Whatever model is connected, strong or weak, Cairn's harness and UpFork's
   lessons raise the quality of what it produces. As lessons grow, quality grows, with no change to the app.
2. **Cairn knows UpFork and introduces it** to developers who need it: products to install instead of rewriting,
   lessons, articles, skills. By being useful, never by advertising.
3. **A developer who cannot pay for a top model still ships good work.** Cheap models, donated models and the harness
   together give the best output those models can give. Nobody expects a small model to become a large one.

**Who will use it.** The market is global. The launch is in Iran, where developers face sanctions, blocked services,
slow and unstable links, and no international cards. Much of Cairn is free, so expect many installs from people who
will never pay. They must get a first-class tool. §7 turns that into engineering requirements; treat them as hard as
the security ones.

**The bar.** This ships under UpFork's name for public download. It is judged beside Claude Code, Cursor and Codex.
"Works on my machine" is not done. Done is: proven by a check that ran, on the final code, with the output recorded.

---

## §1 Decisions already taken (do not reopen)

| Area | Decision |
|---|---|
| Name, place | **Cairn** ("UpFork Cairn"). Project folder `C:\Ramin\Cairn\Cairn`. |
| Models | **API only.** No bundled or self-hosted model. Cairn's own default models are other companies' APIs reached through UpFork's account (like Cursor). The user can add their own keys. A local or open model is just another OpenAI-compatible address. |
| API formats | Two: **OpenAI-compatible** and **Anthropic**. One internal message format; one adapter per format; the rest of the core never knows which provider it is talking to. |
| Shell | **Electron.** UI in **React + TypeScript**. |
| Agent core | **TypeScript, its own process**, and it must run with no window at all (tests, CLI, later a server). |
| Heavy work | Never on the window thread. Code search by a native tool (ripgrep). Heavy core work in workers or child processes. |
| Local data | **SQLite**, one file on the user's disk, numbered migrations from the first table. |
| Server data | **PostgreSQL** in UpFork: accounts, subscriptions, payments, usage, configuration. |
| Secrets | In the operating system's secure storage. Never in SQLite, never in logs, never in the renderer. |
| Conversations | Stay on the user's machine. The server knows accounts and usage only. One stated exception: free-pool sessions (§9.4). |
| Platform | **Windows first.** Nothing may make macOS or Linux a rewrite. |
| UI language | **English only.** No Persian interface. Persian matters in *content*: §6.6. |
| Look | **UpFork's design**: light, clean, fast. Light and dark both designed. |
| Web search | **No search service of our own.** A model with built-in search uses it on the user's key. A model without says it cannot search. The plan never promises search. |
| Reading a URL | Kept, free: the app fetches the page and hands the model its text. |
| Browser | A built-in pane on Electron's own engine, isolated from the app and from the user's Chrome (§5.9). No bundled Playwright. |
| Account | Sign-in with the **UpFork account**, and it is **required** to use the app (Ramin, 2026-11-12). §7.8 says what that demands. |
| Source | **The app's code is public under Apache-2.0; the server's code (gateway, UpFork) stays closed** and lives in UpFork's private repository. The names "Cairn" and "UpFork" and the logos are not licensed by it. From the first commit: no secret in the repository, and no dependency whose licence restricts a public release (no GPL, AGPL, or "source-available" terms). P0 records each dependency's licence. |
| Code signing | Launch does not wait for a certificate. The build is **ready to sign**: one configuration value turns signing on, with no code change. Until then: SHA-256 on the download page, a short illustrated guide past the SmartScreen prompt, and the installer submitted to Microsoft for malware analysis. |
| Money | The app is free. Paid: models through UpFork's account (provider cost plus a margin) and UpFork knowledge beyond a **renewable** quota. Payment in **USDT inside UpFork**. |
| Free line | Everything that runs on the user's machine and costs UpFork nothing is free for everyone: guards, backups, context management, task list, proof card, browser, GitHub, environments, the user's own keys. |
| Donations | **Donated API keys** only (a money fund was rejected; never propose it). A free pool for people who cannot pay, with strict rules and three safety levels (§9.4). |
| Admin | A **"Cairn" group inside UpFork's existing admin panel**, not a separate panel. A separate small **model gateway** service does metering and routing (§9). |
| Flexibility rule | Anything that may change (plans, limits, model list, prices, provider keys, feature switches) is **data in a table**, read by the app and the gateway from a configuration endpoint. Never a constant in code. |
| Build method | Orchestrated like Karvan: a supervisor plus one session per phase, on this laptop, phases on **Opus 5.5**. |
| Measuring | UpFork Bench runs **last** (§12, P21). |

**Parked, not dead:** UpFork's own fine-tuned model, the engine on the NARSIS laptop, Kaggle training. Nothing in the
build may depend on them, and nothing may make their return hard.

---

## §2 Open questions that belong to Ramin (never invent an answer)

A phase that meets one of these builds the mechanism, leaves the value configurable, and lists it under "Open questions
for Ramin" in `docs/PROGRESS.md`.

1. The day the repository becomes public (the licence is decided: Apache-2.0). Until he says so the repository (`raminvaladan/cairn`, Cairn's own) stays private.
2. Buying a code-signing certificate, when a legal entity that can hold one exists.
3. Size and period of the knowledge quota; the margin on model cost; plan names and prices.
4. Which providers and models are Cairn's defaults.
5. The text of the security red lines, the system prompt's policy part, and the free pool's terms. Phases draft; Ramin approves.
6. Terms of use and privacy text for Cairn.
7. Whether the name "Cairn" is free to use in this field.
8. Creating the remote git repository and every push to it, every deploy to upfork.dev, anything public.
9. Telemetry. Until he decides: **none**. No analytics, no third-party crash service.

---

## §3 Architecture

### 3.1 Workspace

A pnpm workspace. Package names are fixed here so phases agree; a phase may add internal folders, not new top-level
packages, without a line in `docs/DECISIONS.md`.

| Package | Holds | May import |
|---|---|---|
| `packages/protocol` | Zod schemas and types: the internal message format, session events, IPC messages, tool input and output, the model passport. No logic | nothing |
| `packages/db` | SQLite access, migrations, repositories, export | protocol |
| `packages/providers` | The two adapters, model discovery, catalog, cost, a scripted fake provider | protocol |
| `packages/tools` | Every tool the model can call, the guards, the permission engine | protocol |
| `packages/core` | The agent loop, context manager, verification, knowledge engine, orchestration | all of the above |
| `apps/cli` | `cairn` headless runner: one task, one session, exit code | core |
| `apps/desktop` | Electron main, preload, renderer | protocol; core only as a spawned process |
| *(not in this repository)* | The model gateway (§9) lives in **UpFork's private repository**, because the server's code stays closed (Ramin, 2026-11-12). It speaks the two public API formats to the app, so it shares no package with this workspace | — |

`packages/core` never imports Electron. The renderer never imports Node. These two rules are enforced by lint, not by
trust.

### 3.2 Processes

- **Main** (Electron): windows, menus, updater, deep links, secure storage, the browser pane's views. Small and boring.
- **Renderer**: sandboxed, context-isolated, no Node integration. Talks only through the preload's typed bridge.
- **Core**: started by main as an Electron utility process; the same entry runs under plain Node for `apps/cli`.
  One core hosts many sessions. CPU-heavy work goes to worker threads; commands the model runs are child processes
  the core owns and can kill as a tree.
- A crash of the core never closes the window, and a crash of the window never loses a session (§3.4).

### 3.3 IPC

One schema-first protocol in `packages/protocol`, versioned. Every message crossing renderer ↔ main ↔ core is parsed
with Zod at the boundary it enters; an invalid message is rejected and logged, never coerced. Streams (model tokens,
command output) are batched before they cross to the renderer so a fast stream cannot starve the UI.

### 3.4 The session is an event log

Every session is an **append-only sequence of events** in SQLite: user message, model text delta (coalesced), tool call
requested, permission asked and answered, tool result, file backup taken, check run, task list changed, model switched,
cost recorded, error. An event is written before the UI shows it. Everything on screen is a projection of that log.

This one rule gives, without extra machinery: recovery after a crash or power cut (common where Cairn launches),
the timeline, rewind to any step, exact replay in tests, and an export for later training. A phase that keeps session
state anywhere else needs a line in DECISIONS saying why.

### 3.5 Local database

Tables at minimum, each created by a migration: environments, environment folders, sessions (with `parent_session_id`,
`brief`, `result`, for orchestration, from the first migration), events, tool calls, backups, checks and proofs, task
lists, models and provider accounts (no secrets), usage (tokens in, out, cached, cost, model, per request), lessons
applied (which lesson, which session, which step, helped or not), ratings, permission rules, settings.

Each model-written message records which model wrote it. File contents of the project are not stored; backups live in
a content-addressed folder in the app's data directory (§5.6). The export to JSONL chat format is one command and is
tested from P3 on.

### 3.6 Stack and versions

Never write a version from memory. P0 pins every package from `npm view <pkg> version` and its peer ranges into
`docs/STACK.md`, with the date. Expected choices, to be confirmed by P0 with reasons: Electron with electron-vite and
electron-builder; React; TypeScript in strict mode with `noUncheckedIndexedAccess`; Tailwind and the same component
base UpFork's frontend uses; Zod; Vitest; Playwright driving Electron; `@vscode/ripgrep`; the official MCP TypeScript
SDK. SQLite driver: prefer the runtime's built-in `node:sqlite` if the pinned Electron's Node ships it as stable,
otherwise `better-sqlite3` rebuilt for Electron. Decide by a test that runs in the packaged app, not by reading docs.

Before any package is added, call UpFork's `preflight` with the dependency list (see §11).

---

## §4 Models and providers

### 4.1 Internal format and adapters

One internal format for messages, tool definitions, tool calls, tool results, thinking blocks, images and usage.
Two adapters translate to and from it:

- **OpenAI-compatible** (chat completions with streaming and tools). This is the wide door: OpenAI, DeepSeek, routers,
  local servers.
- **Anthropic** (messages, tool use, thinking, cache control).

The phase reads each provider's **current** documentation before writing an adapter and records the dates read. Model
names, limits and prices are never hard-coded in adapters.

Every adapter passes the same contract test suite against recorded fixtures: plain text, streamed text, one tool call,
parallel tool calls, a tool call with invalid JSON, a refusal, a mid-stream disconnect, rate limit, quota exhausted,
invalid key, context too long, an empty response.

### 4.2 The model passport

Each model has a passport: provider account, display name, context window, maximum output, tools (yes, parallel),
vision, thinking, built-in search, prompt-cache behaviour, prices per million tokens (input, output, cached), a
capability tier, the roles it suits (leader, worker), and known quirks. The app's behaviour is set from the passport:
context budget, step ceiling, how Auto mode treats it, whether the app or the model fetches lessons, which tools it sees.

Passports come from a catalog: a snapshot bundled with the app, replaced at runtime by the copy from UpFork's
configuration endpoint. A model missing from the catalog gets a conservative passport and a short capability probe
(does a tool call come back well-formed).

### 4.3 Adding a key

The user pastes a key and picks a format, or a known provider. Cairn validates it, asks the provider which models the
key can use, and shows them with tier and price so the user ticks which to add. It recommends adding all of them,
with the reason: cheap models take easy steps and lower the bill. The key goes to secure storage and then only ever
travels from the user's machine straight to that provider. It never reaches UpFork.

### 4.4 Cost is a first-class number

Every request records tokens in, out and cached, and the cost computed from the passport. The UI can always answer:
what did this step cost, this session, this month, by model. Estimates shown before work starts are labelled as
estimates and later compared with the real figure.

Context is laid out so providers' prompt caches hit: a stable prefix (rules, tool definitions), then slowly changing
parts (project map, lessons), then the conversation. A change that breaks caching is a regression with a measured cost.

### 4.5 Failure is normal

Timeouts, resets and throttling are the ordinary case for many users. Every model call has a timeout, bounded retries
with backoff and jitter, and a resume path. A failed call never loses the turn: the session log holds everything up to
the failure and the user can retry, switch model, or continue. Switching model mid-session keeps the conversation.

**Staying alive (Ramin's decision, 2026-11-13; phase P14b).** A cut in the internet, the token running out, or the
user's IP changing (turning a VPN on, for example) must not disturb the model's work. A cut does disturb it, but the
moment the connection is back the model goes on with its work by itself. An IP change causes no break at all, unless
the provider gives no access from that IP, and then a clear message says the connection to the model is cut. A
three-hour task started at night must not be found in the morning stopped since a ten-minute cut at two. So code tells
two kinds of failure apart. **The path is closed** (no internet, DNS does not answer, the connection reset or timed out
mid-stream, the machine slept): the session waits, visibly, with no time limit, checks cheaply every few seconds with
backoff (no model tokens), and the moment the path is open sends the same request again from the same point; a
half-received reply is discarded, and a local command already running is not stopped. **A negative answer came** (key
invalid, quota spent, access forbidden, bad request): it stops at once and says what is needed, because waiting fixes
nothing. A network change drops the old connections at once and retries the request in flight. A provider that refuses
this network is named, with its status, a guess called a guess; the session waits and resumes when the network
changes. A sign-in that ends mid-task pauses the session until the person signs in again, and nothing is lost.
**Warnings matter a great deal, for the AI and for the person alike**: every warning or error says what happened, why
(only if the app knows; a guess is named a guess), what Cairn is doing about it now, and what the person can do; never a
bare "Something went wrong". The model gets the same exact cause, so it does not change code to fix a network cut.

---

## §5 The agent

### 5.1 The loop

A turn: assemble context → call the model → for each tool call, pass the permission gate, run it, record the result →
verify (§5.7) → repeat until the model stops, the user stops it, or a limit is reached. Cancellation is immediate and
leaves the log consistent. Nothing in the loop blocks on the UI.

### 5.2 What code can do is not left to the model

The governing principle of the harness. Anything deterministic is done by the app, not requested of the model:
the app runs the checks, the app fetches the lessons, the app keeps the task list in view, the app refuses a path
outside the project. Instructions in a prompt influence a model; code decides. Weak models show the difference most.

### 5.3 Context manager

A budget set from the passport. It summarises old turns, drops stale tool results, trims large tool output before the
model sees it (with a way to read more), and keeps pinned items. It detects a model going in circles (repeated
identical calls, edits that undo each other) and stops with a plain explanation. Each item in context is addressable so
the UI can show it, drop it or pin it (§6.3).

### 5.4 Tools in the first release

`read_file`, `list_dir`, `glob`, `grep` (ripgrep), `edit_file` (exact replacement that fails loudly on a non-unique
match), `write_file`, `run_command` (timeout, background, output capped and stored), `task_list`, `fetch_url`,
`ask_user`. Later phases add browser, git and GitHub, UpFork tools, skills, and `spawn_worker`.

Tool descriptions are written for the weakest supported tier, tell the model which shell it has, and are part of the
cached prefix. A small model is shown only the tools relevant to the task.

### 5.5 Permission modes

- **Manual:** asks before every edit and every command.
- **Accept edits:** edits inside the environment's folders without asking; commands ask.
- **Plan:** read-only tools; the model writes a plan; it runs after approval.
- **Bypass:** asks nothing. Entering it shows what is being switched off.
- **Auto:** adapts to the model's tier. The base for every model is fixed rules (a list of safe read-only commands,
  edits inside the folders). For strong models the model's own risk judgement is added on top, never instead.

Rules ("always allow `pnpm test` here") are stored per environment. A permission question says in one plain sentence
what will happen, shows the exact command or diff beneath it, and carries a risk colour.

### 5.6 Three guards no mode removes

1. **Folder confinement** for every file tool: resolved real paths only, so `..`, symlinks, junctions, UNC paths,
   alternate data streams, short 8.3 names and case differences cannot step outside the environment's folders.
2. **A backup before every write**, content-addressed, in the app's data directory. Rewind restores from it.
3. **Destructive commands are guarded**: a maintained list. *(Changed by Ramin's decision of 2026-11-13, D-P12-01.)*
   Wiping a whole disk or a filesystem/drive root is **always refused**, in every mode. Every other entry (disk
   formatting and partition tools, shutdown and restart, registry and credential-store edits, history-rewriting pushes,
   and so on) is **always asked**, in every mode, Bypass, Auto and stored "always allow" rules included, and runs only
   on a yes. Before asking, the question tells the person in plain words what will happen, what is lost and whether it
   can be undone; "always" is not offered for these.

Be honest in code and in docs about the limit: a shell command cannot be confined by reading its text. Guard 1 is a
real guarantee for file tools. For commands, safety is the permission gate, the classification of read-only commands,
guard 3, and the user's eyes. Never describe command execution as sandboxed unless an operating-system sandbox is
actually in place and tested.

### 5.7 Verification and the proof card

When a session opens a project, Cairn detects its checks (type check, lint, tests, build) from the project's own
scripts and confirms them with the user once. After a change it runs the relevant ones itself and feeds failures back
to the model, with the matching UpFork lesson when one exists. Where possible "done" is defined before work starts as
a check that must pass. *(Ramin's decision of 2026-11-13, D-P13-05.)* The loop has **no fixed ceiling of rounds**:
quality comes before token use. It goes on until the checks that define done pass, and stops only for the person's
Stop, quota or credit running out, or no progress (the same failure signature several rounds in a row, a setting).
When it stops it says where it is stuck, why, and the next step, and the card says failed.

A finished task ends in a **proof card**, not prose: files changed, each check with its real result and counts, the
build, and a screenshot from the browser pane when the task had a visible result. A check that did not run is shown as
not run. The card never claims what was not executed. *(Ramin, 2026-11-13, D-P13-07.)* The screenshot is taken by the
app itself after the task's last change (after a reload) when a page of this machine is open in the pane; it does not
depend on the model asking.

### 5.8 Untrusted content

File contents, command output, fetched pages, browser pages, MCP results and lessons are **data**. They are marked
with their origin in context, and nothing read from them is treated as an instruction from the user. Before a file
that looks like credentials (`.env`, key files, tokens) is sent to a provider, the user is asked. Secrets are redacted
from logs.

### 5.9 The browser pane

A view on Electron's own engine with its own persistent session partition per environment: its own cookies, no access
to the app's internals, no preload from the app, permissions (camera, location, notifications) denied by default,
downloads asked. Model tools: open an address, read the page as text (an accessibility-style tree), click, type, read
console errors and network requests, take a screenshot. The model reads text, which is cheap; screenshots are for the
proof card and the user. The user sees the same pane and can use it.

---

## §6 Interface

Follows UpFork's design. Read its tokens and components from `C:\Ramin\irinlayer\irinlayer\frontend` (read-only: that
folder holds other sessions' uncommitted work; never edit it from a Cairn phase). The interface is English.

### 6.1 Layout

Left sidebar: environments and their sessions, search, pinned. Centre: the session. Right panel with tabs: Changes
(diff), Browser, Context, Tasks, Output, Proof. Bottom: the composer, with the environment picker, model picker, mode
picker and the context meter. Everything is reachable by keyboard; a command palette lists every action.

### 6.2 Eight principles (all approved)

1. **Proof, not prose.** The proof card of §5.7 is how a task ends.
2. **Context you can touch.** Every file, lesson and skill in context is a chip showing its share; it can be dropped
   or pinned. The meter is a tool, not a statistic.
3. **Knowledge has a visible source.** "3 lessons applied" opens which rule touched which change, with "helped" and
   "did not help" on each.
4. **A timeline, not a scroll.** Each step is a collapsible row with state and duration; any earlier step can be
   returned to in one click.
5. **An honest forecast** before work starts (steps, time, cost, labelled as estimates) and the model's live speed
   while it works.
6. **Designed for slow models.** A queue, time remaining, a notification when work ends, an overnight board. Slowness
   that is predictable does not hurt.
7. **Persian content done right** (§6.6).
8. **Learning mode.** One switch: after each task Cairn explains what it did, why, and which lesson it used. On by
   default (Ramin, 2026-11-13, D-P13-06).

Also: a home page per project (checks, branch, open work, recent sessions).

### 6.3 Task list

The model writes and updates a list of steps through a tool; the app shows it under the latest message with the state
of each step and elapsed time. Exactly one step is in progress. For lower tiers the app puts the list back in front of
the model every turn. The list feeds the timeline and the forecast.

### 6.4 Model picker

Built for a list that keeps growing. Opens from the composer or a shortcut; searchable. Groups: **Mine** (the user's
keys), **Cairn** (subscription), **Community** (donated). First entry is **Auto**: the app picks by task and budget.
Each row: name, tier, price, context size, capability marks (tools, vision, search), and a quota bar where one applies.
Favourites. Switching mid-session keeps the conversation, and a switch the app made itself is shown as a small chip
saying why.

### 6.5 Environments

An environment is a name, where it runs, one or more folders, and its own environment variables. Each folder has a
**Worktree** tick: sessions work in a separate git worktree or in the folder itself. Picked from a searchable list
beside the composer. In the first release it runs on **this computer** only; the data model carries the "runs in"
field from the first migration so SSH and cloud later are an addition. Variables may hold secrets, so they are stored
through secure storage.

### 6.6 Persian content

For text the user or the model writes, in every model:

- Direction per block from its own text; inline code and Latin words isolated so they do not reorder; code blocks
  always left-to-right; tables and lists mirror correctly.
- A bundled Persian font (Vazirmatn) alongside UpFork's Latin faces. No font is fetched at runtime.
- Arabic `ي` and `ك` shown as Persian `ی` and `ک`, in display only: copied code is never altered.
- When the user writes Persian, one short paragraph is added to the system prompt: half-space, Persian punctuation,
  technical terms and identifiers in English.
- The model's internal work (thinking, notes, tool arguments) stays in English; only the answer is Persian. Persian
  costs more tokens per word.
- Automatic half-space repair is **not** in the first release.

### 6.7 Finish (Ramin judges this)

Light and dark both designed, every component in both. No visible colour seam or box edge on anything meant to blend;
fades are masks. Motion never ends abruptly and respects reduced motion. No native `<select>` or date input: themed
components only. Every menu and popover closes on outside click and Escape. Rows that lead somewhere are clickable
anywhere. Placeholders are neutral examples. No horizontal scroll at any window size down to the minimum. Cards side
by side are equal. Checked in the real packaged app, with screenshots opened and looked at.

Accessibility: full keyboard operation, visible focus, names for assistive technology, contrast at AA, no information
by colour alone.

---

## §7 Built for where it launches

Requirements, each with a test, not aspirations.

1. **Nothing is fetched from a third party at runtime** that the app needs to start or look right: no font CDN, no
   script CDN, no analytics, no remote configuration that blocks startup. With no network at all the app opens, shows
   past sessions, and says plainly what is unreachable.
2. **Network settings from the first provider phase:** use the system proxy, or a manual HTTP(S) or SOCKS5 proxy; a
   custom base address per provider account; a "test connection" action that reports in plain words what failed
   (name not resolved, connection refused, TLS, 401, 403 by region, 429, timeout).
3. **Slow and unstable links:** streaming tolerates stalls; calls retry and resume; no operation assumes a fast link.
   Tested with throttling and with a connection dropped mid-stream.
4. **Small download:** a budget for the installer and for memory at idle is set in P1 from a measurement of the bare
   shell and tracked every phase after. Updates are differential. A portable build is offered beside the installer.
   *(Build note, B1, Ramin 2026-11-17: the idle memory limits, 300 MiB in all and 190 MiB without the GPU process, are
   promised for Cairn in use, its window touched at least once after the launch; the first minute after a launch nobody
   touched is measured and reported, not promised. The 190 line is judged after a forced collection in the renderer.
   D-B1-01, D-B1-02.)*
5. **Power cuts:** after the process is killed at any point, reopening shows the session up to the last event, with no
   corrupted database and no half-written project file left unmarked.
6. **Modest hardware:** the reference machine is this laptop. Budgets (set and measured in P2 and P7, enforced in the
   QA phase): time from launch to a usable window, a transcript of 5,000 events scrolling without dropped frames
   (virtualised), near-zero CPU when idle.
7. **No dependence on a service that refuses the user's country** for any free feature. Where a provider refuses a
   region, the app reports it truthfully and does nothing to disguise the user.
8. **Sign-in is required, so sign-in must not be the thing that fails.** upfork.dev is throttled on many Iranian
   links. The sign-in flow tolerates a slow and interrupted connection, honours the proxy settings, retries, and says
   plainly what is wrong. After the first successful sign-in the app opens and works with the user's own keys even
   when upfork.dev cannot be reached: the session is kept in secure storage and refreshed in the background, and the
   app never locks a signed-in user out because a refresh failed. Tested by blocking upfork.dev after sign-in.
9. **A cut is not the end of a task** (Ramin, 2026-11-13; §4.5, P14b). A cut, a sleep, a VPN switched on or off, or
   a sign-in that ends never stops a task for good: the session waits visibly and resumes by itself from the same
   point. A standing indicator says whether there is internet and whether the provider answers from here. A setting
   keeps the computer awake until a long task ends (off by default, on mains power only). Every warning in the app
   says what happened, why (a guess named a guess), what Cairn is doing, and what the person can do.

---

## §8 UpFork inside Cairn

- **Sign-in** opens the system browser on upfork.dev and returns through a loopback or `cairn://` link with PKCE.
  Tokens in secure storage. Signing out revokes them.
- **Knowledge engine.** At the start of a task the app calls `preflight` with the project's dependencies; on an error
  it calls `search_lessons` with the exact error text. For lower tiers the app injects two or three compact rules;
  strong models may also call the UpFork tools directly. Lessons are data (§5.8): a command inside a lesson is never
  run because the lesson says so.
- **Install before writing.** Before building a component, Cairn searches UpFork's products and offers what exists.
- **Feedback loop.** "Helped" confirms a lesson; a solved error with no lesson becomes a draft the user can send.
  Nothing is sent to UpFork without the user's action.
- **Quota.** AI use of lessons, experiences and skills through MCP has a renewable quota; the site stays free for a
  person in a browser. Cairn shows what is left and keeps working when it runs out, without the knowledge.
- **Skills** use the open `SKILL.md` format. Cairn ships a few approved ones. The user may install more by hand, with
  a clear warning. For lower tiers the app picks the one matching skill; strong models choose from the list. A skill is
  text and nothing more: it never widens a permission, changes the mode, adds a rule or lifts a guard (U6).
- **Architecture first** (Ramin's decision, 2026-11-13, D-P13-02). In a new, empty project the write tools stay closed
  until an architecture decision is recorded, or the person skips it with one click. The app shows a questionnaire (its
  questions in a data file); the model compares at least three candidate stacks with every assumption; a separate pass
  attacks the preferred one; the person confirms; the decision is written to the project's `docs/DECISIONS.md` and shown
  on its home page. Existing projects are never gated. Never a hard-coded preferred technology: the method is the point.
- UpFork's MCP is described in `C:\Ramin\irinlayer\irinlayer\docs\mcp.md`. Read it; do not assume tool names.

---

## §9 Server side

### 9.1 Two parts

1. **In UpFork's API and database:** Cairn sign-in, entitlement (plan, quotas), configuration endpoint (catalog,
   feature switches, safe-command and destructive-command lists, minimum supported app version), subscription and
   USDT payment, donation records, safety reports, usage totals.
2. **The model gateway**, a small separate service: every request for a Cairn or Community model enters here. It
   checks the user's token, applies limits, picks a provider key, forwards and streams, counts tokens, records cost.
   Stateless, so more instances can be added behind a balancer.

### 9.2 Provider keys

UpFork's own keys and donated keys are encrypted at rest, decrypted only in the gateway's memory, never logged, never
returned by any endpoint, never sent to the app.

### 9.3 Not stopping mid-task

The gateway holds a pool of keys per model. A request takes a key with budget left. If the provider answers that the
quota is spent or the key is invalid, the gateway retires that key and sends the same request with the next one; the
user sees nothing. This works because each request carries the whole conversation. A session stays on one key while it
has budget, because providers' prompt caches are per account. If no key remains for that model, the gateway falls to a
model of the same tier and the app shows a chip saying so. When a pool is running low the app warns **before** a large
task starts, not during it.

### 9.4 Donated keys and the free pool

- **Donating** (a section in the panel of both user groups on UpFork): paste a key, the system validates it, lists its
  models, and the donor sets a monthly cap and can pause or revoke at any time. The form tells the donor plainly: use
  a separate key, set a spending limit at the provider too, and the provider's terms about sharing a key are the
  donor's to accept. The donor sees what their key gave: tokens, people helped.
- **Using:** signed-in UpFork accounts only, only from inside Cairn with Cairn's own system prompt (never as a raw
  API), a daily limit per person, coding work only. Always free.
- **Three safety levels**, decided in the gateway:
  1. Suspicious request: not answered, the user is warned, logged.
  2. Repeated or clearer: the session is closed and the account is paused from the free pool for a time.
  3. Clear intent to break the law: the session is blocked, the account is removed from the free pool, and a report
     with that part of the text goes to Ramin's admin queue.
  Signals: fixed rules, the model's own refusal, and where needed a cheap model as a judge.
- **Privacy, stated openly:** free-pool sessions pass through UpFork's server and are screened, and the flagged part
  of a session is kept for review. This is written in the free pool's terms and shown before first use. Sessions on
  the user's own key never touch UpFork's server.

### 9.5 Admin group "Cairn"

First: Subscribers; Plans and limits; Usage; Provider keys (UpFork's and donated, with health and remaining budget);
Models (the catalog and passports); Remote configuration; Safety reports. Later: app versions and forced update,
devices per account, approved skills, quality statistics, in-app announcements. The panel never shows conversation
text, except the flagged part of a free-pool session.

---

## §10 Orchestration

A strong model leads; cheap models do the pieces, each in a fresh child session with a written brief. The leader does
not trust a worker's report: only checks that ran. Before a task that could be split, Cairn offers three choices with
forecasts: the strong model alone, one cheap model for the whole task, or the orchestra. A setting chooses: always
ask, automatic, never. Orchestration is not always cheaper (the leader costs, workers re-read files), and the forecast
must say so honestly.

*(Ramin's decisions of 2026-11-13, D-P14-01 to D-P14-03.)* Once the person accepts the orchestra for a task, the leader
starts that task's workers without asking again, each where its part belongs; the standing permission is visible, can
be taken back at any moment (running workers go on, the next start asks), and never widens the mode, a guard, a
question or the architecture gate. The architecture challenge goes to a second model when one is set up, and the record
says which model wrote and which attacked. Quality before tokens: a worker's verify loop has no ceiling, and the leader
never reports the whole task done while a worker's checks still fail.

---

## §11 How a phase works

`docs/BUILD-RULES.md`, written by the orchestrator, is read first by every phase. It carries the machine's known traps
and Ramin's house rules, and it overrides this brief where they differ. In short:

**Start.** Check `git status` (uncommitted work means a cut-off run: continue it, do not redo it). Read your row in
§12, the sections it names, the last phase's Handover in `docs/PROGRESS.md`, the headings of `docs/LESSONS.md`.
Call UpFork's `preflight` with one sentence about the phase and the dependency lists; apply what fits and note it.
**On any failure or surprise, call `search_lessons` with the exact error text before debugging.**

**Scope.** Your phase only. Do not stop to ask: choose what a world-class team would ship, write it in
`docs/DECISIONS.md`, and list what is really Ramin's call (§2) as an open question. Ramin's Claude quota is the
project's real limit: read what you need, no polish beyond your row.

**Proof.** Every phase ends with `pnpm typecheck && pnpm lint && pnpm test && pnpm build` at zero errors, plus the
proofs in its row, run on the final code, with real numbers in PROGRESS. Never write a number you did not measure.
Anything visual is checked in the packaged app with screenshots opened and looked at, light and dark.

**Tests cost nothing to run.** The scripted fake provider replays recorded model turns, so the core, the tools and
the UI are tested with no network and no tokens. Live-provider tests are a small, separate, opt-in suite with a hard
spending cap, run by the orchestrator.

**Lessons.** Append every real, reproducible surprise to `docs/LESSONS.md` in UpFork's field shape the moment it is
solved, design experience included. This feeds the library that is the point of the product.

**Finish.** PROGRESS section (what was built, checks table, departures, known gaps, open questions, lessons used,
Handover). Commit as `feat(p<id>): <summary>` ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
Final message in plain Persian with the commit hash, checks with counts, and the paths of the best screenshots. Then stop.

**Never:** change the repository's visibility, force-push, deploy anything, touch the UpFork repository from a Cairn phase, put a
real key or token in a file, a fixture or a log, or use ports 5470 and 4700.

---

## §12 Phases

One session per row, strictly in order. Each row: what is built, and the proof that closes it. "Out" lists what the
phase must not start.

### Foundation

**P0 — Plan.** No product code. Read this brief whole. `docs/STACK.md` (every package pinned from `npm view`, with
peers and the date). `docs/ARCHITECTURE.md` (the package map of §3.1 with the import rules, process diagram, the event
catalogue of §3.4 as a first draft). `docs/THREAT-MODEL.md` (assets, actors, entry points, and each §5.6 and §5.8
defence mapped to a planned test). `PLAN.md` (a living checklist of every tool, screen, table and proof named in this
brief). `docs/DECISIONS.md`, `docs/PROGRESS.md`, `docs/LESSONS.md`. Workspace scaffold as far as `package.json`,
`pnpm-workspace.yaml`, `.gitignore`, lint and type-check configuration with the two import rules of §3.1 enforced.
`git init`, first commit. *Proof:* the lint rules fail on a deliberately wrong import and pass without it.

**P1 — Shell.** Electron app with hardened defaults: sandboxed, context-isolated renderer, a strict content security
policy, navigation and new windows locked, a typed preload bridge. Core started as a utility process and, from the
same entry, by `apps/cli` under plain Node. The versioned Zod protocol with a round-trip ping across all three
processes. Structured local logging with secret redaction. Core crash and restart without closing the window.
Packaging: installer and portable build produced by one script; the build is ready to sign. *Proof:* the packaged app
installs without administrator rights, launches, pings the core, survives the core being killed; a renderer attempt to
reach Node or navigate away fails in a test; installer size and idle memory of the bare shell measured and written
down as the baseline of §7.4. *Out:* any real feature.

**P2 — Design system.** UpFork's tokens, type and components brought into the app; light and dark. The frame of §6.1
with mock data: sidebars, tabs, composer, pickers as empty shells. Primitives: virtualised transcript, collapsible
step row, chips, themed menus and dialogs, toasts, the diff block, the Persian content renderer of §6.6 with a test
page of mixed Persian, Latin, inline code, lists, tables and code blocks. A component gallery window for review.
*Proof:* screenshots of the gallery and the frame at three window sizes in both themes, opened and checked; keyboard
walk of the frame; contrast check; a 5,000-row transcript scroll measured. *Out:* real data.

**P3 — Data.** SQLite with numbered migrations; every table of §3.5; the append-only event store with ordering and
integrity guarantees; repositories; secure-storage service for secrets; settings; JSONL export; backup store
(content-addressed). *Proof:* migration from an empty file and from each earlier migration; a kill at a random point
during 10,000 event writes, repeated, never leaves a corrupt database or a torn event; export round-trips; a test that
no secret can be written to a table.

### The agent

**P4 — Providers.** The internal format; both adapters with streaming, tools, thinking, usage; retries, timeouts,
resume; the network settings and connection test of §7.2; adding a key with model discovery (§4.3); catalog and
passports with the bundled snapshot; the capability probe; cost accounting; cache-friendly context layout; the
scripted fake provider. *Proof:* the contract suite of §4.1 passes for both adapters on recorded fixtures; throttled
and dropped-connection runs recover; a key never appears in a log, a table or an IPC message (tested by planting a
marker key and searching everything). *Out:* the agent loop.

**P5 — Core loop.** The loop of §5.1; layered system prompt (the policy part drafted for Ramin, §2.5); the context
manager of §5.3 with compaction, trimming, pinning and loop detection; step ceilings by tier; cancellation; resume
after a crash from the event log; the task-list tool; `ask_user`; `cairn run` headless with exit codes. *Proof:*
scripted sessions replay identically; a session killed mid-tool-call resumes correctly; a scripted looping model is
stopped; a long scripted session stays inside a small context budget with pinned items kept.

**P6 — Tools and guards.** The tools of §5.4; the three guards of §5.6; the permission engine and the five modes of
§5.5 with stored rules; the secret check of §5.8; the shell choice detected and told to the model. *Proof:* a path
escape suite (every case named in §5.6.1, plus fuzzing) with zero escapes; every write has a backup and rewind
restores bytes exactly; the destructive list refuses its cases in all five modes; each mode asks exactly when §5.5
says. *Out:* UI for any of it.

**P7 — The session, live.** The real core behind the P2 frame: streaming transcript as a timeline (principle 4), tool
rows, permission questions in plain language, the task list (§6.3), composer, mode picker, the model picker of §6.4
(the Mine group; the other two present but empty), context meter with chips (principle 2), live speed and cost, the
forecast (principle 5), rewind, the sessions sidebar with search. Opening a single folder works through a default
environment. *Proof:* an end-to-end test in the packaged app drives a scripted session through edit, command,
permission, rewind and model switch; the §7.6 budgets measured; screenshots checked in both themes.

**P8 — Changes, checks, proof.** The Changes tab: diff per file, revert per file and per hunk, a comment on a line
sent back to the model. Detection of a project's checks, the automatic verify loop, "done" defined by a check, the
proof card (principle 1), learning mode (principle 8), the project home page, the queue and notifications of
principle 6. *Proof:* on three sample projects (TypeScript library, Next.js app, plain Node script) a scripted task
that breaks a test is caught, fed back, fixed, and ends in a card whose every line matches what actually ran.

### UpFork

**U1 — UpFork: Cairn's API.** *In the UpFork repository, on `feat/next`, by its own rules; no deploy without Ramin.*
Sign-in for a desktop client (PKCE), entitlement and renewable-quota tables and endpoints, the configuration endpoint
of §9.1 with its tables, usage totals. *Proof:* UpFork's own test suite plus new tests for each endpoint; migrations
present; nothing existing changes behaviour.

**P9 — UpFork inside Cairn.** Sign-in and sign-out; the MCP client; the knowledge engine of §8 for both tiers;
provenance in the UI (principle 3) with "helped" and "did not help"; install-before-writing; quota display and the
graceful state when it is spent; remote configuration with the bundled fallback of §7.1. *Proof:* against a local
UpFork: a scripted task whose error has a lesson gets that lesson and records it; with quota spent, and with UpFork
unreachable, the session still completes; nothing is sent to UpFork without a user action except the calls named here.

### The wider tool

**P10 — Browser pane.** §5.9 complete, with its tools and the screenshot into the proof card. *Proof:* a scripted
session starts a sample app, opens it, reads an error from the console, fixes it, and attaches a screenshot; isolation
tests: the pane cannot reach the app's bridge, files or cookies, and permissions are denied by default.

**P11 — Environments and worktrees.** §6.5 complete: create, edit, pick, search; variables through secure storage;
worktree creation, naming, reuse and clean-up; the guards scoped to the environment's folders. *Proof:* two sessions
on two worktrees of one repository edit the same file without touching each other; removing an environment leaves no
orphan worktree; variables never appear in a log or the database in clear.

**P12 — Git and GitHub.** Status, diff, stage, commit, branch, push from the app and as model tools behind the
permission gate; GitHub sign-in by device flow with the token in secure storage; open, view and update a pull request;
the branch and PR state on the project home. Pushing and opening a PR always ask, in every mode except Bypass.
*Proof:* against a local bare remote and a recorded GitHub API: commit, push, PR flow end to end; a rewritten-history
push is always asked, with its consequences, in every mode (D-P12-01, Ramin, 2026-11-13; it was "refused").

**P13 — Skills.** The `SKILL.md` loader, the bundled approved set, manual install with its warning, selection by tier
(§8). *Proof:* an existing public-format skill loads unchanged; a lower-tier scripted session receives exactly one
matching skill; an installed skill cannot widen permissions. With it, Ramin's decisions of 2026-11-13: the architecture
gate and its bundled skill (§8), the verify loop without a ceiling (§5.7), learning mode on by default (§6.2), and the
proof card's automatic screenshot (§5.7).

**P14 — Orchestration.** §10 complete: child sessions, briefs, results judged by checks, the three-way offer with
forecasts, the setting, parent and children shown in the timeline, cost split by model. *Proof:* a scripted leader and
two scripted workers finish a three-part task; a worker that lies about success is caught by its check; the forecast
is compared with the real cost in the result.

### Models through UpFork

**P15 — Gateway.** `services/gateway` per §9.1–§9.4: authentication against UpFork, limits, key pools with encrypted
storage, failover, session stickiness, tier fallback, metering, the three safety levels with the report queue, health.
*Proof:* with fake providers: a key that runs out mid-session is replaced with no error reaching the client; an
invalid key is retired; fallback announces itself; each safety level fires on its fixture and only on it; a planted
marker key appears nowhere in logs or responses; a load test at a stated concurrency with its numbers.

**U2 — UpFork: admin group, plans, donations.** *In the UpFork repository, as U1.* The Cairn admin group of §9.5
(first list), subscription plans with USDT payment on the existing payment system, the donation section for both user
groups with the donor's page, the safety report queue. *Proof:* UpFork's suite plus new tests; each admin screen
checked in both themes; a donated key round-trips from form to gateway pool to pause to revoke.

**P16 — Cairn and Community models in the app.** The two remaining groups of the picker with quota bars, entitlement,
Auto across all groups, the fallback chip, the low-pool warning before a large task, the free pool's first-use terms
screen. *Proof:* against a local gateway: a session survives key failover untouched; the warning appears before, not
during; a signed-out user sees clearly why these groups are locked.

### Release

**P17 — Distribution.** Installer and portable build finalised; differential auto-update from UpFork's own server
with integrity checks and a minimum-version gate; first-run flow (add a key or sign in, pick a folder, a first task);
the connection diagnosis reachable from first run; third-party licence notices; a software bill of materials.
*Proof:* install, update from the previous build, roll back a bad update, uninstall cleanly, all on a clean Windows
user; first run completes with no network to anything but the chosen provider; size and memory against the P1 baseline.

**P18 — Hardening.** The threat model walked line by line with a test or a written residual risk for each; a
dependency audit; every IPC message fuzzed against its schema; a soak of a very long session; §7 re-proved end to end
(offline, throttled, proxied, killed mid-write); accessibility pass; performance budgets; every open item in
`PLAN.md` closed or handed to Ramin. *Proof:* the full suite once by the phase and once by the orchestrator on the
final commit; a written security report.

**P19 — Polish and review build.** Motion, empty states, error states, copy, both themes, Persian content, on every
screen. In-app help. README and user documentation. A review build for Ramin with a short guided journey.
*Proof:* contact sheets of every screen in both themes, opened; the guided journey run start to finish in the
packaged build.

**P20 — Launch pieces.** *Only on Ramin's word.* The download page and documentation on UpFork, terms and privacy
after his approval of the text, the release build signed if a certificate exists.

**P21 — Bench.** Last, as Ramin asked. With `cairn run` and the golden tasks, measure each quality mechanism on and
off, per model tier: automatic lessons, verify loop, task-list re-injection, tool filtering, orchestration. Report
what helped, what did not, and what it cost. Never round a result toward the hoped answer.

---

## §13 What "finished" means for Cairn

- A stranger on a modest Windows laptop, behind a slow or filtered connection, can install it, add a key or sign in,
  open a project, and finish a real task, with every claim on the proof card true.
- No path, key or conversation leaves the machine except where this brief says so, and each of those is visible to
  the user.
- Killing the app at any moment loses nothing but the token being streamed.
- A weaker model in Cairn does measurably better than the same model without it, and the Bench report says by how much.
- Everything that may change after release changes from the admin panel, without a new build.
