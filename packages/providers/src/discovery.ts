/**
 * Adding a key (brief §4.3): validate it, ask the provider which models it can use, join each with the catalog's
 * passport (or a conservative one), and the capability probe for models the catalog does not know (brief §4.2).
 */
import type { ChatRequest, ConnectionReport, ModelPassport, NetworkTimeouts } from "@cairn/protocol";
import type { Adapter, Endpoint, ListedModel } from "./adapter.js";
import type { Catalog } from "./catalog.js";
import { sarvamPassport, sarvamPolicy } from "./sarvam.js";
import { ProviderError } from "./errors.js";
import { testConnection } from "./network.js";
import { runChatToEnd, type RetryPolicy } from "./runner.js";
import { send, type Route } from "./transport.js";

export interface DiscoveredModel {
  passport: ModelPassport;
  inCatalog: boolean;
}

export interface Discovery {
  report: ConnectionReport;
  models: DiscoveredModel[];
  /** Shown beside the list (brief §4.3): add them all, and why. */
  recommendation: string;
}

export const RECOMMEND_ALL =
  "Add all of them. Cairn gives easy steps to the cheaper models and hard ones to the stronger, which lowers the bill.";

export interface DiscoverOptions {
  adapter: Adapter;
  endpoint: Endpoint;
  route: Route;
  timeouts: NetworkTimeouts;
  catalog: Catalog;
  /** The catalog provider id, or `custom`. */
  provider: string;
  signal?: AbortSignal;
}

/**
 * L1: how many times adding a key tries the connection test and each page of the model list when the path fails
 * (a reset, a stall, a timeout) or the provider is busy, before it says so. A router's list is large (about 120 KB
 * for 159 models on 2026-11-17) and stalled once for 60 s in L1's first live run, so one try lost the whole key.
 */
export const DISCOVERY_ATTEMPTS = 3;

const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

const passing = (kind: string | undefined): boolean => kind === "network" || kind === "timeout" || kind === "provider" || kind === "rate_limited";

/** Validates the key with the connection test, then lists every model (following pages) and builds passports. */
export async function discoverModels(opts: DiscoverOptions & { retryPauseMs?: number }): Promise<Discovery> {
  const wait = opts.retryPauseMs ?? 2_000;
  let report = await testConnection({ adapter: opts.adapter, endpoint: opts.endpoint, route: opts.route, timeouts: opts.timeouts, ...(opts.signal ? { signal: opts.signal } : {}) });
  for (let n = 1; !report.ok && passing(report.failure?.kind) && n < DISCOVERY_ATTEMPTS && !opts.signal?.aborted; n++) {
    await pause(wait * n, opts.signal);
    report = await testConnection({ adapter: opts.adapter, endpoint: opts.endpoint, route: opts.route, timeouts: opts.timeouts, ...(opts.signal ? { signal: opts.signal } : {}) });
  }
  if (!report.ok) return { report, models: [], recommendation: RECOMMEND_ALL };
  const listed: ListedModel[] = [];
  let cursor: string | undefined;
  const page1 = async (at: string | undefined): Promise<string> => {
    for (let n = 1; ; n++) {
      try {
        const res = await send(opts.adapter.modelsRequest(opts.endpoint, at), { route: opts.route, timeouts: opts.timeouts, signal: opts.signal });
        const text = await res.text();
        if (res.status < 200 || res.status >= 300) throw opts.adapter.mapError(res.status, res.headers, text);
        return text;
      } catch (error) {
        if (!(error instanceof ProviderError) || !passing(error.kind) || n >= DISCOVERY_ATTEMPTS || opts.signal?.aborted) throw error;
        await pause(wait * n, opts.signal);
      }
    }
  };
  for (let page = 0; page < 20; page++) {
    const text = await page1(cursor);
    const parsed = opts.adapter.parseModels(JSON.parse(text) as unknown);
    listed.push(...parsed.models);
    cursor = parsed.next;
    if (!cursor) break;
  }
  await fillPublicContext(opts, listed);
  const seen = new Set<string>();
  const models = listed
    .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
    .filter((m) => opts.adapter.format !== "openai" || sarvamPolicy(opts.endpoint.baseUrl, m.id)?.chat !== false)
    .map((m) => {
      const known = opts.catalog.find(opts.provider, m.id);
      const passport = sarvamPassport(opts.endpoint.baseUrl, opts.catalog.passportFor(opts.provider, opts.adapter.format, m));
      return { passport: m.chatImageOutput ? { ...passport, chatImageOutput: true } : passport, inCatalog: known !== undefined };
    })
    .sort((a, b) => Number(b.inCatalog) - Number(a.inCatalog) || a.passport.displayName.localeCompare(b.passport.displayName));
  return { report: { ...report, models: models.length }, models, recommendation: RECOMMEND_ALL };
}

/** The probe's one tool and the request that asks for it. */
/**
 * The provider's current offers, read once (every page, no retries, no connection test).
 * Undefined when the list could not be read: the caller then knows nothing and must not conclude a model is gone.
 */
