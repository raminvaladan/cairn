/**
 * Cairn's versioned IPC protocol (brief §3.3). Schemas and types only, no logic.
 *
 * Three hops, each parsed with Zod where the message enters:
 *   renderer ──(preload bridge, ipc)──▶ main ──(utility process port)──▶ core
 * Every schema is strict: an unknown key, a wrong type or a wrong version is a rejection, never a coercion.
 */
import { z } from "zod";
import { Ulid } from "./events.js";

// The session event catalogue (brief §3.4), built in P3 and written mostly in P5.
export * from "./events.js";
// The internal model format, the model passport, network settings and the catalog (P4).
export * from "./model.js";
// The browser pane (P10).
export * from "./browser.js";
export * from "./environments.js";
export * from "./git.js";
export * from "./skills.js";
export * from "./memory.js";
export * from "./knowing.js";
export * from "./upfork.js";
export * from "./claims.js";
import { GitOpResults, GitOps } from "./git.js";
import { ArchitectureRecord, SkillOpResults, SkillOps } from "./skills.js";
import { UpForkOpResults, UpForkOps } from "./upfork.js";
import { MemoryOpResults, MemoryOps } from "./memory.js";
import { KnowingOpResults, KnowingOps } from "./knowing.js";
import { BrowserDownloadAsk, BrowserReveal, BrowserState, BrowserStateReply, CoreBrowserCall, CoreBrowserResult, type PaneBounds } from "./browser.js";
import { ApiFormat, ConnectionReport, ContextWindowSource, ImageMediaType, ModelPassport, ModelPrices, NetworkSettings, ProviderFailure } from "./model.js";
import { CheckKind, EventEnvelope, Mode, QueueWhen, Sha256 } from "./events.js";
import { EnvironmentSave, EnvironmentView, FolderView, RemovalPlan, RemovalReport, VariableValue } from "./environments.js";

/** Bumped on any incompatible change. A peer that sees another number refuses the message. */
export const PROTOCOL_VERSION = 1 as const;

const v = z.literal(PROTOCOL_VERSION);
/** Request ids are short opaque strings made by the sender. */
const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);

// ─── Core identity, carried by hello and pong ──────────────────────────────────────────────────────────────────

export const CoreInfo = z.strictObject({
  /** `@cairn/core`'s version. */
  version: z.string().min(1).max(32),
  pid: z.number().int().positive(),
  /** `electron` when started by main as a utility process, `node` when started by `apps/cli`. */
  runtime: z.enum(["electron", "node"]),
  nodeVersion: z.string().min(1).max(32),
});
export type CoreInfo = z.infer<typeof CoreInfo>;

// ─── main → core ───────────────────────────────────────────────────────────────────────────────────────────────

export const CorePing = z.strictObject({ v, kind: z.literal("ping"), id, sentAt: z.number() });
/** Diagnostic: runs the `node:sqlite` probe of docs/STACK.md inside the core (P1). Not reachable from the renderer. */
export const CoreProbeSqlite = z.strictObject({ v, kind: z.literal("diag.sqlite"), id, dir: z.string().min(1).max(1024) });

/** A 64-character lower-case hex SHA-256 / 32-byte key. */
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * The master key of secure storage (P4, D-P4-07). Main protects a 32-byte key with Electron `safeStorage` and gives it
 * to each core process **once**, right after the core's hello; the core keeps it in memory and builds the encryptor
 * of the `secrets` table from it. No later message carries it. Never logged.
 */
export const CoreUnlock = z.strictObject({ v, kind: z.literal("secure.unlock"), id, keyHex: hex64 });

const dir = z.string().min(1).max(1024);
const accountId = z.string().min(1).max(64);

/**
 * What the person submits to add a key (brief §4.3). `apiKey` crosses renderer → main → core exactly once, in this
 * message, and is never sent back: the core stores it encrypted and only ever puts it in a request to that provider.
 */
export const AddAccountInput = z.strictObject({
  /** A catalog provider id (`openai`, `anthropic`) or `custom`. */
  provider: z.string().regex(/^[a-z0-9-]{1,64}$/),
  format: ApiFormat,
  label: z.string().min(1).max(100),
  /** The provider's base address including its version path; empty means the catalog's default. */
  baseUrl: z.string().max(500),
  apiKey: z.string().min(1).max(4096),
});
export type AddAccountInput = z.infer<typeof AddAccountInput>;

export const CoreProvidersList = z.strictObject({ v, kind: z.literal("providers.list"), id, dir });
export const CoreProvidersAdd = z.strictObject({ v, kind: z.literal("providers.add"), id, dir, input: AddAccountInput });
export const CoreProvidersTest = z.strictObject({ v, kind: z.literal("providers.test"), id, dir, accountId });
export const CoreProvidersSetModels = z.strictObject({
  v,
  kind: z.literal("providers.models.set"),
  id,
  dir,
  accountId,
  modelKeys: z.array(z.string().min(1).max(200)).max(1000),
});
export const CoreProvidersRemove = z.strictObject({ v, kind: z.literal("providers.remove"), id, dir, accountId });
export const CoreNetworkGet = z.strictObject({ v, kind: z.literal("settings.network.get"), id, dir });
export const CoreNetworkSet = z.strictObject({ v, kind: z.literal("settings.network.set"), id, dir, settings: NetworkSettings });
/** Main's answer to the core's {@link CoreProxyResolve}: Chromium's proxy rules for that URL (`"PROXY h:p; DIRECT"`). */
export const CoreProxyResolved = z.strictObject({ v, kind: z.literal("net.proxy.resolved"), replyTo: id, rules: z.string().max(2000) });

/**
 * The interface theme the person chose (P2b): follow Windows, or always light, or always dark. Stored by the core in
 * the settings service (`@cairn/db`, key `appearance.theme`); main applies it as `nativeTheme.themeSource`.
 */
export const ThemeChoice = z.enum(["system", "light", "dark"]);
export type ThemeChoice = z.infer<typeof ThemeChoice>;

/** Read the stored theme choice from the data directory's database ("system" when none was ever chosen). */
export const CoreThemeGet = z.strictObject({ v, kind: z.literal("settings.theme.get"), id, dir: z.string().min(1).max(1024) });
/** Store a theme choice. */
export const CoreThemeSet = z.strictObject({
  v,
  kind: z.literal("settings.theme.set"),
  id,
  dir: z.string().min(1).max(1024),
  theme: ThemeChoice,
});

// ─── Sessions (P5): the agent loop, driven by the CLI now and by the window in P7 ─────────────────────────────────

const sessionId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
export const ReasoningChoice = z.enum(["default", "low", "medium", "high"]);
const modelRef = z.strictObject({ accountId, modelKey: z.string().min(1).max(200) });
const messageAttachments = z.array(z.strictObject({
  name: z.string().min(1).max(256),
  // Base64 of one file: up to 10 MiB of bytes (D-P19-11).
  data: z.base64().max(14 * 1024 * 1024),
})).max(5).optional();
export type MessageAttachment = NonNullable<z.infer<typeof messageAttachments>>[number];

/**
 * What to do with a session. `start` opens one and runs its first turn; `send` is a new message; `continue` goes on
 * with no new message (after a limit, a failure, a cancel), optionally on another model; `answer` answers the
 * pending `ask_user` question; `resume` reopens a session after the core stopped and finishes what was open.
 */
