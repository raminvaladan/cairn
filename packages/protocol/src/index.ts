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
 * Secure-storage round-trip (P3, brief §3.5/§4.3). Main holds the master key (protected at rest by Electron
 * `safeStorage`) and hands it to the core as `keyHex`; the core encrypts the value with it and stores only ciphertext
 * in the `secrets` table (`@cairn/db`). Diagnostic and **not reachable from the renderer**; the renderer never sees a
 * key. `keyHex` and `value` are secret-bearing — no handler logs them.
 */
export const CoreSecretSet = z.strictObject({
  v,
  kind: z.literal("diag.secret.set"),
  id,
  dir: z.string().min(1).max(1024),
  keyHex: hex64,
  name: z.string().min(1).max(256),
  value: z.string().max(100_000),
});
export const CoreSecretGet = z.strictObject({
  v,
  kind: z.literal("diag.secret.get"),
  id,
  dir: z.string().min(1).max(1024),
  keyHex: hex64,
  name: z.string().min(1).max(256),
});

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

export const MainToCore = z.discriminatedUnion("kind", [CorePing, CoreProbeSqlite, CoreSecretSet, CoreSecretGet, CoreThemeGet, CoreThemeSet]);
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
/** Reply to a secure-storage round-trip. `value` (when present) is the decrypted secret; no handler logs it. */
export const CoreSecretResult = z.strictObject({
  v,
  kind: z.literal("diag.secret.result"),
  replyTo: id,
  found: z.boolean(),
  value: z.string().max(100_000).optional(),
});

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

export const CoreToMain = z.discriminatedUnion("kind", [
  CoreHello,
  CorePong,
  CoreProbeSqliteResult,
  CoreSecretResult,
  CoreThemeResult,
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
}

/** A Zod issue list reduced to what may go in a log: paths and codes, never the values (they may hold secrets). */
export function issueSummary(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.code}`)
    .join("; ");
}
