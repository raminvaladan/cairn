/**
 * Network settings (brief §7.2): which route a request takes (system proxy, none, or a manual HTTP or SOCKS5 proxy),
 * the timeouts, and the "test connection" action that says in plain words what failed.
 */
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import type { ConnectionReport, ConnectionStep, NetworkSettings, ProxySetting } from "@cairn/protocol";
import type { Adapter, Endpoint } from "./adapter.js";
import { ProviderError } from "./errors.js";
import { isSarvamHost, sarvamPolicy } from "./sarvam.js";
import { networkError, send, type Phase, type Route } from "./transport.js";

/**
 * Defaults for a slow, unstable link (brief §7.3): generous first byte (a thinking model can take a while to start),
 * a minute of silence before a stream counts as stalled, a quarter-hour ceiling for one call, the configured retry budget.
 */
export const DEFAULT_NETWORK: NetworkSettings = {
  proxy: { mode: "system" },
  timeouts: { connectMs: 15_000, firstByteMs: 120_000, idleMs: 60_000, totalMs: 900_000 },
  maxAttempts: 12,
};

/** Resolves the operating system's proxy for a URL (in the app, main asks Chromium; under the CLI, the environment). */
export type SystemProxyResolver = (url: string) => Promise<Route>;

/**
 * Chromium's proxy rule list, as `session.resolveProxy` returns it: `"PROXY host:port; SOCKS5 host:port; DIRECT"`.
 * The first entry Cairn can use wins. `HTTPS` (TLS to the proxy itself) and SOCKS4 are skipped, being unsupported.
 */
export function parseProxyRules(rules: string): Route {
  for (const entry of rules.split(";")) {
    const [type, address] = entry.trim().split(/\s+/, 2);
    const kind = type?.toUpperCase();
    if (kind === "DIRECT") return { kind: "direct" };
    const hostPort = address ? splitHostPort(address) : undefined;
    if (!hostPort) continue;
    if (kind === "PROXY") return { kind: "http", ...hostPort };
    if (kind === "SOCKS5") return { kind: "socks5", ...hostPort };
  }
  return { kind: "direct" };
}

function splitHostPort(address: string): { host: string; port: number } | undefined {
  const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(address);
  if (!m?.[1] || !m[2]) return undefined;
  const port = Number(m[2]);
  return port >= 1 && port <= 65_535 ? { host: m[1], port } : undefined;
}