export const SessionAction = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("start"),
    title: z.string().min(1).max(400),
    autoTitle: z.boolean().optional(),
    model: modelRef,
    autoModel: z.boolean().optional(),
    folders: z.array(z.string().min(1).max(4096)).max(64),
    /** P11: run in this environment (its folders, worktrees and variables); `folders` is then ignored. */
    environmentId: z.string().min(1).max(64).optional(),
    openingId: z.string().min(1).max(128).optional(),
    mode: Mode,
    text: z.string().min(1).max(1_000_000),
    attachments: messageAttachments,
  }),
  z.strictObject({ action: z.literal("send"), sessionId, openingId: z.string().min(1).max(128).optional(), text: z.string().min(1).max(1_000_000), attachments: messageAttachments }),
  z.strictObject({ action: z.literal("continue"), sessionId, openingId: z.string().min(1).max(128).optional(), switchTo: modelRef.optional(), reason: z.string().max(2000).optional() }),
  z.strictObject({ action: z.literal("answer"), sessionId, text: z.string().max(100_000) }),
  z.strictObject({ action: z.literal("resume"), sessionId }),
  z.strictObject({ action: z.literal("resume_work"), sessionId, workId: Ulid }),
  /** SP2 (Ramin's answer to SP1's question 2): run every confirmed check now, whole, on the current files; a new card. */
  z.strictObject({ action: z.literal("checks"), sessionId }),
]);
export type SessionAction = z.infer<typeof SessionAction>;

/** Run a session action. The core answers `session.accepted`, streams `session.event`s, then one `session.outcome`. */
export const CoreSessionRun = z.strictObject({
  v,
  kind: z.literal("session.run"),
  id,
  dir,
  run: SessionAction,
  /** `wait`: an `ask_user` question waits for `answer` in this run; `stop`: the run ends with `needs_user` (headless). */
  onQuestion: z.enum(["wait", "stop"]),
});
/** Stop the session's running turn now. Its run's outcome then says `cancelled`. */
export const CoreSessionCancel = z.strictObject({ v, kind: z.literal("session.cancel"), id, sessionId });

// ─── Session operations (P7): what the window reads and changes besides running a turn ──────────────────────────

/** Where a session stands, as the sidebar and header show it (derived from its log). */
export const SessionState = z.enum(["new", "running", "waiting", "interrupted", "done", "stopped", "failed", "cancelled"]);
export type SessionState = z.infer<typeof SessionState>;

export const SessionSummary = z.strictObject({
  id: sessionId,
  title: z.string().max(400),
  environmentId: z.string().max(64).nullable(),
  environmentName: z.string().max(200),
  folders: z.array(z.string().max(4096)).max(64),
  /** P11: the person's own folder behind each of `folders` (the same path where no worktree is used). */
  sources: z.array(z.string().max(4096)).max(64).optional(),
  /** P11: the worktree branch of each worktree folder. */
  branches: z.array(z.string().max(300)).max(64).optional(),
  mode: Mode,
  modelId: z.string().max(200),
  selectedModelId: z.string().max(200).optional(),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
  lastSeq: z.number().int(),
  state: SessionState,
  pinned: z.boolean(),
  /** Messages queued to send when the session's turn ends (P8, principle 6). */
  queued: z.number().int().nonnegative().optional(),
  /** Q1 (item 32.8): question cards still open (a quiet badge while the work goes on; a notification only when it stopped). */
  asking: z.number().int().nonnegative().optional(),
  /** The last proof card's verdict, for the overnight board (P8). */
  verdict: z.enum(["done", "failed", "not_verified"]).optional(),
  /** How long the last finished turn took, ms. */
  lastTurnMs: z.number().nonnegative().optional(),
  /** P14: the leader's session when this one is a worker (a child session). */
  parentSessionId: z.string().max(64).optional(),
  /** ST1 (item 31): archived, when and by whom (the person, or Cairn after the days the person set); not in the sidebar, found by search. */
  archived: z.strictObject({ at: z.string().max(40), by: z.enum(["person", "auto"]) }).optional(),
});
export type SessionSummary = z.infer<typeof SessionSummary>;

/**
 * ST1 (item 30): the settings a person exports to a file and imports on another computer. Never a key, a token, a
 * password, a sign-in or an account: only the choices listed in the core's settings list (each checked on import).
 * A project's choices are filed under its folder's path, since its id differs from one computer to the next.
 */
export const SETTINGS_FILE_KIND = "cairn-settings";
export const SettingsFile = z.strictObject({
  kind: z.literal(SETTINGS_FILE_KIND),
  version: z.literal(1),
  exportedAt: z.string().max(40),
  general: z.record(z.string().max(100), z.unknown()),
  projects: z.array(z.strictObject({ folder: z.string().max(4096), name: z.string().max(200), settings: z.record(z.string().max(100), z.unknown()) })).max(1000),
});
export type SettingsFile = z.infer<typeof SettingsFile>;

/** A context item as a chip shows it (brief §6.2 principle 2): what it is, its size, and whether it is in. */
export const ContextItemView = z.strictObject({
  id: z.string().max(200),
  kind: z.enum(["user", "assistant", "result", "summary"]),
  /** What the chip says: a file path, a command, "Your message", ... */
  label: z.string().max(400),
  /** The tool behind a result (`read_file`), when there is one. */
  tool: z.string().max(64).optional(),
  tokens: z.number().int().nonnegative(),
  pinned: z.boolean(),
  state: z.enum(["in", "trimmed", "dropped", "summarised"]),
  /** How the result's call ended (P8): `refused` means it did not run, so no file content is in context. */
  status: z.enum(["ok", "failed", "refused"]).optional(),
});
export type ContextItemView = z.infer<typeof ContextItemView>;

/** One file of a change as a unified diff, computed by the core from the backup store (exact bytes, D-P7-04). */
export const FileDiff = z.strictObject({
  path: z.string().max(4096),
  diff: z.string().max(2_000_000),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  /** Why no line diff is shown (binary, too large, contents no longer available). */
  note: z.string().max(400).optional(),
});
export type FileDiff = z.infer<typeof FileDiff>;

/** A check of a project (brief §5.7): what it is, the command, and where Cairn found it (P8). */
export const CheckSpec = z.strictObject({
  kind: CheckKind,
  command: z.string().min(1).max(4096),
  /** Where it came from, in words: `package.json script "test"`, `tsconfig.json`. */
  source: z.string().max(400),
  /**
   * SP2 (Ramin's answer to SP1's question 3): the person marked this check timing-sensitive (a time or a budget it
   * asserts would mislead on battery or a busy machine). Off by default, set only by the person: Cairn never guesses.
   * A marked check is held when the machine guard warns, and Cairn asks once; an unmarked one always runs.
   */
  timingSensitive: z.boolean().optional(),
});
export type CheckSpec = z.infer<typeof CheckSpec>;

/** An environment's checks: what Cairn found, and what the person confirmed (once per environment, stored). */
export const TimingSuggestion = z.strictObject({ kind: CheckKind, command: z.string().max(4096), reason: z.string().min(1).max(300) });
export type TimingSuggestion = z.infer<typeof TimingSuggestion>;

export const ChecksView = z.strictObject({
  timingSuggestions: z.array(TimingSuggestion).max(4).optional(),
  environmentId: z.string().max(64).nullable(),
  detected: z.array(CheckSpec).max(16),
  /** Null until the person confirms; an empty list means they confirmed "no checks". */
  confirmed: z.array(CheckSpec).max(16).nullable(),
  confirmedAt: z.string().max(40).optional(),
  /** The package manager the commands use, and why (`pnpm-lock.yaml`). */
  manager: z.string().max(200).optional(),
});
export type ChecksView = z.infer<typeof ChecksView>;

