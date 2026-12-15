/**
 * Signing in to UpFork (brief §8, §7 item 8; U1's flow, read from `irinlayer/docs/cairn-api.md` on 2026-11-14).
 *
 * Cairn is UpFork's built-in public OAuth app `cairn`: PKCE S256, the system browser on UpFork's consent page, and the
 * answer back through a loopback address on `127.0.0.1` (a random port; RFC 8252) or, when no port can be opened,
 * `cairn://auth/callback` (main hands that link to the core). `state` and `iss` are checked before the code is traded.
 *
 * Tokens: the access token (an hour) and the rotating refresh token (180 days, sliding) live **only** in secure storage
 * (`upfork:tokens`, P3's secret store: ciphertext under the `safeStorage` key). They are never returned to main or the
 * window, never logged, never in an event, a setting or an export.
 *
 * Never the thing that fails (§7 item 8):
 *  - every call goes through {@link UpForkHttp}: the proxy settings, the slow-link timeouts;
 *  - the code is traded again only when the failure happened before the request left (a code traded twice ends that
 *    sign-in on the server), else the words say so and the person signs in again;
 *  - a refresh that fails on the network, a timeout or a 5xx keeps the tokens and the signed-in state, and is tried
 *    again with backoff; only `invalid_grant` means "sign in again". The app keeps working with the person's own keys
 *    whatever happens here.
 *  - signing out ends the sign-in here at once; revoking it at UpFork is retried later when UpFork cannot be reached.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { hostname } from "node:os";
import { UpForkAvatarData, type SignInPoll, type UpForkAccount } from "@cairn/protocol";
import { SettingsService, type OpenedDatabase, type SecretStore } from "@cairn/db";
import type { Logger } from "@cairn/logging";
import { UpForkError, type UpForkHttp } from "./http.js";

/** The account id P14b's connectivity knows UpFork's sign-in by (`credentialsChanged`, `signInEndsAt`). */
export const UPFORK_ACCOUNT_ID = "upfork";
export const CLIENT_ID = "cairn";
/**
 * `read install` for the knowledge engine and installs; `lessons` for the lesson intake and the vouches (U1c,
 * `irinlayer/docs/cairn-api.md` §1, read 2026-11-14). A sign-in made before P9b holds `read install articles`: UpFork
 * still accepts it for every lesson call, so it keeps working, and the account says how to move to the narrower scope.
 */
export const SCOPE = "read install lessons";
/** The scope P9 asked for; a token with it still records lessons (`articles` is accepted for `lessons`). */
export const OLD_SCOPE = "read install articles";
export const SCHEME_REDIRECT = "cairn://auth/callback";
const TOKENS = "upfork:tokens";
const REVOKE = "upfork:revoke-pending";
const ACCOUNT_KEY = "upfork.account";
/** A sign-in flow waits this long for the browser (the code itself lasts 5 minutes once made). */
const FLOW_MS = 15 * 60_000;
/** Refresh this long before the access token ends. */
const EARLY_MS = 5 * 60_000;

interface Tokens {
  access: string;
  refresh: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
  scope: string;
}

interface StoredAccount {
  displayName?: string;
  avatarData?: string | undefined;
  email?: string;
  deviceName?: string;
  signedInAt?: string;
  /** `needs_sign_in`: UpFork said the sign-in is over (invalid_grant). */
  ended?: boolean;
  refresh?: { ok: boolean; at: string; words: string };
}

interface Flow {
  id: string;
  verifier: string;
  state: string;
  redirect: string;
  server?: Server;
  timer: NodeJS.Timeout;
  poll: SignInPoll;
}

export interface UpForkAuthOptions {
  opened: OpenedDatabase;
  secrets: () => SecretStore;
  http: UpForkHttp;
  /** UpFork's origin: the issuer, the API and `/mcp` (one origin, as on upfork.dev). */
  baseUrl: string;
  log: Logger;
  appVersion: string;
  /** Told when the sign-in changes (signed in, refreshed, ended, signed out). */
  onChanged?: (change: "account" | "renewed") => void;
  /** "This version is too old" words from the remote configuration, or undefined. */
  updateWords?: () => string | undefined;
  /** Forces the `cairn://` return (tests; a machine where loopback is not wanted). */
  redirect?: "loopback" | "scheme";
  now?: () => number;
  /** Pauses between attempts to trade a code (tests shorten them). */
  retryDelaysMs?: readonly number[];
}

