/**
 * Adding a key (brief §4.3): validate it, ask the provider which models it can use, join each with the catalog's
 * passport (or a conservative one), and the capability probe for models the catalog does not know (brief §4.2).
 */
import type { ChatRequest, ConnectionReport, ModelPassport, NetworkTimeouts } from "@cairn/protocol";
import type { Adapter, Endpoint, ListedModel } from "./adapter.js";
import type { Catalog } from "./catalog.js";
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

/** Validates the key with the connection test, then lists every model (following pages) and builds passports. */
export async function discoverModels(opts: DiscoverOptions): Promise<Discovery> {
  const report = await testConnection({ adapter: opts.adapter, endpoint: opts.endpoint, route: opts.route, timeouts: opts.timeouts, ...(opts.signal ? { signal: opts.signal } : {}) });
  if (!report.ok) return { report, models: [], recommendation: RECOMMEND_ALL };
  const listed: ListedModel[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const res = await send(opts.adapter.modelsRequest(opts.endpoint, cursor), { route: opts.route, timeouts: opts.timeouts, signal: opts.signal });
    const text = await res.text();
    if (res.status < 200 || res.status >= 300) throw opts.adapter.mapError(res.status, res.headers, text);
    const parsed = opts.adapter.parseModels(JSON.parse(text) as unknown);
    listed.push(...parsed.models);
    cursor = parsed.next;
    if (!cursor) break;
  }
  const seen = new Set<string>();
  const models = listed
    .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
    .map((m) => {
      const known = opts.catalog.find(opts.provider, m.id);
      return { passport: known ?? opts.catalog.passportFor(opts.provider, opts.adapter.format, m), inCatalog: known !== undefined };
    })
    .sort((a, b) => Number(b.inCatalog) - Number(a.inCatalog) || a.passport.displayName.localeCompare(b.passport.displayName));
  return { report: { ...report, models: models.length }, models, recommendation: RECOMMEND_ALL };
}

/** The probe's one tool and the request that asks for it. */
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
    maxOutputTokens: Math.min(256, passport.maxOutputTokens),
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
  if (!call || call.type !== "tool_call") return { passport: probed("no", "Answered the tool probe in words, not with a tool call."), finding: "no tool call came back" };
  if (call.name !== PROBE_TOOL || call.inputError || typeof call.input["word"] !== "string")
    return { passport: probed("no", "Its tool call in the probe was malformed."), finding: `a malformed tool call came back (${call.inputError ?? "wrong name or arguments"})` };
  return { passport: probed("yes"), finding: "a well-formed tool call came back" };
}

export { ProviderError };