/** One line of a hunk as the Changes tab shows it. */
export const HunkLine = z.strictObject({
  kind: z.enum(["=", "-", "+"]),
  text: z.string().max(100_000),
  oldLine: z.number().int().positive().optional(),
  newLine: z.number().int().positive().optional(),
});
export const HunkView = z.strictObject({
  index: z.number().int().nonnegative(),
  header: z.string().max(200),
  lines: z.array(HunkLine).max(50_000),
});
export type HunkView = z.infer<typeof HunkView>;

/** A file the session changed, from its state before the session's first change to its state now (P8). */
export const FileChange = z.strictObject({
  path: z.string().max(4096),
  status: z.enum(["added", "modified", "deleted", "unchanged"]),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  hunks: z.array(HunkView).max(10_000),
  /** The file's hash now (null: it does not exist), which a revert must still match. */
  currentHash: Sha256.nullable(),
  /** Why no hunks are shown (binary, too large, changed outside the session, contents no longer available). */
  note: z.string().max(400).optional(),
  /** How many steps of the session changed it. */
  steps: z.number().int().nonnegative(),
});
export type FileChange = z.infer<typeof FileChange>;

/** A project's home page (brief §6.2): its checks, branch, open work and recent sessions (P8). */
export const HomeView = z.strictObject({
  environmentId: z.string().max(64),
  name: z.string().max(200),
  folders: z.array(z.string().max(4096)).max(64),
  /** The git branch of the first folder, or null when it is not a git repository; `detached at abc1234` when detached. */
  branch: z.string().max(400).nullable(),
  checks: ChecksView,
  /** The latest result of each check kind across the environment's sessions. */
  lastResults: z
    .array(z.strictObject({ kind: CheckKind, ok: z.boolean(), stopped: z.boolean(), at: z.string().max(40), sessionId, passed: z.number().int(), failed: z.number().int(), skipped: z.number().int(), unit: z.string().max(16).optional(), countsFound: z.boolean() }))
    .max(16),
  /** P13: the architecture decision recorded for this environment (or that the person skipped it), shown on the home page. */
  architecture: ArchitectureRecord.nullable().optional(),
});
export type HomeView = z.infer<typeof HomeView>;

const touchAction = z.enum(["pinned", "unpinned", "dropped"]);

/** P14 (brief §10): before a task that could be split, `ask` always offers the three ways, `auto` decides by the forecast, `never` keeps one model. */
export const OrchestraSetting = z.enum(["ask", "auto", "never"]);
export type OrchestraSetting = z.infer<typeof OrchestraSetting>;

/**
 * Q1 (item 26.7): one open decision of one session, for the page that lists every session's. `question`: a question
 * card (its id is the card's); `permission`: a permission question; `hold`: a held timing-sensitive check;
 * `assumption`: an assumption the model made that the person can still change (the work did not stop for it).
 */
export const OpenDecision = z.strictObject({
  sessionId,
  sessionTitle: z.string().max(400),
  kind: z.enum(["question", "permission", "hold", "assumption"]),
  id: z.string().max(64),
  text: z.string().max(400),
  /** The work stopped for it (true), or goes on meanwhile. */
  stopped: z.boolean(),
  at: z.string().max(40),
});
export type OpenDecision = z.infer<typeof OpenDecision>;