export class UpForkAuth {
  readonly #o: UpForkAuthOptions;
  readonly #flows = new Map<string, Flow>();
  #refreshing: Promise<string | undefined> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #refreshFailures = 0;
  readonly #now: () => number;

  constructor(o: UpForkAuthOptions) {
    this.#o = o;
    this.#now = o.now ?? Date.now;
  }

  get host(): string {
    return new URL(this.#o.baseUrl).host;
  }

  #settings(): SettingsService {
    return new SettingsService(this.#o.opened.db);
  }

  #stored(): StoredAccount {
    return (this.#settings().get(ACCOUNT_KEY) as StoredAccount | undefined) ?? {};
  }

  #store(account: StoredAccount): void {
    this.#settings().set(ACCOUNT_KEY, account);
  }

  #tokens(): Tokens | undefined {
    try {
      const raw = this.#o.secrets().get(TOKENS);
      return raw ? (JSON.parse(raw) as Tokens) : undefined;
    } catch {
      return undefined;
    }
  }

  #saveTokens(t: Tokens): void {
    this.#o.secrets().set(TOKENS, JSON.stringify(t));
  }

  account(): UpForkAccount {
    const s = this.#stored();
    const t = this.#tokens();
    const update = this.#o.updateWords?.();
    let pending: boolean;
    try {
      pending = this.#o.secrets().has(REVOKE);
    } catch {
      pending = false;
    }
    const state: UpForkAccount["state"] = t ? "signed_in" : s.ended ? "needs_sign_in" : "signed_out";
    return {
      state,
      host: this.host,
      ...(state !== "signed_out" && s.displayName ? { displayName: s.displayName } : {}),
      ...(state === "signed_in" && s.avatarData ? { avatarData: s.avatarData } : {}),
      ...(state !== "signed_out" && s.email ? { email: s.email } : {}),
      ...(state !== "signed_out" && s.deviceName ? { deviceName: s.deviceName } : {}),
      ...(state === "signed_in" && s.signedInAt ? { signedInAt: s.signedInAt } : {}),
      ...(t ? { signInEndsAt: new Date(t.refreshExpiresAt).toISOString() } : {}),
      ...(state === "signed_in" && s.refresh ? { refresh: s.refresh } : {}),
      ...(pending ? { revokePending: true } : {}),
      ...(update ? { update } : {}),
      ...(t && this.scopeOutdated ? { scopeWords: this.mayRecordLessons ? "Signed in with the older permission set (it also allows writing articles). It keeps working. Sign in again once to switch to the narrower one, “Record lessons in your name”: you stay signed in meanwhile." : "This sign-in may not record lessons on UpFork. Sign in again and allow “Record lessons in your name” to send lessons; everything else keeps working meanwhile." } : {}),
    };
  }

  /** The token was given the P9 scope (`articles`, no `lessons`): it works, and a fresh sign-in narrows it. */
  get scopeOutdated(): boolean {
    const t = this.#tokens();
    return t !== undefined && !t.scope.split(/\s+/).includes("lessons");
  }

  /**
   * UpFork refused a lesson call for want of the `lessons` scope (403 insufficient_scope): the stored scope is wrong
   * about what UpFork granted, so it is corrected to what UpFork says (no lesson scope), and the account offers a fresh
   * sign-in. The person stays signed in: every other call keeps working.
   */
  markScopeRefused(): void {
    const t = this.#tokens();
    if (!t) return;
    const scope = t.scope.split(/\s+/).filter((x) => x && x !== "lessons" && x !== "articles");
    this.#saveTokens({ ...t, scope: scope.join(" ") });
    this.#changed();
  }

  /** Whether the token's scope lets Cairn record lessons (`lessons`, or the older `articles`). */
  get mayRecordLessons(): boolean {
    const scope = this.#tokens()?.scope.split(/\s+/) ?? [];
    return scope.includes("lessons") || scope.includes("articles");
  }

  get signedIn(): boolean {
    return this.#tokens() !== undefined;
  }

  /** When the sign-in ends if Cairn is not used before then (P14b's `signInEndsAt`), in ms. */
  signInEndsAt(): number | undefined {
    return this.#tokens()?.refreshExpiresAt;
  }

  // ─── Signing in ────────────────────────────────────────────────────────────────────────────────────────────

  async start(): Promise<{ flowId: string; authorizeUrl: string; redirect: "loopback" | "scheme" }> {
    const update = this.#o.updateWords?.();
    if (update) throw new UpForkError("http", update, { code: "min_version" });
    // Fails early, before the browser opens, when secure storage is locked (the tokens could not be kept).
    this.#o.secrets();
    for (const f of this.#flows.values()) this.#end(f, { state: "cancelled", words: "A new sign-in was started." });
    const verifier = randomBytes(48).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(24).toString("base64url");
    const id = randomUUID().replace(/-/g, "");
    let server: Server | undefined;
    let redirect = SCHEME_REDIRECT;
    if (this.#o.redirect !== "scheme") {
      try {
        server = await this.#listen(id);
        const address = server.address();
        if (address && typeof address === "object") redirect = `http://127.0.0.1:${address.port}/callback`;
      } catch (error) {
        this.#o.log.warn("loopback for sign-in could not be opened; using cairn://", { error: error instanceof Error ? error.message : String(error) });
        server = undefined;
      }
    }
    const flow: Flow = {
      id,
      verifier,
      state,
      redirect,
      ...(server ? { server } : {}),
      timer: setTimeout(() => this.#end(flow, { state: "failed", words: "The sign-in waited 15 minutes for the browser and stopped. Start it again when you are ready." }), FLOW_MS),
      poll: { state: "waiting" },
    };
    flow.timer.unref?.();
    this.#flows.set(id, flow);
    const q = new URLSearchParams({ response_type: "code", client_id: CLIENT_ID, redirect_uri: redirect, scope: SCOPE, state, code_challenge: challenge, code_challenge_method: "S256" });
    this.#o.log.info("upfork sign-in started", { host: this.host, redirect: server ? "loopback" : "scheme" });
    return { flowId: id, authorizeUrl: `${this.#o.baseUrl}/oauth/authorize?${q.toString()}`, redirect: server ? "loopback" : "scheme" };
  }

  poll(flowId: string): SignInPoll {
    const flow = this.#flows.get(flowId);
    if (!flow) return { state: "failed", words: "This sign-in is no longer waiting. Start it again." };
    if (flow.poll.state !== "waiting") this.#flows.delete(flowId);
    return flow.poll;
  }

  cancel(flowId: string): void {
    const flow = this.#flows.get(flowId);
    if (flow) this.#end(flow, { state: "cancelled", words: "Sign-in cancelled." });
    this.#flows.delete(flowId);
  }

  /** The `cairn://auth/callback?…` link main received from the operating system. */
  async schemeCallback(url: string): Promise<boolean> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    if (`${u.protocol}//${u.host}${u.pathname}` !== SCHEME_REDIRECT) return false;
    const flow = [...this.#flows.values()].find((f) => f.redirect === SCHEME_REDIRECT && f.state === u.searchParams.get("state") && f.poll.state === "waiting");
    if (!flow) return false;
    await this.#answer(flow, u.searchParams);
    return true;
  }

  #listen(flowId: string): Promise<Server> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        const u = new URL(req.url ?? "/", "http://127.0.0.1");
        const flow = this.#flows.get(flowId);
        if (u.pathname !== "/callback" || !flow) {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end("Not found.");
          return;
        }
        void this.#answer(flow, u.searchParams).then((poll) => {
          const ok = poll.state === "done";
          res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" });
          res.end(page(ok ? "You are signed in to Cairn Code" : "Sign-in did not finish", ok ? "You can close this tab and go back to Cairn Code." : (poll.words ?? "Go back to Cairn Code to try again.")));
        });
      });
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(server));
    });
  }

  async #answer(flow: Flow, q: URLSearchParams): Promise<SignInPoll> {
    if (flow.poll.state !== "waiting") return flow.poll;
    if (q.get("state") !== flow.state) return this.#end(flow, { state: "failed", words: "The answer from the browser did not belong to this sign-in, so Cairn ignored it. Start the sign-in again." });
    const iss = q.get("iss");
    if (iss !== null && iss.replace(/\/+$/, "") !== this.#o.baseUrl) {
      return this.#end(flow, { state: "failed", words: `The answer came from ${iss}, not from ${this.host}, so Cairn did not use it. Start the sign-in again.` });
    }
    const error = q.get("error");
    if (error) {
      return this.#end(flow, { state: "failed", words: error === "access_denied" ? "You pressed Cancel on UpFork, so Cairn is not signed in. Start again whenever you like." : `UpFork did not sign you in (${error.slice(0, 60)}). Start the sign-in again.` });
    }
    const code = q.get("code");
    if (!code) return this.#end(flow, { state: "failed", words: "The browser came back without a sign-in code. Start the sign-in again." });
    try {
      const body = await this.#trade(flow, code);
      const now = this.#now();
      // Signing in again while signed in (the move to the narrower scope): the old refresh token is ended at UpFork,
      // later if UpFork cannot be reached now. The person is never signed out for it.
      const replaced = this.#tokens();
      if (replaced && replaced.refresh !== body.refresh) {
        void this.#revoke(replaced.refresh).then((ok) => {
          if (!ok) this.#o.secrets().set(REVOKE, replaced.refresh);
        });
      }
      this.#saveTokens({ access: body.access, refresh: body.refresh, accessExpiresAt: now + body.expiresIn * 1000, refreshExpiresAt: now + body.refreshExpiresIn * 1000, scope: body.scope });
      this.#refreshFailures = 0;
      const prior = this.#stored();
      this.#store({ ...(prior.displayName ? { displayName: prior.displayName } : {}), signedInAt: new Date(now).toISOString() });
      await this.#loadMe().catch(() => undefined);
      this.#o.log.info("upfork signed in", { host: this.host });
      this.#changed();
      this.#schedule();
      return this.#end(flow, { state: "done", account: this.account() });
    } catch (error) {
      const words = error instanceof UpForkError ? error.message : "Cairn could not finish the sign-in. Start it again.";
      this.#o.log.warn("upfork sign-in failed", { reason: words });
      return this.#end(flow, { state: "failed", words });
    }
  }

  /** Trades the code. Repeated only for a failure before the request left this computer (a code is good once). */
  async #trade(flow: Flow, code: string): Promise<{ access: string; refresh: string; expiresIn: number; refreshExpiresIn: number; scope: string }> {
    const delays = this.#o.retryDelaysMs ?? [1_000, 3_000, 8_000, 15_000];
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code,
      redirect_uri: flow.redirect,
      code_verifier: flow.verifier,
      device_name: deviceName(),
      platform: process.platform,
      app_version: this.#o.appVersion,
    }).toString();
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.#o.http.request(`${this.#o.baseUrl}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: form, firstByteMs: 60_000 });
        const json = (await res.json()) as Record<string, unknown> | null;
        if (res.status === 200 && json && typeof json["access_token"] === "string" && typeof json["refresh_token"] === "string") {
          return {
            access: json["access_token"],
            refresh: json["refresh_token"],
            expiresIn: num(json["expires_in"], 3600),
            refreshExpiresIn: num(json["refresh_token_expires_in"], 180 * 86_400),
            scope: typeof json["scope"] === "string" ? json["scope"] : SCOPE,
          };
        }
        const err = typeof json?.["error"] === "string" ? json["error"] : `status ${res.status}`;
        if (err === "invalid_grant") throw new UpForkError("http", "UpFork did not accept the sign-in code: it was already used, it expired (codes last 5 minutes), or the link dropped while UpFork was answering. Start the sign-in again.", { status: res.status, code: err });
        throw new UpForkError("http", `UpFork refused the sign-in (${err.slice(0, 60)}). Start it again; if it keeps happening, tell UpFork.`, { status: res.status, code: err });
      } catch (error) {
        const e = error instanceof UpForkError ? error : new UpForkError("network", "Cairn could not reach UpFork.");
        const repeatable = (e.kind === "network" || e.kind === "timeout") && e.extra.beforeSend === true;
        if (!repeatable || attempt >= delays.length) {
          if (e.kind === "network" || e.kind === "timeout") {
            throw new UpForkError(e.kind, `${e.message.replace(/\.$/, "")}. ${e.extra.beforeSend ? `Cairn tried ${attempt + 1} times.` : "The link dropped after the code was sent, and a code is good only once, so Cairn did not send it again."} Check the connection or the proxy in Settings → Network, then start the sign-in again.`, e.extra);
          }
          throw e;
        }
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
    }
  }

  #end(flow: Flow, poll: SignInPoll): SignInPoll {
    if (flow.poll.state === "waiting") flow.poll = poll;
    clearTimeout(flow.timer);
    // Give the browser its answer page before the listener closes.
    const server = flow.server;
    if (server) setTimeout(() => server.close(), 2_000).unref?.();
    return flow.poll;
  }

  async #loadMe(): Promise<void> {
    const token = this.#tokens()?.access;
    if (!token) return;
    const res = await this.#o.http.request(`${this.#o.baseUrl}/api/cairn/v1/me`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
    const me = (await res.json()) as { displayName?: unknown; avatarData?: unknown; email?: unknown; session?: { deviceName?: unknown } } | null;
    if (res.status !== 200 || !me) return;
    // Current UpFork profiles may omit the thumbnail. Never fetch an account-supplied URL.
    const s = this.#stored();
    const avatar = UpForkAvatarData.safeParse(me.avatarData);
    this.#store({
      ...s,
      avatarData: avatar.success ? avatar.data : undefined,
      ...(typeof me.displayName === "string" ? { displayName: me.displayName.slice(0, 200) } : {}),
      ...(typeof me.email === "string" ? { email: me.email.slice(0, 320) } : {}),
      ...(typeof me.session?.deviceName === "string" ? { deviceName: me.session.deviceName.slice(0, 64) } : {}),
    });
  }

  // ─── Staying signed in ─────────────────────────────────────────────────────────────────────────────────────

  /**
   * An access token for a request to UpFork, refreshed first when it ends within five minutes. When the refresh cannot
   * reach UpFork the old token is returned (it may still work, or the call fails as "UpFork unreachable"): never a
   * sign-out. Undefined only when not signed in.
   */
  async accessToken(): Promise<string | undefined> {
    const t = this.#tokens();
    if (!t) return undefined;
    if (t.accessExpiresAt - this.#now() > EARLY_MS) return t.access;
    return (await this.refresh()) ?? this.#tokens()?.access;
  }

  /** After a 401 `invalid_token`: refresh once (U1's rule), then the caller repeats the request. */
  #previousAccess: string | undefined;

  async afterUnauthorized(rejected?: string): Promise<string | undefined> {
    const current = this.#tokens()?.access;
    if (current && rejected && current !== rejected) return this.#previousAccess === rejected ? current : undefined;
    return this.refresh();
  }

  /** One refresh at a time; the newest pair kept. Undefined when it did not work (the reason is in `account().refresh`). */
  refresh(): Promise<string | undefined> {
    this.#refreshing ??= this.#refreshOnce().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  async #refreshOnce(): Promise<string | undefined> {
    const t = this.#tokens();
    if (!t) return undefined;
    const at = new Date(this.#now()).toISOString();
    try {
      const res = await this.#o.http.request(`${this.#o.baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: t.refresh }).toString(),
        firstByteMs: 60_000,
      });
      const json = (await res.json()) as Record<string, unknown> | null;
      if (this.#tokens()?.refresh !== t.refresh) return undefined;
      if (res.status === 200 && json && typeof json["access_token"] === "string" && typeof json["refresh_token"] === "string") {
        const now = this.#now();
        this.#saveTokens({ access: json["access_token"], refresh: json["refresh_token"], accessExpiresAt: now + num(json["expires_in"], 3600) * 1000, refreshExpiresAt: now + num(json["refresh_token_expires_in"], 180 * 86_400) * 1000, scope: typeof json["scope"] === "string" ? json["scope"] : t.scope });
        this.#previousAccess = t.access;
        this.#refreshFailures = 0;
        this.#store({ ...this.#stored(), refresh: { ok: true, at, words: "Renewed in the background." } });
        this.#changed("renewed");
        this.#schedule();
        return json["access_token"];
      }
      if (json?.["error"] === "invalid_grant") {
        // The only answer that ends a sign-in: UpFork says it is over (signed out elsewhere, expired, a copied token).
        this.#o.secrets().delete(TOKENS);
        this.#store({ ...this.#stored(), ended: true, refresh: { ok: false, at, words: "UpFork ended this sign-in (signed out elsewhere, or unused for too long). Sign in again for UpFork's knowledge; your own keys keep working." } });
        this.#o.log.info("upfork sign-in ended by the server");
        this.#changed();
        return undefined;
      }
      throw new UpForkError("http", `UpFork answered ${res.status} to the renewal.`, { status: res.status });
    } catch (error) {
      // A closed path, a timeout or a 5xx: keep everything and try again later (§7 item 8).
      this.#refreshFailures++;
      const words = `${error instanceof UpForkError ? error.message.replace(/\.$/, "") : "UpFork could not be reached"}. You stay signed in; Cairn tries again in the background and your own keys keep working.`;
      this.#store({ ...this.#stored(), refresh: { ok: false, at, words: words.slice(0, 600) } });
      this.#o.log.info("upfork renewal postponed", { failures: this.#refreshFailures });
      this.#schedule();
      return undefined;
    }
  }

  /** The next background renewal: before the access token ends, or after a failure with backoff (30 s → 15 min). */
  #schedule(): void {
    if (this.#timer) clearTimeout(this.#timer);
    const t = this.#tokens();
    if (!t) return;
    const backoff = this.#refreshFailures > 0 ? Math.min(15 * 60_000, 30_000 * 2 ** (this.#refreshFailures - 1)) : undefined;
    const delay = backoff ?? Math.max(10_000, t.accessExpiresAt - this.#now() - EARLY_MS);
    this.#timer = setTimeout(() => void this.refresh(), Math.min(delay, 2 ** 31 - 1));
    this.#timer.unref?.();
  }

  /** Starts the background renewal and any pending revocation. Never awaited by startup. */
  startBackground(): void {
    this.#schedule();
    void this.#revokePending();
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const f of this.#flows.values()) this.#end(f, { state: "cancelled", words: "Cairn is closing." });
  }

  // ─── Signing out ───────────────────────────────────────────────────────────────────────────────────────────

  /** Ends the sign-in here at once; revokes it at UpFork now, or later if UpFork cannot be reached. */
  async signOut(): Promise<{ account: UpForkAccount; words: string }> {
    const t = this.#tokens();
    const secrets = this.#o.secrets();
    secrets.delete(TOKENS);
    this.#settings().delete(ACCOUNT_KEY);
    if (this.#timer) clearTimeout(this.#timer);
    this.#changed();
    if (!t) return { account: this.account(), words: "Signed out." };
    const revoked = await this.#revoke(t.refresh);
    if (revoked) return { account: this.account(), words: "Signed out. UpFork ended this computer's sign-in." };
    secrets.set(REVOKE, t.refresh);
    return { account: this.account(), words: `Signed out on this computer. ${this.host} could not be reached to end the sign-in there; Cairn will end it when it can, or you can end it in UpFork's Settings → Connected apps.` };
  }

  async #revoke(refresh: string): Promise<boolean> {
    try {
      const res = await this.#o.http.request(`${this.#o.baseUrl}/oauth/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: CLIENT_ID, token: refresh }).toString() });
      await res.text();
      return res.status === 200;
    } catch {
      return false;
    }
  }

  async #revokePending(): Promise<void> {
    let refresh: string | undefined;
    try {
      refresh = this.#o.secrets().get(REVOKE);
    } catch {
      return;
    }
    if (!refresh) return;
    if (await this.#revoke(refresh)) {
      this.#o.secrets().delete(REVOKE);
      this.#o.log.info("pending upfork revocation done");
      this.#changed();
    } else {
      const timer = setTimeout(() => void this.#revokePending(), 10 * 60_000);
      timer.unref?.();
    }
  }

  #changed(change: "account" | "renewed" = "account"): void {
    if (change === "account") this.#previousAccess = undefined;
    this.#o.onChanged?.(change);
  }
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** The computer's name UpFork shows ("Cairn Code · <computer>"): 64 characters, no control characters. */
export function deviceName(): string {
  return [...(hostname() || "A computer")]
    .filter((c) => c.charCodeAt(0) > 31 && c.charCodeAt(0) !== 127)
    .join("")
    .slice(0, 64);
}

function page(title: string, body: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><meta name="color-scheme" content="light dark"><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:Canvas;color:CanvasText}main{max-width:28rem;padding:2rem}h1{font-size:1.25rem;margin:0 0 .5rem}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(body)}</p></main></body></html>`;
}
