/**
 * Cairn's versioned IPC protocol (brief §3.3). Schemas and types only, no logic.
 *
 * Three hops, each parsed with Zod where the message enters:
 *   renderer ──(preload bridge, ipc)──▶ main ──(utility process port)──▶ core
 * Every schema is strict: an unknown key, a wrong type or a wrong version is a rejection, never a coercion.
 */
import { z } from "zod";

// The session event catalogue (brief §3.4), built in P3 and written mostly in P5.
export * from "./events.js";
// The internal model format, the model passport, network settings and the catalog (P4).
export * from "./model.js";
import { ApiFormat, ConnectionReport, ModelPassport, ModelPrices, NetworkSettings, ProviderFailure } from "./model.js";
import { EventEnvelope, Mode } from "./events.js";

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
const modelRef = z.strictObject({ accountId, modelKey: z.string().min(1).max(200) });

/**
 * What to do with a session. `start` opens one and runs its first turn; `send` is a new message; `continue` goes on
 * with no new message (after a limit, a failure, a cancel), optionally on another model; `answer` answers the
 * pending `ask_user` question; `resume` reopens a session after the core stopped and finishes what was open.
 */
export const SessionAction = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("start"),
    title: z.string().min(1).max(400),
    model: modelRef,
    folders: z.array(z.string().min(1).max(4096)).max(64),
    mode: Mode,
    text: z.string().min(1).max(1_000_000),
  }),
  z.strictObject({ action: z.literal("send"), sessionId, text: z.string().min(1).max(1_000_000) }),
  z.strictObject({ action: z.literal("continue"), sessionId, switchTo: modelRef.optional(), reason: z.string().max(2000).optional() }),
  z.strictObject({ action: z.literal("answer"), sessionId, text: z.string().max(100_000) }),
  z.strictObject({ action: z.literal("resume"), sessionId }),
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

export const MainToCore = z.discriminatedUnion("kind", [
  CoreSessionRun,
  CoreSessionCancel,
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
  modelKey: z.string().max(200),
  displayName: z.string().max(200),
  tier: ModelPassport.shape.tier,
  contextWindow: z.number().int().positive(),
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

export const CoreToMain = z.discriminatedUnion("kind", [
  CoreSessionAccepted,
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
  CoreError,
]);
export type CoreToMain = z.infer<typeof CoreToMain>;

// ─── renderer ↔ main (through the preload bridge) ──────────────────────────────────────────────────────────────

/** IPC channel names. The preload uses only these. */
export const Channel = {
  ping: "cairn:ping",
  coreStatus: "cairn:core-status",
  getCoreStatus: "cairn:get-core-status",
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
/** A schema as the boundaries use it, so a package without its own Zod (desktop) can name one. */
export type Parser<T> = { safeParse(value: unknown): z.ZodSafeParseResult<T> };

/** Renderer requests about providers (brief §4.3). Only `add` carries a key, once. */
export const ProvidersAddRequest = z.strictObject({ v, input: AddAccountInput });
export const ProvidersAccountRequest = z.strictObject({ v, accountId });
export const ProvidersSetModelsRequest = z.strictObject({ v, accountId, modelKeys: z.array(z.string().min(1).max(200)).max(1000) });
export const NetworkSetRequest = z.strictObject({ v, settings: NetworkSettings });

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

/** The typed surface the preload exposes as `window.cairn`. Nothing else crosses into the renderer. */
export interface CairnBridge {
  readonly protocolVersion: typeof PROTOCOL_VERSION;
  ping(request?: RendererPing): Promise<PingResult>;
  getCoreStatus(): Promise<CoreStatus>;
  /** Returns a function that stops listening. */
  onCoreStatus(listener: (status: CoreStatus) => void): () => void;
  getTheme(): Promise<ThemeState>;
  setTheme(choice: ThemeChoice): Promise<ThemeState>;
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
  };
  /** Network settings (brief §7.2). */
  network: {
    get(): Promise<NetworkReply>;
    set(settings: NetworkSettings): Promise<NetworkReply>;
  };
}

/** A Zod issue list reduced to what may go in a log: paths and codes, never the values (they may hold secrets). */
export function issueSummary(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.code}`)
    .join("; ");
}