/** What the window asks of a session besides running it. Each is parsed where it enters (preload, main, core). */
export const SessionOp = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list") }),
  z.strictObject({ op: z.literal("read"), sessionId }),
  z.strictObject({ op: z.literal("mode"), sessionId, mode: Mode }),
  z.strictObject({ op: z.literal("model"), sessionId, model: modelRef, by: z.enum(["user", "auto"]), reason: z.string().min(1).max(2000) }),
  z.strictObject({ op: z.literal("rewind"), sessionId, toSeq: z.number().int().nonnegative() }),
  z.strictObject({ op: z.literal("context"), sessionId }),
  z.strictObject({ op: z.literal("touch"), sessionId, itemId: z.string().min(1).max(200), action: touchAction }),
  z.strictObject({ op: z.literal("output"), sessionId, callId: z.string().min(1).max(64) }),
  z.strictObject({ op: z.literal("diff"), sessionId, callId: z.string().min(1).max(64) }),
  z.strictObject({ op: z.literal("pin"), sessionId, pinned: z.boolean() }),
  z.strictObject({ op: z.literal("rename"), sessionId, title: z.string().min(1).max(400) }),
  z.strictObject({ op: z.literal("prompt.refine"), original: z.string().min(1).max(8000), model: modelRef }),
  z.strictObject({ op: z.literal("session.suggest-followup"), sessionId }),
  z.strictObject({ op: z.literal("session.memory-warm"), openingId: z.string().min(1).max(128), sessionId: sessionId.optional(), projectId: z.string().min(1).max(64).optional(), folder: z.string().max(4096).optional(), model: modelRef }),
  z.strictObject({ op: z.literal("desktop.shutdown.cancel"), sessionId }),
  z.strictObject({ op: z.literal("session.suggest-title"), sessionId, expectedTitle: z.string().min(1).max(80) }),
  /** ST1 (item 31): archive or restore a session; delete one for ever (refused while it runs). */
  z.strictObject({ op: z.literal("archive"), sessionId, archived: z.boolean() }),
  z.strictObject({ op: z.literal("delete"), sessionId }),
  /** ST1 (item 30): the settings file (no secret), and reading one back (each value checked; what was refused, and why). */
  z.strictObject({ op: z.literal("model.reasoning"), modelId: z.string().min(1).max(200), choice: ReasoningChoice }),
  z.strictObject({ op: z.literal("settings.export") }),
  z.strictObject({ op: z.literal("settings.import"), file: z.unknown() }),
  z.strictObject({ op: z.literal("prefs") }),
  z.strictObject({
    op: z.literal("prefs.set"),
    favourites: z.array(z.string().max(200)).max(500).optional(),
    /** Learning mode (brief §6.2 principle 8): after each task the model explains what it did and why. */
    learning: z.boolean().optional(),
    /** A system notification when a run ends while the window is not in front (principle 6). */
    notify: z.boolean().optional(),
    /** P14: before a task that could be split, always ask, decide automatically, or never orchestrate. */
    orchestra: OrchestraSetting.optional(),
    /** P14b: keep the computer awake until the task ends (off by default; mains power only). */
    keepAwake: z.boolean().optional(),
    /** SP2: wait for the person's confirmation of every task's acceptance criteria (stricter only: never fewer waits). */
    contractWait: z.boolean().optional(),
    /** SP2 (22.3): a separate checker for every task with criteria, not only a large one (stricter only). */
    checkerAlways: z.boolean().optional(),
    checkerModel: z.string().min(1).max(200).nullable().optional(),
    backupModel: z.string().min(1).max(200).nullable().optional(),
    autoReplaceModel: z.boolean().optional(),
    /** Q1 (item 32.5): minutes before an unanswered question that can be undone goes on with its recommended answer; 0 is off. */
    askDefaultMinutes: z.number().int().min(0).max(1440).optional(),
    /** Q1: never make an assumption card: ask every question (stricter only). */
    askNoAssumptions: z.boolean().optional(),
    /** Q1: stop the work whenever the model asks a question (stricter only). */
    askStopsWork: z.boolean().optional(),
    /** ST1 (item 31.2): archive a session untouched this many days (30); 0 is off. */
    autoArchiveDays: z.number().int().min(0).max(3650).optional(),
    /** ST1 (SP2's numbers, item 20): a task is large from this many criteria, words or changed files; only ever lower than Cairn's 4, 80, 5. */
    largeCriteria: z.number().int().min(1).max(4).optional(),
    largeWords: z.number().int().min(1).max(80).optional(),
    largeFiles: z.number().int().min(1).max(5).optional(),
    /** P13's no-progress rounds (D-P13-05): the verify loop stops after the same failure this many rounds in a row (2–20). */
    noProgressRounds: z.number().int().min(2).max(20).optional(),
  }),
  /** P14 (D-P14-01): take back the standing permission to start this task's workers; running workers go on. */
  z.strictObject({ op: z.literal("orchestra.revoke"), sessionId }),
  // P8: the Changes tab, checks, "done", the queue, the home page.
  z.strictObject({ op: z.literal("changes"), sessionId }),
  z.strictObject({ op: z.literal("revert"), sessionId, path: z.string().min(1).max(4096), hunk: z.number().int().nonnegative().optional(), expectHash: Sha256.nullable() }),
  z.strictObject({ op: z.literal("comment"), sessionId, path: z.string().min(1).max(4096), line: z.number().int().positive(), side: z.enum(["new", "old"]), text: z.string().trim().min(1).max(20_000) }),
  z.strictObject({ op: z.literal("checks"), folder: z.string().min(1).max(4096) }),
  z.strictObject({ op: z.literal("checks.confirm"), folder: z.string().min(1).max(4096), checks: z.array(CheckSpec).max(16) }),
  /** SP1 (item 21.6): the person's "run it next time": forget which checks passed on which version of this project. */
  z.strictObject({ op: z.literal("checks.forgetGreen"), folder: z.string().min(1).max(4096) }),
  /** SP2: the person marks a confirmed check timing-sensitive, or takes the mark off. */
  z.strictObject({ op: z.literal("checks.timing.answer"), folder: z.string().min(1).max(4096), kind: CheckKind, command: z.string().min(1).max(4096), accept: z.boolean() }),
  z.strictObject({ op: z.literal("checks.mark"), folder: z.string().min(1).max(4096), kind: CheckKind, timingSensitive: z.boolean() }),
  /** SP2: the person's answer to a held timing-sensitive check: wait for mains and a quiet machine, or run it now. */
  z.strictObject({ op: z.literal("checks.hold"), sessionId, choice: z.enum(["wait", "now"]) }),
  z.strictObject({ op: z.literal("done"), sessionId, kinds: z.array(CheckKind).max(4) }),
  /** SP2: the person's acceptance criteria for the task in hand (added, removed, edited); `confirm` starts the work. */
  z.strictObject({ op: z.literal("criteria"), sessionId, criteria: z.array(z.strictObject({ id: z.string().max(16).optional(), text: z.string().max(400) })).max(16), confirm: z.boolean() }),
  z.strictObject({ op: z.literal("queue.add"), sessionId, text: z.string().trim().min(1).max(1_000_000), when: QueueWhen.optional() }),
  z.strictObject({ op: z.literal("queue.remove"), sessionId, queueId: z.string().min(1).max(64) }),
  /** Q1 (item 28): edit a queued message, change when it is read, or move it in the queue. */
  z.strictObject({ op: z.literal("queue.change"), sessionId, queueId: z.string().min(1).max(64), text: z.string().trim().min(1).max(1_000_000).optional(), when: QueueWhen.optional(), index: z.number().int().nonnegative().optional() }),
  /** Q1 (item 32.2): the person's answer to a question card: one per question (an option's index, or their own words). */
  z.strictObject({
    op: z.literal("ask.answer"),
    sessionId,
    askId: z.string().min(1).max(64),
    answers: z.array(z.strictObject({ questionId: z.string().min(1).max(16), option: z.number().int().nonnegative().optional(), text: z.string().max(4000).optional(), skipped: z.boolean().optional() }).refine((a) => !(a.skipped && (a.option !== undefined || (a.text?.trim() ?? "") !== "")), "A skipped answer cannot also contain a choice or text.")).min(1).max(4),
    remember: z.boolean(),
  }),
  /** Q1 (item 32.3): the person changes an assumption the model made. */
  z.strictObject({ op: z.literal("assumption.change"), sessionId, assumptionId: z.string().min(1).max(64), to: z.string().trim().min(1).max(400) }),
  /** Q1 (item 26.7): every session's open decisions, on one page. */
  z.strictObject({ op: z.literal("decisions") }),
  z.strictObject({ op: z.literal("home"), environmentId: z.string().min(1).max(64) }),
  /** A screenshot this session took in the browser pane (P10), by its hash; only hashes its own log names. */
  z.strictObject({ op: z.literal("image"), sessionId, hash: Sha256 }),
  z.strictObject({ op: z.literal("attachment.image"), sessionId, seq: z.number().int().positive(), index: z.number().int().min(0).max(127) }),
  z.strictObject({ op: z.literal("media"), sessionId, hash: Sha256 }),  // P11: environments (brief §6.5).
  z.strictObject({ op: z.literal("environments") }),
  z.strictObject({ op: z.literal("environment.save"), environment: EnvironmentSave }),
  z.strictObject({ op: z.literal("project.create"), parent: z.string().min(1).max(32768), name: z.string().trim().min(1).max(80) }),
  z.strictObject({ op: z.literal("environment.reveal"), environmentId: z.string().min(1).max(64), name: z.string().min(1).max(128) }),
  z.strictObject({ op: z.literal("environment.removal"), environmentId: z.string().min(1).max(64) }),
  z.strictObject({ op: z.literal("environment.remove"), environmentId: z.string().min(1).max(64) }),
  z.strictObject({ op: z.literal("folder.probe"), path: z.string().min(1).max(4096) }),
  z.strictObject({ op: z.literal("worktree.remove"), sessionId }),
  ...GitOps,
  ...SkillOps,
  ...UpForkOps,
  ...MemoryOps,
  ...KnowingOps,
]);
export type SessionOp = z.infer<typeof SessionOp>;

