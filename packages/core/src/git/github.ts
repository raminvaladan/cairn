/**
 * GitHub (P12): sign-in by the OAuth device flow, and the pull-request calls. Shapes read from GitHub's documentation on
 * 2026-11-13 ("Authorizing OAuth apps — Device flow"; REST "Pull requests" and "Check runs"; API version header
 * `2026-03-10`). Nothing here is from memory.
 *
 * The token: made here, stored at once in secure storage (`github:token`, the P3 secret store: ciphertext in the
 * database under the `safeStorage` key), read back only to put it in the Authorization header of a request to the
 * configured GitHub API, or in a push's environment for the GitHub host (D-P12-05). It is never returned to main or
 * the window, never written to a log, an event, a setting or an export, and sign-out deletes it.
 *
 * Where GitHub is: `https://github.com` and `https://api.github.com`, unless the app was started with
 * `CAIRN_GITHUB_WEB_URL` / `CAIRN_GITHUB_API_URL` (the recorded stand-in in tests). An override must be https, or http
 * to this machine only, so a token is never sent in clear across a network. Sign-in uses the public client id of the
 * OAuth app Ramin registered ({@link BUNDLED_GITHUB_CLIENT_ID}, D-P19-08, superseding D-P12-04); the device flow needs
 * no client secret. `CAIRN_GITHUB_CLIENT_ID` overrides it (tests and stand-ins).
 */
import { randomUUID } from "node:crypto";
import type { CheckRun as CheckRunT, DeviceFlowPoll, DeviceFlowStart, GitHubAccount, PullRequest } from "@cairn/protocol";
import { SettingsService, type OpenedDatabase, type SecretStore } from "@cairn/db";
import type { Logger } from "@cairn/logging";

export const TOKEN_SECRET = "github:token";
const SESSION_SECRET = "github:refreshable-session";
const EARLY_REFRESH_MS = 60_000;
export const ACCOUNT_KEY = "github.account";
/** The REST API version this code was written against (GitHub docs, read 2026-11-13). */
export const API_VERSION = "2026-03-10";
/** Repository access plus opt-in to a renewable device sign-in. */
export const SCOPES = "repo offline_access";
/** The public client id of Cairn Code's GitHub OAuth app (D-P19-08). Public by design: the device flow has no secret. */
export const BUNDLED_GITHUB_CLIENT_ID = "Ov23lirbvD2rE9OUA2BX";

export interface GitHubConfig {
  webUrl: string;
  apiUrl: string;
  clientId: string | undefined;
}

/** The configuration from the process environment, with overrides refused unless https or loopback http. */
export function gitHubConfig(env: NodeJS.ProcessEnv = process.env): GitHubConfig {
  const safe = (raw: string | undefined, fallback: string): string => {
    if (!raw) return fallback;
    try {
      const u = new URL(raw);
      const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
      if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) return u.origin + u.pathname.replace(/\/+$/, "");
    } catch {
      // fall through
    }
    return fallback;
  };
  const clientId = env["CAIRN_GITHUB_CLIENT_ID"];
  return {
    webUrl: safe(env["CAIRN_GITHUB_WEB_URL"], "https://github.com"),
    apiUrl: safe(env["CAIRN_GITHUB_API_URL"], "https://api.github.com"),
    clientId: clientId && /^[A-Za-z0-9._-]{4,100}$/.test(clientId) ? clientId : BUNDLED_GITHUB_CLIENT_ID,
  };
}

export class GitHubError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

interface Flow {
  deviceCode: string;
  interval: number;
  expiresAt: number;
}

interface GitHubSession {
  access: string;
  refresh: string;
  expiresAt: number;
}

export interface GitHubServiceOptions {
  opened: OpenedDatabase;
  secrets: () => SecretStore;
  log: Logger;
  config?: GitHubConfig;
  fetch?: typeof fetch;
}

export class GitHubService {
  readonly config: GitHubConfig;
  readonly #o: GitHubServiceOptions;
  readonly #flows = new Map<string, Flow>();
  readonly #fetch: typeof fetch;
  #refreshing: Promise<string | undefined> | undefined;
  #signInGeneration = 0;

  constructor(options: GitHubServiceOptions) {
    this.#o = options;
    this.config = options.config ?? gitHubConfig();
    this.#fetch = options.fetch ?? fetch;
  }

  /** `github.com`, or the stand-in's host:port. */
  get host(): string {
    return new URL(this.config.webUrl).host;
  }