/** The environment's proxy (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, honouring `NO_PROXY`), for the headless CLI. */
export function envProxyResolver(env: Record<string, string | undefined>): SystemProxyResolver {
  const get = (name: string): string | undefined => env[name] ?? env[name.toLowerCase()];
  return async (target) => {
    const url = new URL(target);
    const noProxy = (get("NO_PROXY") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const host = url.hostname.toLowerCase();
    if (noProxy.some((n) => n === "*" || host === n.replace(/^\./, "") || host.endsWith(n.startsWith(".") ? n : `.${n}`))) return { kind: "direct" };
    const value = (url.protocol === "https:" ? get("HTTPS_PROXY") : get("HTTP_PROXY")) ?? get("ALL_PROXY");
    if (!value) return { kind: "direct" };
    try {
      const p = new URL(value.includes("://") ? value : `http://${value}`);
      const port = Number(p.port || (p.protocol.startsWith("socks") ? 1080 : 80));
      if (p.protocol === "socks5:" || p.protocol === "socks5h:") return { kind: "socks5", host: p.hostname, port };
      if (p.protocol === "http:") return { kind: "http", host: p.hostname, port };
    } catch {
      // An unreadable proxy variable is ignored rather than breaking every call.
    }
    return { kind: "direct" };
  };
}

export async function resolveRoute(url: string, proxy: ProxySetting, system: SystemProxyResolver): Promise<Route> {
  switch (proxy.mode) {
    case "none":
      return { kind: "direct" };
    case "manual":
      return proxy.scheme === "socks5" ? { kind: "socks5", host: proxy.host, port: proxy.port } : { kind: "http", host: proxy.host, port: proxy.port };
    case "system":
      return system(url);
  }
}

const STEP_WORDS: Record<Phase | "models", string> = {
  proxy: "Connected to the proxy",
  dns: "Found the provider's address",
  connect: "Connected to the provider",
  tls: "Secure connection set up",
  http: "The provider answered",
  models: "Listed the models this key can use",
};

/** What to tell the person for each failure, keyed by what went wrong (brief §7.2's list). */
function summaryFor(error: ProviderError, host: string): string {
  const code = error.extra.code ?? "";
  const status = error.extra.status;
  if (error.kind === "auth") return `${host} answered, but did not accept the key (401). Paste the key again, or check it is still active.`;
  if (error.kind === "refused" && status === 403)
    return `${host} refused the request (403). Some providers refuse whole countries or regions; Cairn does not hide where you are, so try another provider or ask yours.`;
  if (error.kind === "rate_limited") return `${host} answered with "too many requests" (429). The key works; wait a little and test again.`;
  if (error.kind === "quota") return `${host} accepted the key, but the account has no credit or quota left.`;
  if (error.kind === "timeout") return `${error.message} The link may be slow or blocked; a proxy may help.`;
  if (code.startsWith("proxy") || code.startsWith("socks")) return error.message;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME") return error.message;
  if (code === "ECONNREFUSED") return error.message;
  return error.message;
}

export interface ConnectionTestOptions {
  adapter: Adapter;
  endpoint: Endpoint;
  route: Route;
  timeouts: NetworkSettings["timeouts"];
  lookup?: LookupFunction;
  signal?: AbortSignal;
  ca?: string;
}

/**
 * Tests the whole path to a provider: the proxy, the name, the connection, TLS, and a real authenticated listing of
 * the models (which checks the key without spending a token). Each step is reported with its time.
 */
export async function testConnection(opts: ConnectionTestOptions): Promise<ConnectionReport> {
  const steps: ConnectionStep[] = [];
  const url = new URL(opts.endpoint.baseUrl);
  const host = url.hostname;
  const add = (step: ConnectionStep["step"], ok: boolean, ms: number, detail: string): void => {
    steps.push({ step, ok, ms: Math.round(ms), detail: detail.slice(0, 300) });
  };
  const fail = (error: ProviderError): ConnectionReport => ({
    ok: false,
    summary: summaryFor(error, host).slice(0, 500),
    failure: error.toFailure(),
    steps,
  });

  // The name is resolved here only for a direct route: through a proxy, the proxy resolves it (and a local resolver
  // may be the very thing that is filtered).
  if (opts.route.kind === "direct" && !/^[\d.]+$|:/.test(host)) {
    const started = performance.now();
    const lookup = opts.lookup ?? (dnsLookup as unknown as LookupFunction);
    try {
      await new Promise<void>((resolve, reject) => lookup(host, {}, (error) => (error ? reject(error) : resolve())));
      add("dns", true, performance.now() - started, STEP_WORDS.dns);
    } catch (error) {
      const mapped = networkError(error, { host, port: 0, phase: "dns" });
      add("dns", false, performance.now() - started, mapped.message);
      return fail(mapped);
    }
  }

  const phases: Phase[] = [];
  try {
    const res = await send(opts.adapter.modelsRequest(opts.endpoint), {
      route: opts.route,
      timeouts: opts.timeouts,
      signal: opts.signal,
      lookup: opts.lookup,
      ca: opts.ca,
      onPhase: (phase, ms) => {
        phases.push(phase);
        add(phase, true, ms, STEP_WORDS[phase]);
      },
    });
    const started = performance.now();
    const body = await res.text();
    if (res.status < 200 || res.status >= 300) {
      const error = opts.adapter.mapError(res.status, res.headers, body);
      add("models", false, performance.now() - started, `HTTP ${res.status}: ${error.message}`);
      return fail(error);
    }
    const parsed = opts.adapter.parseModels(JSON.parse(body) as unknown);
    if (opts.adapter.format === "openai" && isSarvamHost(opts.endpoint.baseUrl)) {
      const count = parsed.models.filter(m => sarvamPolicy(opts.endpoint.baseUrl, m.id)?.chat !== false).length;
      add("models", true, performance.now() - started, `Listed ${count} chat models.`);
      return { ok: true, summary: `Connected to ${host}. Listed ${count} chat models. Provisioned Throughput requires separate access.`, steps, models: count };
    }
    add("models", true, performance.now() - started, `${STEP_WORDS.models}: ${parsed.models.length}`);
    return { ok: true, summary: `Connected to ${host}; the key works and can use ${parsed.models.length} models.`, steps, models: parsed.models.length };
  } catch (caught) {
    const error = caught instanceof ProviderError ? caught : new ProviderError("provider", `${host} answered with something Cairn could not read.`, { code: "unreadable" });
    const next: ConnectionStep["step"] = opts.route.kind !== "direct" && !phases.includes("proxy") ? "proxy" : !phases.includes("connect") ? "connect" : url.protocol === "https:" && !phases.includes("tls") ? "tls" : "http";
    add(next, false, 0, error.message);
    return fail(error);
  }
}