const eventList = z.array(EventEnvelope).max(200_000);
export const SessionOpResult = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list"), sessions: z.array(SessionSummary).max(100_000) }),
  z.strictObject({ op: z.literal("read"), events: eventList }),
  /** Ops that write: the events they wrote (already in the log), so every window applies them. */
  z.strictObject({ op: z.literal("mode"), events: eventList }),
  z.strictObject({ op: z.literal("model"), events: eventList }),
  z.strictObject({ op: z.literal("touch"), events: eventList }),
  z.strictObject({ op: z.literal("pin") }),
  z.strictObject({ op: z.literal("rename") }),
  z.strictObject({ op: z.literal("prompt.refine"), proposal: z.string().max(8000).nullable() }),
  z.strictObject({ op: z.literal("session.suggest-followup"), suggestion: z.string().max(240).nullable() }),
  z.strictObject({ op: z.literal("session.memory-warm"), started: z.boolean() }),
  z.strictObject({ op: z.literal("desktop.shutdown.cancel"), cancelled: z.boolean() }),
  z.strictObject({ op: z.literal("session.suggest-title"), applied: z.boolean() }),
  z.strictObject({ op: z.literal("archive"), archived: z.boolean() }),
  z.strictObject({ op: z.literal("delete") }),
  z.strictObject({ op: z.literal("model.reasoning") }),
  z.strictObject({ op: z.literal("settings.export"), file: SettingsFile }),
  z.strictObject({ op: z.literal("settings.import"), applied: z.array(z.string().max(200)).max(1000), refused: z.array(z.strictObject({ key: z.string().max(200), why: z.string().max(500) })).max(1000) }),
  z.strictObject({ op: z.literal("prefs.set") }),
  z.strictObject({
    op: z.literal("rewind"),
    events: eventList,
    restored: z.array(z.string().max(4096)).max(10_000),
    deleted: z.array(z.string().max(4096)).max(10_000),
    skipped: z.array(z.strictObject({ path: z.string().max(4096), reason: z.string().max(500) })).max(10_000),
  }),
  z.strictObject({
    op: z.literal("context"),
    items: z.array(ContextItemView).max(100_000),
    /** The token budget for the whole request on the session's model (D-P5-05). */
    budget: z.number().int().positive(),
    /** The system prompt and tool definitions: always in, not a chip. */
    fixedTokens: z.number().int().nonnegative(),
    /** How many tool definitions the model is shown (fewer for a small model, D-P6). */
    toolCount: z.number().int().nonnegative(),
  }),
  z.strictObject({ op: z.literal("output"), text: z.string().max(10_000_000), fromStore: z.boolean() }),
  z.strictObject({ op: z.literal("image"), png: z.string().max(16_000_000) }),
  z.strictObject({ op: z.literal("attachment.image"), preview: z.strictObject({
    mediaType: ImageMediaType,
    data: z.string().max(Math.ceil(10 * 1024 * 1024 / 3) * 4),
  }).nullable() }),
  z.strictObject({ op: z.literal("media"), data: z.string().max(8_000_000).nullable() }),  z.strictObject({ op: z.literal("diff"), files: z.array(FileDiff).max(1000) }),
  z.strictObject({ op: z.literal("prefs"), favourites: z.array(z.string().max(200)).max(500), learning: z.boolean(), notify: z.boolean(), orchestra: OrchestraSetting, keepAwake: z.boolean(), contractWait: z.boolean().optional(), checkerAlways: z.boolean().optional(), checkerModel: z.string().min(1).max(200).optional(), backupModel: z.string().min(1).max(200).optional(), autoReplaceModel: z.boolean().optional(), askDefaultMinutes: z.number().int().min(0).max(1440).optional(), askNoAssumptions: z.boolean().optional(), askStopsWork: z.boolean().optional(), autoArchiveDays: z.number().int().min(0).max(3650).optional(), largeCriteria: z.number().int().min(1).max(4).optional(), largeWords: z.number().int().min(1).max(80).optional(), largeFiles: z.number().int().min(1).max(5).optional(), noProgressRounds: z.number().int().min(2).max(20).optional() }),
  z.strictObject({ op: z.literal("orchestra.revoke"), events: eventList }),
  z.strictObject({ op: z.literal("changes"), files: z.array(FileChange).max(10_000) }),
  z.strictObject({ op: z.literal("revert"), events: eventList }),
  z.strictObject({ op: z.literal("comment"), events: eventList }),
  z.strictObject({ op: z.literal("checks"), checks: ChecksView }),
  z.strictObject({ op: z.literal("checks.confirm"), checks: ChecksView }),
  z.strictObject({ op: z.literal("checks.forgetGreen"), forgotten: z.number().int().nonnegative() }),
  z.strictObject({ op: z.literal("checks.timing.answer"), checks: ChecksView }),
  z.strictObject({ op: z.literal("checks.mark"), checks: ChecksView }),
  z.strictObject({ op: z.literal("checks.hold"), answered: z.boolean() }),
  z.strictObject({ op: z.literal("done"), events: eventList }),
  z.strictObject({ op: z.literal("criteria"), events: eventList }),
  z.strictObject({ op: z.literal("queue.add"), events: eventList }),
  z.strictObject({ op: z.literal("queue.remove"), events: eventList }),
  z.strictObject({ op: z.literal("queue.change"), events: eventList }),
  z.strictObject({ op: z.literal("ask.answer"), events: eventList }),
  z.strictObject({ op: z.literal("assumption.change"), events: eventList }),
  z.strictObject({ op: z.literal("decisions"), decisions: z.array(OpenDecision).max(10_000) }),
  z.strictObject({ op: z.literal("home"), home: HomeView, sessions: z.array(SessionSummary).max(100_000) }),
  z.strictObject({ op: z.literal("environments"), environments: z.array(EnvironmentView).max(10_000) }),
  z.strictObject({ op: z.literal("environment.save"), environment: EnvironmentView }),
  z.strictObject({ op: z.literal("project.create"), path: z.string().max(32768) }),
  z.strictObject({ op: z.literal("environment.reveal"), value: VariableValue }),
  z.strictObject({ op: z.literal("environment.removal"), plan: RemovalPlan }),
  z.strictObject({ op: z.literal("environment.remove"), report: RemovalReport }),
  z.strictObject({ op: z.literal("folder.probe"), folder: FolderView }),
  z.strictObject({ op: z.literal("worktree.remove"), report: RemovalReport }),
  ...GitOpResults,
  ...SkillOpResults,
  ...UpForkOpResults,
  ...MemoryOpResults,
  ...KnowingOpResults,
]);
export type SessionOpResult = z.infer<typeof SessionOpResult>;

export const CoreSessionOp = z.strictObject({ v, kind: z.literal("session.op"), id, dir, op: SessionOp });
/**
 * The app is quitting (P7): the core stops every run (ending each running command's process tree), ends background
 * commands and closes its databases, then answers `ok`. Main kills it after the answer or a short wait.
 */
export const CoreShutdown = z.strictObject({ v, kind: z.literal("shutdown"), id });

// ─── P14b: the network as the core sees it ─────────────────────────────────────────────────────────────────────

/** One provider as the last real call or check found it: it answers, it refuses this network, or nothing came back. */
export const ProviderReach = z.strictObject({
  accountId: z.string().max(64),
  label: z.string().max(200),
  state: z.enum(["answers", "refuses", "unreachable", "unknown"]),
  status: z.number().int().optional(),
  code: z.string().max(64).optional(),
  checkedAt: z.number(),
  /** When a sign-in this account depends on is known to end (UpFork's, from P9); absent: no known end (a key). */
  signInEndsAt: z.number().optional(),
});
export type ProviderReach = z.infer<typeof ProviderReach>;

/** Two separate measurements (Ramin, 2026-11-13): internet at all, and each provider from here. */
export const ConnectionStatus = z.strictObject({
  internet: z.enum(["up", "down", "unknown"]),
  /** Why "down" is said, in plain words; a guess says it is one. */
  internetWhy: z.string().max(400).optional(),
  /** What the operating system last said (null: nothing yet). */
  osOnline: z.boolean().nullable(),
  asleep: z.boolean(),
  providers: z.array(ProviderReach).max(64),
  /** Sessions waiting for the connection, a provider or a sign-in now. */
  waiting: z.number().int().nonnegative(),
  generation: z.number().int().nonnegative(),
});
export type ConnectionStatus = z.infer<typeof ConnectionStatus>;

/**
 * A signal from the operating system, passed on by main (P14b): `changed` is a network change (a VPN, new Wi-Fi),
 * `suspend` and `resume` the machine sleeping and waking; `check` asks for a fresh check of `dir`'s providers.
 */
export const NetSignalKind = z.enum(["online", "offline", "changed", "suspend", "resume", "check"]);
export type NetSignalKind = z.infer<typeof NetSignalKind>;
export const CoreNetSignal = z.strictObject({ v, kind: z.literal("net.signal"), id, signal: NetSignalKind, dir: dir.optional() });
/** P14b: an account's key entered again (a sign-in that ended): tested first, stored only when it works. */
export const CoreProvidersSetKey = z.strictObject({ v, kind: z.literal("providers.key.set"), id, dir, accountId, apiKey: z.string().min(1).max(4096) });