  account(): GitHubAccount {
    const stored = new SettingsService(this.#o.opened.db).get(ACCOUNT_KEY) as { login?: unknown } | undefined;
    const signedIn = this.#hasToken();
    return { configured: this.config.clientId !== undefined, signedIn, login: signedIn && typeof stored?.login === "string" ? stored.login : null, host: this.host };
  }

  #hasToken(): boolean {
    return this.token() !== undefined;
  }

  /** The token, for the Authorization header and the push environment only. Never returned past the core. */
  token(): string | undefined {
    try {
      return this.#session()?.access ?? this.#o.secrets().get(TOKEN_SECRET);
    } catch {
      return undefined;
    }
  }

  #session(): GitHubSession | undefined {
    try {
      const saved = this.#o.secrets().get(SESSION_SECRET);
      if (!saved) return undefined;
      const session = JSON.parse(saved) as Partial<GitHubSession>;
      if (typeof session.access === "string" && typeof session.refresh === "string" && typeof session.expiresAt === "number") {
        return { access: session.access, refresh: session.refresh, expiresAt: session.expiresAt };
      }
    } catch {
      // Secure storage can be locked before the desktop has supplied its key.
    }
    return undefined;
  }

  async tokenForRequest(): Promise<string | undefined> {
    const session = this.#session();
    if (!session) return this.token();
    if (session.expiresAt - Date.now() > EARLY_REFRESH_MS) return session.access;
    const generation = this.#signInGeneration;
    const fresh = await this.#renew(session.access);
    return generation === this.#signInGeneration ? fresh ?? this.token() : undefined;
  }

  #renew(rejected: string): Promise<string | undefined> {
    const session = this.#session();
    const clientId = this.config.clientId;
    if (!session || !clientId) return Promise.resolve(undefined);
    if (session.access !== rejected) return Promise.resolve(session.access);
    const generation = this.#signInGeneration;
    this.#refreshing ??= (async () => {
      const reply = await this.#post(`${this.config.webUrl}/login/oauth/access_token`, {
        client_id: clientId, grant_type: "refresh_token", refresh_token: session.refresh,
      });
      if (generation !== this.#signInGeneration) return undefined;
      const access = str(reply, "access_token");
      const refresh = str(reply, "refresh_token");
      if (!access || !refresh) return undefined;
      const expiresAt = Date.now() + num(reply, "expires_in", 28_800) * 1000;
      this.#o.secrets().set(SESSION_SECRET, JSON.stringify({ access, refresh, expiresAt }));
      return access;
    })().finally(() => { this.#refreshing = undefined; });
    return this.#refreshing;
  }

  async startSignIn(): Promise<DeviceFlowStart> {
    const clientId = this.config.clientId;
    if (!clientId) throw new GitHubError("GitHub sign-in is not set up in this build of Cairn Code: it needs a GitHub OAuth app, which UpFork has not configured yet.");
    // Fails early, before a code is shown, when secure storage is locked (the token could not be kept).
    this.#o.secrets();
    const res = await this.#post(`${this.config.webUrl}/login/device/code`, { client_id: clientId, scope: SCOPES });
    const deviceCode = str(res, "device_code");
    const userCode = str(res, "user_code");
    const verificationUri = str(res, "verification_uri");
    const expiresIn = num(res, "expires_in", 900);
    const interval = num(res, "interval", 5);
    if (!deviceCode || !userCode || !verificationUri) throw new GitHubError("GitHub did not return a sign-in code. Try again in a moment.");
    const flowId = randomUUID();
    this.#flows.set(flowId, { deviceCode, interval, expiresAt: Date.now() + expiresIn * 1000 });
    this.#o.log.info("github sign-in started", { host: this.host });
    return { flowId, userCode, verificationUri, expiresIn, interval };
  }

  /** One poll of the device flow. The window waits `interval` seconds between polls (GitHub's rule). */
  async pollSignIn(flowId: string): Promise<DeviceFlowPoll> {
    const flow = this.#flows.get(flowId);
    if (!flow) return { state: "expired", interval: 5, message: "This sign-in code is no longer valid. Start again." };
    if (Date.now() > flow.expiresAt) {
      this.#flows.delete(flowId);
      return { state: "expired", interval: flow.interval, message: "The code expired before it was entered. Start again for a new one." };
    }
    const res = await this.#post(`${this.config.webUrl}/login/oauth/access_token`, { client_id: this.config.clientId ?? "", device_code: flow.deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" });
    const error = str(res, "error");
    if (error === "authorization_pending") return { state: "pending", interval: flow.interval };
    if (error === "slow_down") {
      // GitHub: add 5 seconds, or use the interval it returns.
      flow.interval = num(res, "interval", flow.interval + 5);
      return { state: "pending", interval: flow.interval };
    }
    if (error) {
      this.#flows.delete(flowId);
      if (error === "expired_token") return { state: "expired", interval: flow.interval, message: "The code expired before it was entered. Start again for a new one." };
      if (error === "access_denied") return { state: "denied", interval: flow.interval, message: "The sign-in was cancelled on GitHub." };
      return { state: "failed", interval: flow.interval, message: `GitHub refused the sign-in (${error.slice(0, 80)}).` };
    }
    const token = str(res, "access_token");
    if (!token) return { state: "failed", interval: flow.interval, message: "GitHub answered without a token." };
    this.#flows.delete(flowId);
    // Secure storage first; then the login, which is not a secret.
    this.#signInGeneration++;
    const refresh = str(res, "refresh_token");
    const secrets = this.#o.secrets();
    if (refresh) {
      const expiresAt = Date.now() + num(res, "expires_in", 28_800) * 1000;
      secrets.set(SESSION_SECRET, JSON.stringify({ access: token, refresh, expiresAt }));
      secrets.delete(TOKEN_SECRET);
    } else {
      secrets.set(TOKEN_SECRET, token);
      secrets.delete(SESSION_SECRET);
    }
    let login: string | null;
    try {
      const user = await this.api("GET", "/user");
      login = typeof user["login"] === "string" ? (user["login"] as string).slice(0, 200) : null;
    } catch {
      login = null;
    }
    new SettingsService(this.#o.opened.db).set(ACCOUNT_KEY, { login, host: this.host });
    this.#o.log.info("github signed in", { host: this.host, login: login ?? "(unknown)" });
    return { state: "done", interval: flow.interval, account: this.account() };
  }

  signOut(): GitHubAccount {
    this.#signInGeneration++;
    try {
      this.#o.secrets().delete(TOKEN_SECRET);
      this.#o.secrets().delete(SESSION_SECRET);
    } catch {
      // Locked storage holds nothing readable; the setting below is cleared either way.
    }
    new SettingsService(this.#o.opened.db).delete(ACCOUNT_KEY);
    this.#flows.clear();
    this.#o.log.info("github signed out", { host: this.host });
    return this.account();
  }

  /** A call to the REST API with the token. Plain words on failure; the token never appears in them. */
  async api(method: "GET" | "POST" | "PATCH", path: string, body?: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const generation = this.#signInGeneration;
    const token = await this.tokenForRequest();
    if (!token) throw new GitHubError("Sign in to GitHub first (Settings, GitHub).", 401);
    const send = async (access: string): Promise<Response> => {
      try {
        return await this.#fetch(`${this.config.apiUrl}${path}`, {
          method,
          headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION, Authorization: `Bearer ${access}`, "User-Agent": "Cairn-Code", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: signal ?? AbortSignal.timeout(30_000),
        });
      } catch {
        throw new GitHubError(`GitHub (${new URL(this.config.apiUrl).host}) could not be reached. Check the connection and try again.`);
      }
    };
    let res = await send(token);
    if (res.status === 401 && generation === this.#signInGeneration && this.#session() && !signal?.aborted) {
      await res.body?.cancel().catch(() => undefined);
      const fresh = await this.#renew(token);
      if (!fresh || generation !== this.#signInGeneration) throw new GitHubError("GitHub did not renew this sign-in. Start GitHub sign-in again in Settings.", 401);
      res = await send(fresh);
    }
    const text = await res.text();
    const json = parseJson(text);
    if (!res.ok) {
      const message = typeof (json as { message?: unknown }).message === "string" ? ((json as { message: string }).message).slice(0, 300) : res.statusText;
      if (res.status === 401) throw new GitHubError("GitHub no longer accepts the saved sign-in. Start GitHub sign-in again in Settings.", 401);
      if (res.status === 404) throw new GitHubError("GitHub could not find that repository or pull request with this sign-in (it may be private to another account).", 404);
      const errors = Array.isArray((json as { errors?: unknown }).errors) ? ((json as { errors: { message?: string }[] }).errors.map((e) => e.message).filter(Boolean).join("; ")).slice(0, 300) : "";
      throw new GitHubError(`GitHub refused it (${res.status}): ${message}${errors ? ` (${errors})` : ""}`, res.status);
    }
    return (Array.isArray(json) ? { items: json } : json) as Record<string, unknown>;
  }

  async #post(url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await this.#fetch(url, { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Cairn-Code" }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new GitHubError(`GitHub (${new URL(url).host}) could not be reached. Check the connection and try again.`);
    }
    try {
      return (await res.json()) as Record<string, unknown>;
    } catch {
      throw new GitHubError(`GitHub answered the sign-in with something Cairn could not read (${res.status}).`);
    }
  }

  // ── Pull requests ──

  async findPull(repo: string, branch: string): Promise<Record<string, unknown> | undefined> {
    const owner = repo.split("/")[0]!;
    const list = await this.api("GET", `/repos/${repo}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=10`);
    const items = Array.isArray(list["items"]) ? (list["items"] as Record<string, unknown>[]) : [];
    return items.find((p) => p["state"] === "open") ?? items[0];
  }

  async getPull(repo: string, number: number): Promise<Record<string, unknown>> {
    return this.api("GET", `/repos/${repo}/pulls/${number}`);
  }

  async openPull(repo: string, input: { head: string; base: string; title: string; body: string }): Promise<Record<string, unknown>> {
    return this.api("POST", `/repos/${repo}/pulls`, { head: input.head, base: input.base, title: input.title, body: input.body });
  }

  async updatePull(repo: string, number: number, input: { title?: string; body?: string; base?: string }): Promise<Record<string, unknown>> {
    const body: Record<string, string> = {};
    if (input.title !== undefined) body["title"] = input.title;
    if (input.body !== undefined) body["body"] = input.body;
    if (input.base !== undefined) body["base"] = input.base;
    return this.api("PATCH", `/repos/${repo}/pulls/${number}`, body);
  }

  async checks(repo: string, sha: string): Promise<PullRequest["checks"]> {
    const empty = { total: 0, passed: 0, failed: 0, pending: 0, runs: [] };
    if (!/^[0-9a-f]{7,64}$/.test(sha)) return empty;
    let res: Record<string, unknown>;
    try {
      res = await this.api("GET", `/repos/${repo}/commits/${sha}/check-runs?per_page=100`);
    } catch {
      return empty;
    }
    const runs: CheckRunT[] = (Array.isArray(res["check_runs"]) ? (res["check_runs"] as Record<string, unknown>[]) : []).slice(0, 200).map((r) => ({
      name: String(r["name"] ?? "").slice(0, 400),
      status: String(r["status"] ?? "").slice(0, 40),
      conclusion: typeof r["conclusion"] === "string" ? (r["conclusion"] as string).slice(0, 40) : null,
    }));
    const passed = runs.filter((r) => r.status === "completed" && ["success", "neutral", "skipped"].includes(r.conclusion ?? "")).length;
    const failed = runs.filter((r) => r.status === "completed" && !["success", "neutral", "skipped"].includes(r.conclusion ?? "")).length;
    return { total: runs.length, passed, failed, pending: runs.length - passed - failed, runs };
  }
}