export async function currentModelList(opts: Omit<DiscoverOptions, "catalog" | "provider">): Promise<Map<string, ListedModel> | undefined> {
  const models = new Map<string, ListedModel>();
  let cursor: string | undefined;
  try {
    for (let page = 0; page < 20; page++) {
      const res = await send(opts.adapter.modelsRequest(opts.endpoint, cursor), { route: opts.route, timeouts: opts.timeouts, signal: opts.signal });
      const text = await res.text();
      if (res.status < 200 || res.status >= 300) return undefined;
      const parsed = opts.adapter.parseModels(JSON.parse(text) as unknown);
      for (const m of parsed.models) models.set(m.id, m);
      cursor = parsed.next;
      if (!cursor) break;
    }
  } catch {
    return undefined;
  }
  if (cursor || models.size === 0) return undefined;
  await fillPublicContext(opts, [...models.values()]);
  return models;
}

/** APInex publishes context metadata separately for offers whose authenticated list only returns an ID. */
async function fillPublicContext(opts: Omit<DiscoverOptions, "catalog" | "provider">, models: ListedModel[]): Promise<void> {
  const missing = models.filter((model) => model.contextWindow === undefined);
  if (opts.adapter.format !== "openai" || missing.length === 0) return;
  if (URL.parse(opts.endpoint.baseUrl)?.origin !== "https://api.apinex.bond") return;

  try {
    const deadline = AbortSignal.timeout(5_000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
    const res = await send({ url: "https://apinex.bond/api/public/models", method: "GET", headers: { accept: "application/json", "user-agent": "Cairn Desktop" } }, { route: opts.route, timeouts: opts.timeouts, signal });
    const body = await res.text();
    if (res.status !== 200) return;
    const catalog = JSON.parse(body) as { models?: unknown } | null;
    const parsed = opts.adapter.parseModels({ data: catalog?.models });
    const windows = new Map(parsed.models.map((model) => [model.id, model.contextWindow]));
    for (const model of missing) {
      const size = windows.get(model.id);
      if (size !== undefined) model.contextWindow = size;
    }
  } catch {
    // The authenticated list still determines availability when the public catalog is unreachable.
  }
}

export const PROBE_TOOL = "cairn_probe";
export function probeRequest(passport: ModelPassport): ChatRequest {
  return {
    model: passport.modelKey,
    system: [{ text: "You are being checked by Cairn for tool support. Answer only by calling the tool you are given.", layer: "stable" }],
    tools: [
      {
        name: PROBE_TOOL,
        description: "Reports a word back to Cairn.",
        inputSchema: { type: "object", properties: { word: { type: "string" } }, required: ["word"], additionalProperties: false },
      },
    ],
    messages: [{ role: "user", content: [{ type: "text", text: `Call ${PROBE_TOOL} with the word "cairn".` }] }],
    // L1: a reasoning model spends its output limit on reasoning first; with 256 tokens it came back with no content
    // and `finish_reason: "length"`, which read as "no tool support". Room for reasoning, then the call.
    maxOutputTokens: Math.min(passport.thinking === "none" ? 1_024 : 4_096, passport.maxOutputTokens),
    toolChoice: "auto",
  };
}

export interface ProbeOutcome {
  passport: ModelPassport;
  /** What the probe saw, in words for the log and the person. */
  finding: string;
}

/**
 * The short capability probe (brief §4.2): does a tool call come back well-formed? One small request. A model that
 * answers with a well-formed call gets `tools.supported: "yes"`; one that answers in words or with broken arguments
 * gets "no". A failed request (network, key) leaves the passport as it was.
 */
export async function probeCapabilities(opts: {
  adapter: Adapter;
  endpoint: Endpoint;
  passport: ModelPassport;
  route: Route;
  timeouts: NetworkTimeouts;
  retry?: RetryPolicy;
  signal?: AbortSignal;
}): Promise<ProbeOutcome> {
  const result = await runChatToEnd({
    adapter: opts.adapter,
    endpoint: opts.endpoint,
    passport: opts.passport,
    request: probeRequest(opts.passport),
    route: opts.route,
    timeouts: opts.timeouts,
    stream: true,
    ...(opts.retry ? { retry: opts.retry } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (result.type === "failed") return { passport: opts.passport, finding: `The probe could not run: ${result.failure.message}` };
  const call = result.result.message.content.find((p) => p.type === "tool_call");
  const probed = (supported: "yes" | "no", quirk?: string): ModelPassport => ({
    ...opts.passport,
    tools: { ...opts.passport.tools, supported },
    quirks: quirk ? [...opts.passport.quirks, quirk] : opts.passport.quirks,
    source: "probed",
  });
  if ((!call || call.type !== "tool_call") && result.result.stopReason === "max_tokens")
    // The output limit ran out before the answer (reasoning ate it): that says nothing about tools. Left as it was.
    return { passport: opts.passport, finding: "the probe's output limit ran out before an answer came back; tool support is still unknown" };
  if (!call || call.type !== "tool_call") return { passport: probed("no", "Answered the tool probe in words, not with a tool call."), finding: "no tool call came back" };
  if (call.name !== PROBE_TOOL || call.inputError || typeof call.input["word"] !== "string")
    return { passport: probed("no", "Its tool call in the probe was malformed."), finding: `a malformed tool call came back (${call.inputError ?? "wrong name or arguments"})` };
  return { passport: probed("yes"), finding: "a well-formed tool call came back" };
}

export { ProviderError };