export const MainToCore = z.discriminatedUnion("kind", [
  CoreSessionRun,
  CoreSessionCancel,
  CoreSessionOp,
  CoreShutdown,
  CorePing,
  CoreProbeSqlite,
  CoreUnlock,
  CoreThemeGet,
  CoreThemeSet,
  CoreProvidersList,
  CoreProvidersAdd,
  CoreProvidersTest,
  CoreProvidersSetModels,
  CoreProvidersRemove,
  CoreNetworkGet,
  CoreNetworkSet,
  CoreProxyResolved,
  CoreBrowserResult,
  CoreNetSignal,
  CoreProvidersSetKey,
]);
export type MainToCore = z.infer<typeof MainToCore>;

// ─── core → main ───────────────────────────────────────────────────────────────────────────────────────────────

/** First message the core sends once it is listening. */
export const CoreHello = z.strictObject({ v, kind: z.literal("hello"), core: CoreInfo });
export const CorePong = z.strictObject({
  v,
  kind: z.literal("pong"),
  replyTo: id,
  sentAt: z.number(),
  core: CoreInfo,
});
export const SqliteProbeResult = z.strictObject({
  ok: z.boolean(),
  /** What `node:sqlite` reported, or the error's message. */
  sqliteVersion: z.string().max(64).optional(),
  journalMode: z.string().max(16).optional(),
  rows: z.number().int().optional(),
  warnings: z.array(z.string().max(500)).max(20),
  error: z.string().max(500).optional(),
  nodeVersion: z.string().max(32),
});
export type SqliteProbeResult = z.infer<typeof SqliteProbeResult>;
export const CoreProbeSqliteResult = z.strictObject({
  v,
  kind: z.literal("diag.sqlite.result"),
  replyTo: id,
  result: SqliteProbeResult,
});
/** A request done, with nothing to return. */
export const CoreOk = z.strictObject({ v, kind: z.literal("ok"), replyTo: id });

/** A model as the renderer may see it: public passport facts, never a key. */
export const ModelView = z.strictObject({
  slow: z.boolean().optional(),
  /** The model's row id: what a session records as its `modelId` (P7). */
  id: z.string().max(200),
  modelKey: z.string().max(200),
  displayName: z.string().max(200),
  maxOutputTokens: z.number().int().positive(),
  /** Capability marks of the picker (brief §6.4): tool calling known to work, image input, built-in web search. */
  tools: z.boolean(),
  vision: z.boolean(),
  search: z.boolean(),
  tier: ModelPassport.shape.tier,
  /** Q1 (items 32.9, 28.4): how the model works while the person decides (the tier's safe default until Bench measures it). */
  working: ModelPassport.shape.working,
  contextWindow: z.number().int().positive(),
  contextWindowSource: ContextWindowSource.optional(),
  thinking: z.enum(["none", "adaptive", "budget", "effort"]).optional(),
  reasoningChoice: ReasoningChoice.optional(),
  noMediumEffort: z.boolean().optional(),
  noEffort: z.boolean().optional(),
  provisionedAccess: z.enum(["unknown", "denied", "confirmed"]).optional(),
  prices: ModelPrices.nullable(),
  inCatalog: z.boolean(),
  example: z.boolean(),
  enabled: z.boolean(),
});
export type ModelView = z.infer<typeof ModelView>;

/** A provider account as the renderer may see it: whether a key is stored, never the key. */
export const AccountView = z.strictObject({
  id: accountId,
  provider: z.string().max(64),
  format: ApiFormat,
  label: z.string().max(100),
  baseUrl: z.string().max(500),
  hasKey: z.boolean(),
  models: z.array(ModelView),
});
export type AccountView = z.infer<typeof AccountView>;

export const AddAccountOutcome = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), account: AccountView, recommendation: z.string().max(300), report: ConnectionReport }),
  z.strictObject({ ok: z.literal(false), report: ConnectionReport }),
]);
export type AddAccountOutcome = z.infer<typeof AddAccountOutcome>;

export const CoreProvidersListResult = z.strictObject({ v, kind: z.literal("providers.list.result"), replyTo: id, accounts: z.array(AccountView) });
export const CoreProvidersAddResult = z.strictObject({ v, kind: z.literal("providers.add.result"), replyTo: id, outcome: AddAccountOutcome });
export const CoreProvidersTestResult = z.strictObject({ v, kind: z.literal("providers.test.result"), replyTo: id, report: ConnectionReport });
export const CoreNetworkResult = z.strictObject({ v, kind: z.literal("settings.network.result"), replyTo: id, settings: NetworkSettings });
/** The core asks main for the system proxy of a URL (only main can ask Chromium, which reads Windows' settings and PAC). */
export const CoreProxyResolve = z.strictObject({ v, kind: z.literal("net.proxy.resolve"), id, url: z.string().max(2000) });

/** Reply to a theme read or write: the choice now stored. */
export const CoreThemeResult = z.strictObject({ v, kind: z.literal("settings.theme.result"), replyTo: id, theme: ThemeChoice });

/** The core could not handle a request it did parse (or could read the id of). */
export const CoreError = z.strictObject({
  v,
  kind: z.literal("error"),
  replyTo: id.optional(),
  code: z.enum(["invalid_message", "internal"]),
  message: z.string().max(500),
});

/** How a run of a session ended (P5). `stopped`: a limit (step ceiling, loop detector, context full). */
export const RunOutcome = z.strictObject({
  status: z.enum(["done", "stopped", "failed", "cancelled", "needs_user"]),
  /** The turn's end reason (`stop`, `step_ceiling`, `loop_detected`, `context_full`, `error`, `cancelled`) or `question`. */
  reason: z.string().max(64),
  /** The plain explanation for anything but `done`. */
  detail: z.string().max(4000).optional(),
  question: z.strictObject({ callId: z.string().max(64), question: z.string().max(4000), options: z.array(z.string().max(400)).max(10) }).optional(),
  failure: ProviderFailure.optional(),
  /** Model calls in the turn. */
  steps: z.number().int().nonnegative(),
  /** The model's last text in the turn, for a headless caller to print. */
  lastText: z.string().max(1_000_000).optional(),
});
export type RunOutcome = z.infer<typeof RunOutcome>;

export const CoreSessionAccepted = z.strictObject({ v, kind: z.literal("session.accepted"), replyTo: id, sessionId });
/** One event, sent after it was written to the log (brief §3.4). The receiver parses its payload by type. */
export const CoreSessionEvent = z.strictObject({ v, kind: z.literal("session.event"), replyTo: id, event: EventEnvelope });
export const CoreSessionOutcome = z.strictObject({ v, kind: z.literal("session.outcome"), replyTo: id, sessionId, outcome: RunOutcome });

export const CoreSessionOpResult = z.strictObject({ v, kind: z.literal("session.op.result"), replyTo: id, result: SessionOpResult });

/** P14b: the connection status changed (pushed; no reply). */
export const CoreConnectivity = z.strictObject({ v, kind: z.literal("connectivity.status"), status: ConnectionStatus });

export const CoreToMain = z.discriminatedUnion("kind", [
  CoreSessionAccepted,
  CoreSessionOpResult,
  CoreSessionEvent,
  CoreSessionOutcome,
  CoreHello,
  CorePong,
  CoreProbeSqliteResult,
  CoreThemeResult,
  CoreOk,
  CoreProvidersListResult,
  CoreProvidersAddResult,
  CoreProvidersTestResult,
  CoreNetworkResult,
  CoreProxyResolve,
  CoreBrowserCall,
  CoreError,
  CoreConnectivity,
]);
export type CoreToMain = z.infer<typeof CoreToMain>;

// ─── renderer ↔ main (through the preload bridge) ──────────────────────────────────────────────────────────────

