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
  ProvidersTestReply,
  RendererPing,
  EmptyRequest,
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
  getNetwork(): Promise<NetworkSettings>;
  setNetwork(settings: NetworkSettings): Promise<NetworkSettings>;
}

type Handler = (raw: unknown) => Promise<unknown>;

/**
 * The provider and network handlers of the renderer → main boundary, by channel. Each parses what the renderer sent
 * (logging only paths and codes, never values: `add` carries a key), calls the core, and parses its own reply before
 * it goes back, so no reply can carry anything its schema does not allow (none has a field for a key).
 */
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
          return { v, ok: false, error: "The core answered with something unexpected." };
        }
        return out.data;
      } catch (error) {
        // Plain words to the window; the log gets the error (redacted by @cairn/logging), never the request.
        log.warn("provider request failed", { channel, error });
        return { v, ok: false, error: error instanceof Error ? error.message.slice(0, 500) : "The request failed." };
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
    [Channel.networkGet]: make(Channel.networkGet, EmptyRequest, NetworkReply, async () => ({ v, ok: true as const, settings: await backend.getNetwork() })),
    [Channel.networkSet]: make(Channel.networkSet, NetworkSetRequest, NetworkReply, async (r) => ({ v, ok: true as const, settings: await backend.setNetwork(r.settings) })),
  };
}
