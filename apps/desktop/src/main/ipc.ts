/**
 * Where messages from the renderer enter main. Pure functions over their inputs, so they are unit-tested without
 * Electron. The preload already parses what the renderer passes; main parses again because the preload runs in the
 * renderer's process, which is the one we trust least.
 */
import {
  Channel,
  DoneReply,
  NetworkReply,
  NetworkSetRequest,
  PROTOCOL_VERSION,
  PreloadRejection,
  ProvidersAccountRequest,
  ProvidersAddReply,
  ProvidersAddRequest,
  ProvidersListReply,
  ProvidersSetModelsRequest,
  ProvidersSetKeyRequest,
  ProvidersTestReply,
  RendererPing,
  EmptyRequest,
  PickFolderReply,
  SettingsExportReply,
  SettingsImportReply,
  SessionCancelRequest,
  SessionOpReply,
  OpenExternalRequest,
  SessionOpRequest,
  SessionRunReply,
  SessionRunRequest,
  type EventEnvelope,
  type RunOutcome,
  type SessionAction,
  type SessionOp,
  type SessionOpResult,
  type SessionStreamBatch,
  issueSummary,
  type Parser,
  type AccountView,
  type AddAccountInput,
  type AddAccountOutcome,
  type ConnectionReport,
  type NetworkSettings,
  type PingResult,
} from "@cairn/protocol";

import type { Logger } from "@cairn/logging";

export function allowsMicrophone(
  focusedMainWindow: boolean, permission: string, details: Electron.PermissionRequest | Electron.MediaAccessPermissionRequest, devServer?: string,
): boolean {
  return focusedMainWindow && permission === "media" && details.isMainFrame &&
    isTrustedSender(details.requestingUrl, devServer) &&
    "mediaTypes" in details && Array.isArray(details.mediaTypes) &&
    details.mediaTypes.length === 1 && details.mediaTypes[0] === "audio";
}

/** Only our own page may call main. `app://cairn/` in a packaged build, the dev server in development. */
export function isTrustedSender(frameUrl: string | undefined, devServerUrl: string | undefined): boolean {
  if (!frameUrl) return false;
  try {
    const url = new URL(frameUrl);
    if (url.protocol === "app:" && url.host === "cairn") return true;
    if (devServerUrl) return url.origin === new URL(devServerUrl).origin;
  } catch {
    return false;
  }
  return false;
}

/**
 * True for the dev server's page requests and for its hot-reload socket. The socket is ws://, so its origin never equals
 * the http:// dev server's; host and port are what identify the server (found the first time dev ran, P2).
 */
export function isDevServer(url: string, devServer: string): boolean {
  try {
    const a = new URL(url);
    const b = new URL(devServer);
    return ["http:", "ws:"].includes(a.protocol) && a.hostname === b.hostname && a.port === b.port;
  } catch {
    return false;
  }
}

export async function handleRendererPing(
  raw: unknown,
  ping: () => Promise<PingResult>,
  log: Logger,
): Promise<PingResult> {
  const parsed = RendererPing.safeParse(raw);
  if (!parsed.success) {
    log.warn("rejected invalid message", { boundary: "renderer→main", issues: issueSummary(parsed.error) });
    return { v: PROTOCOL_VERSION, ok: false, error: "Request rejected: it does not match the protocol." };
  }
  return ping();
}

export function handlePreloadRejection(raw: unknown, log: Logger): void {
  const parsed = PreloadRejection.safeParse(raw);
  if (!parsed.success) {
    log.warn("rejected invalid message", { boundary: "preload→main", issues: issueSummary(parsed.error) });
    return;
  }
  log.warn("rejected invalid message", parsed.data);
}

/** What the provider handlers need from the core (the supervisor's methods, bound to the data folder). */
export interface ProviderBackend {
  list(): Promise<AccountView[]>;
  add(input: AddAccountInput): Promise<AddAccountOutcome>;
  test(accountId: string): Promise<ConnectionReport>;
  setModels(accountId: string, modelKeys: string[]): Promise<void>;
  remove(accountId: string): Promise<void>;
  /** P14b: an account's key entered again; the report says whether it worked (stored only then). */
  setKey(accountId: string, apiKey: string): Promise<ConnectionReport>;
  getNetwork(): Promise<NetworkSettings>;
  setNetwork(settings: NetworkSettings): Promise<NetworkSettings>;
}

type Handler = (raw: unknown) => Promise<unknown>;