/** IPC channel names. The preload uses only these. */
export const Channel = {
  ping: "cairn:ping",
  coreStatus: "cairn:core-status",
  getCoreStatus: "cairn:get-core-status",
  updateStatus: "cairn:update-status",
  updateCheck: "cairn:update-check",
  updateReveal: "cairn:update-reveal",
  updateChanged: "cairn:update-changed",
  getTheme: "cairn:get-theme",
  setTheme: "cairn:set-theme",
  /** Main → every window: the theme choice changed (in this window or another). */
  themeChanged: "cairn:theme-changed",
  /** Renderer → main: a modal scrim is shown or hidden, so main dims or restores the caption buttons' backdrop. */
  setScrim: "cairn:set-scrim",
  providersList: "cairn:providers-list",
  providersAdd: "cairn:providers-add",
  providersTest: "cairn:providers-test",
  providersSetModels: "cairn:providers-set-models",
  providersRemove: "cairn:providers-remove",
  networkGet: "cairn:network-get",
  networkSet: "cairn:network-set",
  /** Sessions (P7): read and change a session, run a turn, stop it, pick a folder to open. */
  sessionOp: "cairn:session-op",
  sessionRun: "cairn:session-run",
  sessionCancel: "cairn:session-cancel",
  pickFolder: "cairn:pick-folder",
  clipboardWrite: "cairn:clipboard-write-text",
  clipboardPaste: "cairn:clipboard-paste",
  /** ST1 (item 30): save the settings file where the person chooses, and read one back (main shows the dialogs). */
  settingsExport: "cairn:settings-export",
  settingsImport: "cairn:settings-import",
  /** P12: open a GitHub page (the device-flow page, a pull request) in the system browser; main allows GitHub's site only. */
  openExternal: "cairn:open-external",
  /** Main -> every window: events as they are written, and how runs ended, batched per frame (brief §3.3). */
  sessionStream: "cairn:session-stream",
  /** The browser pane (P10): show it over the page area, hide it, the chrome, its state, and the download question. */
  browserShow: "cairn:browser-show",
  browserHide: "cairn:browser-hide",
  browserNav: "cairn:browser-nav",
  browserGetState: "cairn:browser-get-state",
  /** Main → every window: a pane changed (address, loading, a failed load, a notice). */
  browserState: "cairn:browser-state",
  /** Main → every window: a page wants to save a file; nothing is saved until the answer. */
  browserDownloadAsk: "cairn:browser-download-ask",
  browserDownloadAnswer: "cairn:browser-download-answer",
  /** Main → every window: the model used a pane, so its tab comes to the front. */
  browserReveal: "cairn:browser-reveal",
  browserDismiss: "cairn:browser-dismiss",
  /** P14b: the connection indicator (main → every window), a fresh check, an account's key entered again, keep awake. */
  connectionStatus: "cairn:connection-status",
  getConnectionStatus: "cairn:get-connection-status",
  connectionCheck: "cairn:connection-check",
  providersSetKey: "cairn:providers-set-key",
  powerGet: "cairn:power-get",
  powerSet: "cairn:power-set",
  powerState: "cairn:power-state",
  /** Preload → main only: the preload rejected a message and main writes it to the log. */
  reportRejection: "cairn:report-rejection",
} as const;

/** What the preload reports when it rejected a message. Strict and small: the renderer's process sends it. */
export const PreloadRejection = z.strictObject({
  boundary: z.enum(["renderer→preload", "main→preload"]),
  issues: z.string().max(500),
});
export type PreloadRejection = z.infer<typeof PreloadRejection>;

/** What the renderer asks for. `note` exists so the request has a field to validate; it is echoed nowhere. */
export const RendererPing = z.strictObject({ v, note: z.string().max(200).optional() });
export type RendererPing = z.infer<typeof RendererPing>;

export const CoreState = z.enum(["starting", "ready", "restarting", "stopped"]);
export type CoreState = z.infer<typeof CoreState>;

export const CoreStatus = z.strictObject({
  v,
  state: CoreState,
  /** How many times main has restarted the core since launch. */
  restarts: z.number().int().nonnegative(),
  core: CoreInfo.optional(),
  /** Plain words for the window when the core is not ready. */
  detail: z.string().max(300).optional(),
});
export type CoreStatus = z.infer<typeof CoreStatus>;

export const PingResult = z.discriminatedUnion("ok", [
  z.strictObject({
    v,
    ok: z.literal(true),
    /** Measured in main: request sent to the core until its pong arrived. */
    coreRoundTripMs: z.number().nonnegative(),
    core: CoreInfo,
  }),
  z.strictObject({ v, ok: z.literal(false), error: z.string().max(300) }),
]);
export type PingResult = z.infer<typeof PingResult>;

/** What the renderer is told about the theme. `saved` is false when the choice applies now but could not be stored. */
export const ThemeState = z.strictObject({ v, choice: ThemeChoice, saved: z.boolean() });
export type ThemeState = z.infer<typeof ThemeState>;

/** A theme change asked for by the renderer. */
export const ThemeRequest = z.strictObject({ v, choice: ThemeChoice });
export type ThemeRequest = z.infer<typeof ThemeRequest>;

/** A modal scrim over the page (dialogs, the palette): main paints the caption buttons' backdrop to match. */
export const ScrimRequest = z.strictObject({ v, shown: z.boolean() });
export type ScrimRequest = z.infer<typeof ScrimRequest>;

/** A request with nothing in it but the protocol version. */
export const EmptyRequest = z.strictObject({ v });
export const ClipboardWriteRequest = z.strictObject({ v, text: z.string().max(2_000_000) });
/** A schema as the boundaries use it, so a package without its own Zod (desktop) can name one. */
export type Parser<T> = { safeParse(value: unknown): z.ZodSafeParseResult<T> };

/** Renderer requests about providers (brief §4.3). Only `add` carries a key, once. */
export const ProvidersAddRequest = z.strictObject({ v, input: AddAccountInput });
export const ProvidersAccountRequest = z.strictObject({ v, accountId });
export const ProvidersSetModelsRequest = z.strictObject({ v, accountId, modelKeys: z.array(z.string().min(1).max(200)).max(1000) });
export const NetworkSetRequest = z.strictObject({ v, settings: NetworkSettings });
export const ProvidersSetKeyRequest = z.strictObject({ v, accountId, apiKey: z.string().min(1).max(4096) });

/**
 * P14b: "Keep this computer awake until the task ends" (off by default). Main holds it only while a task runs and only
 * on mains power (Electron's powerSaveBlocker); `holding` says whether it is in force now, `onBattery` why it is not.
 */
export const PowerState = z.strictObject({ v, keepAwake: z.boolean(), holding: z.boolean(), onBattery: z.boolean() });
export type PowerState = z.infer<typeof PowerState>;
export const PowerSetRequest = z.strictObject({ v, keepAwake: z.boolean() });
export const ConnectionReply = z.strictObject({ v, status: ConnectionStatus.nullable() });
export type ConnectionReply = z.infer<typeof ConnectionReply>;