/** A GitHub pull request object as the window sees it (commits and checks filled by the caller). */
export function toPullRequest(p: Record<string, unknown>): Omit<PullRequest, "checks" | "commits"> {
  const head = (p["head"] ?? {}) as Record<string, unknown>;
  const base = (p["base"] ?? {}) as Record<string, unknown>;
  const merged = p["merged"] === true || (typeof p["merged_at"] === "string" && p["merged_at"] !== "");
  return {
    number: Number(p["number"] ?? 0),
    url: String(p["html_url"] ?? "").slice(0, 2000),
    state: merged ? "merged" : p["state"] === "closed" ? "closed" : "open",
    draft: p["draft"] === true,
    title: String(p["title"] ?? "").slice(0, 1000),
    body: String(p["body"] ?? "").slice(0, 65_536),
    base: String(base["ref"] ?? "").slice(0, 400),
    head: String(head["ref"] ?? "").slice(0, 400),
    headSha: String(head["sha"] ?? "").slice(0, 64),
  };
}

function parseJson(text: string): unknown {
  try {
    return text ? (JSON.parse(text) as unknown) : {};
  } catch {
    return {};
  }
}

function str(o: Record<string, unknown>, k: string): string {
  return typeof o[k] === "string" ? (o[k] as string) : "";
}
function num(o: Record<string, unknown>, k: string, fallback: number): number {
  const v = o[k];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : fallback;
}