/**
 * The provider and network handlers of the renderer → main boundary, by channel. Each parses what the renderer sent
 * (logging only paths and codes, never values: `add` carries a key), calls the core, and parses its own reply before
 * it goes back, so no reply can carry anything its schema does not allow (none has a field for a key).
 */
/** P14b, the warning rule: what happened, why, what Cairn did, what you can do — never a bare "failed". */
const UNEXPECTED = "The core's answer did not match what Cairn expects, so it was not shown (a fault in Cairn, written to the log). Nothing was changed. Try again; if it happens again, restart Cairn.";
const FAILED = "The request did not complete, and the core gave no reason (a fault in Cairn, written to the log). Nothing was changed. Try again; if it happens again, restart Cairn.";

export function createProviderHandlers(backend: ProviderBackend, log: Logger): Record<string, Handler> {
  const v = PROTOCOL_VERSION;
  const rejected = { v, ok: false as const, error: "Request rejected: it does not match the protocol." };
  function make<I, R>(channel: string, request: Parser<I>, reply: Parser<R>, run: (input: I) => Promise<R>): Handler {
    return async (raw) => {
      const parsed = request.safeParse(raw);
      if (!parsed.success) {
        log.warn("rejected invalid message", { boundary: "renderer→main", channel, issues: issueSummary(parsed.error) });
        return rejected;
      }
      try {
        const out = reply.safeParse(await run(parsed.data));
        if (!out.success) {
          log.error("core answer failed its schema; not sent to the window", { channel, issues: issueSummary(out.error) });
          return { v, ok: false, error: UNEXPECTED };
        }
        return out.data;
      } catch (error) {
        // Plain words to the window; the log gets the error (redacted by @cairn/logging), never the request.
        log.warn("provider request failed", { channel, error });
        return { v, ok: false, error: error instanceof Error ? error.message.slice(0, 500) : FAILED };
      }
    };
  }
  return {
    [Channel.providersList]: make(Channel.providersList, EmptyRequest, ProvidersListReply, async () => ({ v, ok: true as const, accounts: await backend.list() })),
    [Channel.providersAdd]: make(Channel.providersAdd, ProvidersAddRequest, ProvidersAddReply, async (r) => ({ v, ok: true as const, outcome: await backend.add(r.input) })),
    [Channel.providersTest]: make(Channel.providersTest, ProvidersAccountRequest, ProvidersTestReply, async (r) => ({ v, ok: true as const, report: await backend.test(r.accountId) })),
    [Channel.providersSetModels]: make(Channel.providersSetModels, ProvidersSetModelsRequest, DoneReply, async (r) => {
      await backend.setModels(r.accountId, r.modelKeys);
      return { v, ok: true as const };
    }),
    [Channel.providersRemove]: make(Channel.providersRemove, ProvidersAccountRequest, DoneReply, async (r) => {
      await backend.remove(r.accountId);
      return { v, ok: true as const };
    }),
    [Channel.providersSetKey]: make(Channel.providersSetKey, ProvidersSetKeyRequest, ProvidersTestReply, async (r) => ({ v, ok: true as const, report: await backend.setKey(r.accountId, r.apiKey) })),
    [Channel.networkGet]: make(Channel.networkGet, EmptyRequest, NetworkReply, async () => ({ v, ok: true as const, settings: await backend.getNetwork() })),
    [Channel.networkSet]: make(Channel.networkSet, NetworkSetRequest, NetworkReply, async (r) => ({ v, ok: true as const, settings: await backend.setNetwork(r.settings) })),
  };
}

// ─── Sessions (P7) ─────────────────────────────────────────────────────────────────────────────────────────────

/** What the session handlers need from main: the supervisor bound to the data folder, and the folder dialog. */
export interface SessionBackend {
  op(op: SessionOp): Promise<SessionOpResult>;
  run(run: SessionAction): Promise<string>;
  cancel(sessionId: string): Promise<void>;
  pickFolder(): Promise<string | null>;
  /** ST1 (item 30): save the settings file where the person chooses (null: cancelled), and read one back. */
  exportSettings(): Promise<string | null>;
  importSettings(): Promise<{ path: string | null; applied: string[]; refused: { key: string; why: string }[] }>;
  /** P12: opens a page of the GitHub site in the system browser; throws for any other address. */
  openExternal(url: string): Promise<void>;
  /** Events an op wrote go out on the stream like a run's, so every window applies them the same way. */
  published(events: readonly EventEnvelope[]): void;
}