/** What main answers a provider request with: the result, or plain words when the core could not do it. */
const failed = z.strictObject({ v, ok: z.literal(false), error: z.string().max(500) });
export const ProvidersListReply = z.discriminatedUnion("ok", [z.strictObject({ v, ok: z.literal(true), accounts: z.array(AccountView) }), failed]);
export const ProvidersAddReply = z.discriminatedUnion("ok", [z.strictObject({ v, ok: z.literal(true), outcome: AddAccountOutcome }), failed]);
export const ProvidersTestReply = z.discriminatedUnion("ok", [z.strictObject({ v, ok: z.literal(true), report: ConnectionReport }), failed]);
export const DoneReply = z.discriminatedUnion("ok", [z.strictObject({ v, ok: z.literal(true) }), failed]);
export const NetworkReply = z.discriminatedUnion("ok", [z.strictObject({ v, ok: z.literal(true), settings: NetworkSettings }), failed]);
export type ProvidersListReply = z.infer<typeof ProvidersListReply>;
export type ProvidersAddReply = z.infer<typeof ProvidersAddReply>;
export type ProvidersTestReply = z.infer<typeof ProvidersTestReply>;
export type DoneReply = z.infer<typeof DoneReply>;
export type NetworkReply = z.infer<typeof NetworkReply>;

/** Renderer requests about sessions (P7). */
export const SessionOpRequest = z.strictObject({ v, op: SessionOp });
export const SessionRunRequest = z.strictObject({ v, run: SessionAction });
export const SessionCancelRequest = z.strictObject({ v, sessionId });
export const OpenExternalRequest = z.strictObject({ v, url: z.string().min(1).max(2000) });
export const SessionOpReply = z.discriminatedUnion("ok", [z.strictObject({ v, ok: z.literal(true), result: SessionOpResult }), failed]);
export const SessionRunReply = z.discriminatedUnion("ok", [z.strictObject({ v, ok: z.literal(true), sessionId }), failed]);
export const PickFolderReply = z.discriminatedUnion("ok", [z.strictObject({ v, ok: z.literal(true), path: z.string().max(4096).nullable() }), failed]);
export type SessionOpReply = z.infer<typeof SessionOpReply>;
export type SessionRunReply = z.infer<typeof SessionRunReply>;
export type PickFolderReply = z.infer<typeof PickFolderReply>;
/** ST1: where the settings file was saved (null: the person cancelled). */
export const SettingsExportReply = z.discriminatedUnion("ok", [z.strictObject({ v, ok: z.literal(true), path: z.string().max(4096).nullable() }), failed]);
export type SettingsExportReply = z.infer<typeof SettingsExportReply>;
/** ST1: the file read (null: cancelled), and what was applied and refused. */
export const SettingsImportReply = z.discriminatedUnion("ok", [
  z.strictObject({ v, ok: z.literal(true), path: z.string().max(4096).nullable(), applied: z.array(z.string().max(200)).max(1000), refused: z.array(z.strictObject({ key: z.string().max(200), why: z.string().max(500) })).max(1000) }),
  failed,
]);
export type SettingsImportReply = z.infer<typeof SettingsImportReply>;

/**
 * One batch of the session stream: events in the order they were written (each after it was written, brief §3.4) and
 * the outcomes of runs that ended. Main coalesces to one batch per frame or per 32 KB (brief §3.3).
 */
export const SessionStreamBatch = z.strictObject({
  v,
  events: z.array(EventEnvelope).max(100_000),
  outcomes: z.array(z.strictObject({ sessionId, outcome: RunOutcome })).max(1000),
});
export type SessionStreamBatch = z.infer<typeof SessionStreamBatch>;

export const UpdateStatus = z.strictObject({
  currentVersion: z.string().min(1).max(80),
  state: z.enum(["disabled", "idle", "checking", "current", "downloading", "ready", "error"]),
  version: z.string().min(1).max(40).optional(),
  progress: z.number().int().min(0).max(100).optional(),
});
export type UpdateStatus = z.infer<typeof UpdateStatus>;

/** The typed surface the preload exposes as `window.cairn`. Nothing else crosses into the renderer. */
export interface CairnBridge {
  readonly protocolVersion: typeof PROTOCOL_VERSION;
  ping(request?: RendererPing): Promise<PingResult>;
  getCoreStatus(): Promise<CoreStatus>;
  updates: {
    status(): Promise<UpdateStatus>;
    check(): Promise<UpdateStatus>;
    reveal(): Promise<DoneReply>;
    subscribe(listener: (status: UpdateStatus) => void): () => void;
  };
  /** Returns a function that stops listening. */
  onCoreStatus(listener: (status: CoreStatus) => void): () => void;
  getTheme(): Promise<ThemeState>;
  setTheme(choice: ThemeChoice): Promise<ThemeState>;
  writeClipboardText(text: string): Promise<DoneReply>;
  pasteClipboard(): Promise<DoneReply>;
  /** Returns a function that stops listening. */
  onTheme(listener: (state: ThemeState) => void): () => void;
  /** Tells main a modal scrim is shown or hidden (fire and forget). */
  setScrim(shown: boolean): void;
  /** Provider accounts (brief §4.3). The key goes in `add` once and never comes back. */
  providers: {
    list(): Promise<ProvidersListReply>;
    add(input: AddAccountInput): Promise<ProvidersAddReply>;
    test(accountId: string): Promise<ProvidersTestReply>;
    setModels(accountId: string, modelKeys: string[]): Promise<DoneReply>;
    remove(accountId: string): Promise<DoneReply>;
    /** P14b: enter an account's key again (a sign-in that ended); waiting sessions on it go on by themselves. */
    setKey(accountId: string, apiKey: string): Promise<ProvidersTestReply>;
  };
  /** P14b: the connection indicator's status, a fresh check, and changes as they happen. */
  connection: {
    get(): Promise<ConnectionReply>;
    check(): Promise<ConnectionReply>;
    onStatus(listener: (status: ConnectionStatus) => void): () => void;
  };
  /** P14b: keep the computer awake until the task ends (mains power only). */
  power: {
    get(): Promise<PowerState>;
    set(keepAwake: boolean): Promise<PowerState>;
    onState(listener: (state: PowerState) => void): () => void;
  };
  /** Network settings (brief §7.2). */
  network: {
    get(): Promise<NetworkReply>;
    set(settings: NetworkSettings): Promise<NetworkReply>;
  };
  /** Sessions (P7). `run` resolves when the core accepted the action; what follows arrives on `onStream`. */
  sessions: {
    op(op: SessionOp): Promise<SessionOpReply>;
    run(run: SessionAction): Promise<SessionRunReply>;
    cancel(sessionId: string): Promise<DoneReply>;
    pickFolder(): Promise<PickFolderReply>;
    /** ST1 (item 30): the settings file, saved and read through the system's dialogs. */
    exportSettings(): Promise<SettingsExportReply>;
    importSettings(): Promise<SettingsImportReply>;
    /** P12: opens a page of the GitHub site in the system browser (main refuses any other address). */
    openExternal(url: string): Promise<DoneReply>;
    /** Returns a function that stops listening. */
    onStream(listener: (batch: SessionStreamBatch) => void): () => void;
  };
  /** The browser pane (P10). The page in it never sees this bridge: it has no preload (B2). */
  browser: {
    show(environmentId: string, bounds: PaneBounds): void;
    hide(): void;
    nav(environmentId: string, action: "go" | "back" | "forward" | "reload" | "stop", url?: string): Promise<BrowserStateReply>;
    state(environmentId: string): Promise<BrowserStateReply>;
    answerDownload(id: string, save: boolean): Promise<DoneReply>;
    onState(listener: (state: BrowserState) => void): () => void;
    onDownloadAsk(listener: (ask: BrowserDownloadAsk) => void): () => void;
    onReveal(listener: (reveal: BrowserReveal) => void): () => void;
    onDismiss(listener: (pane: BrowserReveal) => void): () => void;
  };
}

/** A Zod issue list reduced to what may go in a log: paths and codes, never the values (they may hold secrets). */
export function issueSummary(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.code}`)
    .join("; ");
}