/** The session handlers of the renderer → main boundary, by channel; same shape and rules as the provider handlers. */
export function createSessionHandlers(backend: SessionBackend, log: Logger): Record<string, Handler> {
  const v = PROTOCOL_VERSION;
  const rejected = { v, ok: false as const, error: "Request rejected: it does not match the protocol." };
  function make<I, R>(channel: string, request: Parser<I>, reply: Parser<R>, run: (input: I) => Promise<R>): Handler {
    return async (raw) => {
      const parsed = request.safeParse(raw);
      if (!parsed.success) {
        log.warn("rejected invalid message", { boundary: "renderer→main", channel, issues: issueSummary(parsed.error) });
        return rejected;
      }
      try {
        const out = reply.safeParse(await run(parsed.data));
        if (!out.success) {
          log.error("core answer failed its schema; not sent to the window", { channel, issues: issueSummary(out.error) });
          return { v, ok: false, error: UNEXPECTED };
        }
        return out.data;
      } catch (error) {
        log.warn("session request failed", { channel, error });
        return { v, ok: false, error: error instanceof Error ? error.message.slice(0, 500) : FAILED };
      }
    };
  }
  return {
    [Channel.sessionOp]: make(Channel.sessionOp, SessionOpRequest, SessionOpReply, async (r) => {
      const result = await backend.op(r.op);
      if ("events" in result && result.events.length > 0) backend.published(result.events);
      return { v, ok: true as const, result };
    }),
    [Channel.sessionRun]: make(Channel.sessionRun, SessionRunRequest, SessionRunReply, async (r) => ({ v, ok: true as const, sessionId: await backend.run(r.run) })),
    [Channel.sessionCancel]: make(Channel.sessionCancel, SessionCancelRequest, DoneReply, async (r) => {
      await backend.cancel(r.sessionId);
      return { v, ok: true as const };
    }),
    [Channel.pickFolder]: make(Channel.pickFolder, EmptyRequest, PickFolderReply, async () => ({ v, ok: true as const, path: await backend.pickFolder() })),
    [Channel.settingsExport]: make(Channel.settingsExport, EmptyRequest, SettingsExportReply, async () => ({ v, ok: true as const, path: await backend.exportSettings() })),
    [Channel.settingsImport]: make(Channel.settingsImport, EmptyRequest, SettingsImportReply, async () => ({ v, ok: true as const, ...(await backend.importSettings()) })),
    [Channel.openExternal]: make(Channel.openExternal, OpenExternalRequest, DoneReply, async (r) => {
      await backend.openExternal(r.url);
      return { v, ok: true as const };
    }),
  };
}

/**
 * Coalesces the session stream before it crosses to the windows (brief §3.3): at most one batch per frame (16 ms) or
 * per 32 KB of events, whichever comes first, so a fast stream cannot starve the page. An outcome flushes at once
 * (a run's end should not wait a frame). Pure apart from the timer functions passed in, so it is unit-tested.
 */
export class StreamBatcher {
  #events: EventEnvelope[] = [];
  #outcomes: SessionStreamBatch["outcomes"] = [];
  #bytes = 0;
  #timer: unknown;
  constructor(
    private readonly send: (batch: SessionStreamBatch) => void,
    private readonly opts: { frameMs: number; maxBytes: number; setTimer: (fn: () => void, ms: number) => unknown; clearTimer: (t: unknown) => void } = {
      frameMs: 16,
      maxBytes: 32 * 1024,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    },
  ) {}

  event(event: EventEnvelope): void {
    this.#events.push(event);
    // The payload dominates an event's size; its JSON is what crosses the boundary.
    this.#bytes += 240 + JSON.stringify(event.payload).length;
    if (this.#bytes >= this.opts.maxBytes) this.flush();
    else this.#arm();
  }

  outcome(sessionId: string, outcome: RunOutcome): void {
    this.#outcomes.push({ sessionId, outcome });
    this.flush();
  }

  flush(): void {
    if (this.#timer !== undefined) this.opts.clearTimer(this.#timer);
    this.#timer = undefined;
    if (this.#events.length === 0 && this.#outcomes.length === 0) return;
    const batch: SessionStreamBatch = { v: PROTOCOL_VERSION, events: this.#events, outcomes: this.#outcomes };
    this.#events = [];
    this.#outcomes = [];
    this.#bytes = 0;
    this.send(batch);
  }

  #arm(): void {
    if (this.#timer === undefined) this.#timer = this.opts.setTimer(() => this.flush(), this.opts.frameMs);
  }
}
