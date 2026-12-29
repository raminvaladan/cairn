/**
 * UpFork inside Cairn, per data directory (P9): the address, the remote configuration, the sign-in, the MCP hub and
 * the knowledge engine, and the window's `upfork.*`, `knowledge.*`, `lesson.*` and `mcp.*` ops.
 *
 * Where UpFork is: `https://upfork.dev`, unless the app was started with `CAIRN_UPFORK_URL` (a local API or the fake in
 * tests). An override must be https, or http to this machine only, so a token never crosses a network in clear.
 */
import { VoiceQuotes, VoiceOutput } from "@cairn/protocol";
import type { LessonDraftFields, NetworkSettings, SessionOp, SessionOpResult } from "@cairn/protocol";
import type { OpenedDatabase, SecretStore } from "@cairn/db";
import type { Logger } from "@cairn/logging";
import type { Route, SystemProxyResolver } from "@cairn/providers";
import type { Tool } from "@cairn/tools";
import { UpForkAuth, UPFORK_ACCOUNT_ID } from "./auth.js";
import { RemoteConfig } from "./config.js";
import { UpForkModels } from "./models.js";
import { UpForkHttp } from "./http.js";
import { KnowledgeEngine } from "./knowledge.js";
import { LessonIntake } from "./lessons.js";
import { localContext, scrubFields } from "./scrub.js";
import { McpHub, UPFORK_SERVER } from "./mcp.js";

export const DEFAULT_UPFORK_URL = "https://upfork.dev";

const KIND_WORDS: Record<string, string> = { home: "a path in your home folder", path: "the project's path", user: "your user name", computer: "this computer's name", email: "an e-mail address", secret: "something shaped like a secret", project: "the project folder's name" };

/** UpFork's origin from the environment, with an override refused unless https or loopback http. */
export function upforkUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env["CAIRN_UPFORK_URL"];
  if (!raw) return DEFAULT_UPFORK_URL;
  try {
    const u = new URL(raw);
    const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
    if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) return u.origin;
  } catch {
    // fall through
  }
  return DEFAULT_UPFORK_URL;
}

export interface UpForkServiceOptions {
  opened: OpenedDatabase;
  secrets: () => SecretStore;
  network: () => NetworkSettings;
  systemProxy: SystemProxyResolver;
  log: Logger;
  appVersion: string;
  interrupt?: () => AbortSignal;
  /** P14b: told when the sign-in changes, so sessions waiting for a sign-in go on. */
  onCredentialsChanged?: (accountId: string) => void;
  /** Read the remote configuration and renew the sign-in in the background (the app; not unit tests). */
  background?: boolean;
  baseUrl?: string;
  redirect?: "loopback" | "scheme";
  onUpForkRequest?: (method: string, tool?: string) => void;
  timeouts?: { preflightMs: number; errorMs: number; productsMs: number };
  /** Pauses between tries of a lesson send whose path is closed (tests shorten them). */
  lessonRetryDelaysMs?: readonly number[];
  /** Tests: the route UpFork's requests take (an unreachable proxy for UpFork alone). */
  route?: (url: string) => Promise<Route>;
}

/** Lesson ops that write to a session's log go through the agent (the one writer of the log). */
export interface KnowledgeRecorder {
  rate(sessionId: string, input: { lessonNumber: string; applicationTurnId?: string; helped: boolean; sent: boolean; words: string }): { events: unknown[] };
  draftSent(
    sessionId: string,
    input: { draftId: string; outcome: "sent" | "failed" | "dismissed"; words: string; upforkDraftId?: string; publish?: boolean; state?: string; number?: string; notPublished?: string },
  ): { events: unknown[] };
  /** What the session used (for "versions" and "model" when a rating or draft is sent), and its project. */
  context(sessionId: string): { versions: string; model: string; draft?: (draftId: string) => boolean; environmentId?: string | undefined; folder?: string | undefined };
}

export class UpForkService {
  readonly baseUrl: string;
  readonly http: UpForkHttp;
  readonly config: RemoteConfig;
  readonly auth: UpForkAuth;
  readonly models: UpForkModels;
  readonly hub: McpHub;
  readonly knowledge: KnowledgeEngine;
  readonly lessons: LessonIntake;
  readonly #background: boolean;
  #warmedAt = 0;

  constructor(o: UpForkServiceOptions) {
    this.#background = o.background === true;
    this.baseUrl = o.baseUrl ?? upforkUrl();
    this.http = new UpForkHttp({ network: o.network, systemProxy: o.systemProxy, ...(o.interrupt ? { interrupt: o.interrupt } : {}), ...(o.route ? { route: o.route } : {}) });
    this.config = new RemoteConfig({ opened: o.opened, http: this.http, baseUrl: this.baseUrl, log: o.log, appVersion: o.appVersion });
    this.auth = new UpForkAuth({
      opened: o.opened,
      secrets: o.secrets,
      http: this.http,
      baseUrl: this.baseUrl,
      log: o.log,
      appVersion: o.appVersion,
      updateWords: () => this.config.updateWords(),
      ...(o.redirect ? { redirect: o.redirect } : {}),
      onChanged: (change) => {

        o.onCredentialsChanged?.(UPFORK_ACCOUNT_ID);
        // The MCP transport reads the current token on every request. Rotation can occur inside an active call.
        if (change === "renewed") return;
        this.models.reset();
        // The tools a signed-in member sees differ from a guest's: forget the list, so the next use lists them again.
        // Nothing is sent from here (with the master switch off nothing at all goes to UpFork on its own).
        void this.hub.forget(UPFORK_SERVER).then(() => {
          // Signed in or out: the new list (a member's or a guest's) is read at once (D-P19-10).
          if (o.background) this.warm();
        });
        if (o.background && this.auth.signedIn) this.config.start();
        else this.config.stop();
      },
    });
    this.models = new UpForkModels({ auth: this.auth, http: this.http, baseUrl: this.baseUrl, unsupported: () => !!this.config.updateWords() });
    this.hub = new McpHub({
      opened: o.opened,
      http: this.http,
      log: o.log,
      upforkUrl: `${this.baseUrl}/mcp`,
      upforkToken: () => this.auth.accessToken(),
      upforkUnauthorized: (rejected) => this.auth.afterUnauthorized(rejected),
      upforkSignedIn: () => this.auth.signedIn,
      locks: () => this.config.state.locks,
      metered: () => this.config.state.body.knowledgeTools,
      appVersion: o.appVersion,
      onQuotaSpent: (q) => this.knowledge.markSpent(q),
      ...(o.onUpForkRequest ? { onUpForkRequest: o.onUpForkRequest } : {}),
    });
    this.knowledge = new KnowledgeEngine({ opened: o.opened, hub: this.hub, auth: this.auth, config: this.config, http: this.http, baseUrl: this.baseUrl, log: o.log, ...(o.timeouts ? { timeouts: o.timeouts } : {}) });
    this.lessons = new LessonIntake({
      opened: o.opened,
      http: this.http,
      auth: this.auth,
      baseUrl: this.baseUrl,
      log: o.log,
      appVersion: o.appVersion,
      ...(o.lessonRetryDelaysMs ? { retryDelaysMs: o.lessonRetryDelaysMs } : {}),
      ...(o.onUpForkRequest ? { onRequest: (method: string, path: string) => o.onUpForkRequest!(method, `api${path}`) } : {}),
    });
    if (o.background) {
      if (this.auth.signedIn) this.config.start();
      this.auth.startBackground();
    }
  }

  /**
   * The servers' tools for the model (strong tiers only; the agent decides). UpFork's are left out while its knowledge
   * is off for this project, or the person is signed out. Only tools already listed: never a connection on the hot path.
   */
  modelTools(environmentId: string | undefined): Tool<unknown>[] {
    const exclude = new Set<string>();
    if (!this.knowledge.toolsOpen(environmentId)) exclude.add(UPFORK_SERVER);
    // A server whose listing failed or never ran (offline at start, a sign-in change) is listed again in the
    // background, at most every 30 s, so the next request has its tools instead of none for the whole session.
    if (this.#background && this.hub.unlisted(exclude).length > 0 && Date.now() - this.#warmedAt > 30_000) this.warm();
    return this.hub.modelTools(exclude);
  }

  /** Lists the tools of every server in the background, so a strong model has them from its first request. */
  warm(): void {
    this.#warmedAt = Date.now();
    void this.hub.warm(new Set(this.knowledge.toolsOpen(undefined) ? [] : [UPFORK_SERVER]));
  }

  /**
   * Lists any unlisted server now, bounded (D-P19-10): the first request of a session waits up to `ms` for it rather
   * than going out without the tools; a slow server is left to finish in the background.
   */
  async ready(environmentId: string | undefined, ms = 3_000): Promise<void> {
    const exclude = new Set<string>(this.knowledge.toolsOpen(environmentId) ? [] : [UPFORK_SERVER]);
    if (this.hub.unlisted(exclude).length === 0) return;
    this.#warmedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.hub.warm(exclude), new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
    if (timer) clearTimeout(timer);
  }

  mcpStatus(environmentId: string | undefined, exposed: ReadonlySet<string>, restriction?: string): string {
    const skip = this.knowledge.skip(environmentId);
    const lines = [
      "## Cairn live MCP access",
      "Use these facts and this request's tool definitions to answer access questions. Cairn owns these connections. A project's files do not establish this session's MCP access.",
      `UpFork account: ${this.auth.account().state}. Global knowledge: ${this.knowledge.enabled ? "on" : "off"}. Project knowledge: ${!environmentId || this.knowledge.projectEnabled(environmentId) ? "on" : "off"}. Eligibility: ${skip?.state ?? "enabled"}.`,
    ];
    const signedIn = this.auth.signedIn;
    const open = this.knowledge.toolsOpen(environmentId);
    lines.push(
      `Four separate facts. 1) UpFork account: ${signedIn ? "signed in" : "signed out"}. 2) Server connections: listed below with their state. 3) Project permission for UpFork tools: ${open ? "allowed" : "not allowed (UpFork knowledge is off globally or for this project)"}. 4) Tools actually exposed in this request: the counts below${open && !signedIn ? "; UpFork's are its guest list while signed out" : ""}. Automatic lessons (Eligibility) need sign-in; the tools do not.`,
    );
    if (restriction) lines.push(`Model exposure: ${restriction}.`);
    for (const server of this.hub.accessSummary()) {
      const available = server.tools.filter(({ name }) => exposed.has(name));
      const approval = available.filter(({ level }) => level === "ask").length;
      const blocked = server.tools.filter(({ level }) => level === "block").length;
      const names = available.slice(0, 16).map(({ name, level }) => `${name} (${level === "ask" ? "approval required" : "allowed"})`);
      lines.push(`Server ${server.id}: ${server.state}. Exposed to this model: ${available.length}; approval required: ${approval}; blocked by permission: ${blocked}; app-managed lookup tools: ${server.appOnly}.${names.length ? ` Tools: ${names.join(", ")}.` : ""}`);
    }
    return lines.join("\n");
  }

  close(): void {
    this.models.reset();
    this.config.stop();
    this.auth.stop();
    void this.hub.close();
  }

  /** The window's ops, or undefined for every other op. */
  async op(op: SessionOp, recorder: () => KnowledgeRecorder): Promise<SessionOpResult | undefined> {
    switch (op.op) {
      case "upfork.voice.options":
      case "upfork.voice": {
        const token = await this.auth.accessToken();
        if (!token) throw new Error("Sign in to use voice.");
        const payload = op.op === "upfork.voice" ? {
          id: crypto.randomUUID(), feature: op.quote.feature, version: op.quote.version,
          currency: op.quote.currency, maximum: op.quote.maximum, text: op.text, wav: op.wav,
        } : undefined;
        let raw: string;
        let status: number;
        try {
          const response = await this.http.request(`${this.baseUrl}/api/cairn/v1/voice`, {
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}),
            signal: AbortSignal.timeout(20000), firstByteMs: 20000,
          });
          raw = await response.text();
          status = response.status;
        } catch {
          throw new Error("Voice unavailable.");
        }
        if (status === 403 || status === 429 || status === 402)
          throw new Error("Check your voice plan or remaining budget.");
        if (status !== 200 || raw.length > 710000) throw new Error("Voice unavailable.");
        // The server logs operation failures. Never propagate response bodies or parser excerpts.
        try {
          const result: unknown = JSON.parse(raw);
          return op.op === "upfork.voice.options"
            ? { op: op.op, quotes: VoiceQuotes.parse(result) }
            : { op: op.op, output: VoiceOutput.parse(result) };
        } catch {
          throw new Error("Invalid voice response.");
        }
      }
      case "upfork.models":
        return { op: "upfork.models", view: await this.models.read(op.refresh) };
      case "upfork.profile":
        return { op: "upfork.profile", account: this.auth.account() };
      case "upfork.account":
        if (this.auth.signedIn) await this.knowledge.refreshQuota().catch(() => undefined);
        return { op: "upfork.account", account: this.auth.account(), knowledge: this.knowledge.view() };
      case "upfork.signin.start":
        await this.config.refresh(AbortSignal.timeout(4000));
        return { op: "upfork.signin.start", start: await this.auth.start() };
      case "upfork.signin.poll":
        return { op: "upfork.signin.poll", poll: this.auth.poll(op.flowId) };
      case "upfork.signin.cancel":
        this.auth.cancel(op.flowId);
        return { op: "upfork.signin.cancel" };
      case "upfork.signin.callback":
        return { op: "upfork.signin.callback", handled: await this.auth.schemeCallback(op.url) };
      case "upfork.signout": {
        const { account, words } = await this.auth.signOut();
        return { op: "upfork.signout", account, words };
      }
      case "knowledge.set":
        this.knowledge.setEnabled(op.enabled);
        if (op.enabled) this.warm();
        return { op: "knowledge.set", knowledge: this.knowledge.view() };
      case "knowledge.project":
        this.knowledge.setProject(op.environmentId, op.enabled);
        if (op.enabled) this.warm();
        return { op: "knowledge.project", environmentId: op.environmentId, enabled: this.knowledge.projectEnabled(op.environmentId) };
      case "knowledge.search": {
        const r = await this.knowledge.manualSearch(op.query);
        return { op: "knowledge.search", total: r.total, lessons: r.lessons, words: r.words };
      }
      case "lesson.rate": {
        const rec = recorder();
        const ctx = rec.context(op.sessionId);
        let sent = false;
        let words = op.helped ? `Recorded: ${op.lessonNumber} helped.` : `Recorded: ${op.lessonNumber} did not help.`;
        if (op.send) {
          const r = await this.knowledge.sendRating({ lessonNumber: op.lessonNumber, helped: op.helped, versions: ctx.versions, model: ctx.model, ...(op.note ? { note: op.note } : {}) });
          sent = r.ok;
          words = r.words;
        }
        const { events } = rec.rate(op.sessionId, { lessonNumber: op.lessonNumber, ...(op.applicationTurnId ? { applicationTurnId: op.applicationTurnId } : {}), helped: op.helped, sent, words });
        return { op: "lesson.rate", events: events as never, words };
      }
      case "lesson.draft.send": {
        // The draft dialog's "Send and publish" or "Draft only": the only path by which a lesson leaves Cairn.
        const rec = recorder();
        const ctx = rec.context(op.sessionId);
        if (ctx.draft && !ctx.draft(op.draftId)) throw new Error("That draft is not in this session, or it was already sent or dismissed.");
        const refuse = (reason: "project_off" | "scrubbed", words: string, extra: Record<string, unknown> = {}) => ({ op: "lesson.draft.send" as const, events: [], words, outcome: "refused" as const, reason, ...extra });
        if (!this.knowledge.lessonsEnabled(ctx.environmentId) || (ctx.environmentId && !this.knowledge.projectEnabled(ctx.environmentId))) {
          return refuse("project_off", "This project is marked “no lessons from this project”, so Cairn sends no lesson from it. Nothing was sent. Turn lessons on for it under Settings → MCP servers to send this one.");
        }
        // The scrubber runs again on what the person sends: an edit that added a path, a name or an address is caught
        // here, before anything leaves, and comes back to be read again.
        const fields = op.fields as LessonDraftFields;
        const again = scrubFields(fields as unknown as Record<string, string | undefined>, localContext(ctx.folder));
        if (again.replaced.length > 0) {
          return refuse("scrubbed", `Your edit added ${again.replaced.map((r) => KIND_WORDS[r.kind]).filter((w, i, a) => a.indexOf(w) === i).join(", ")}. Nothing was sent. Cairn replaced it with neutral words in the dialog: read it again, then choose a button.`, { fields: again.fields as unknown as LessonDraftFields, replaced: again.replaced });
        }
        const r = await this.lessons.send({ draftId: op.draftId, fields, publish: op.publish, model: ctx.model, ...(op.freshKey ? { freshKey: true } : {}) });
        const { events } = rec.draftSent(op.sessionId, {
          draftId: op.draftId,
          outcome: r.ok ? "sent" : "failed",
          words: r.words,
          publish: op.publish,
          ...(r.ok ? { upforkDraftId: r.id, state: r.state, ...(r.number ? { number: r.number } : {}), ...(r.notPublished ? { notPublished: r.notPublished } : {}) } : {}),
        });
        return r.ok
          ? { op: "lesson.draft.send", events: events as never, words: r.words, outcome: "sent", state: r.state, ...(r.number ? { number: r.number } : {}), ...(r.notPublished ? { notPublished: r.notPublished } : {}) }
          : { op: "lesson.draft.send", events: events as never, words: r.words, outcome: "refused", reason: r.reason };
      }
      case "upfork.lessons": {
        const r = await this.lessons.list();
        return { op: "upfork.lessons", lessons: r.lessons, words: r.words };
      }
      case "upfork.lessons.remove": {
        const r = await this.lessons.remove(op.id);
        return { op: "upfork.lessons.remove", lessons: r.lessons, words: r.words };
      }
      case "upfork.sharing": {
        const r = await this.lessons.setSharing(op.enabled);
        if (r.ok) {
          this.knowledge.setSharing(r.sharing ?? null, true);
          await this.knowledge.refreshQuota().catch(() => undefined);
        }
        return { op: "upfork.sharing", knowledge: this.knowledge.view(), words: r.words };
      }
      case "knowledge.lessons.project":
        this.knowledge.setLessonsProject(op.environmentId, op.enabled);
        return { op: "knowledge.lessons.project", environmentId: op.environmentId, enabled: this.knowledge.lessonsEnabled(op.environmentId) };
      case "lesson.draft.dismiss": {
        const { events } = recorder().draftSent(op.sessionId, { draftId: op.draftId, outcome: "dismissed", words: "Dismissed: nothing was sent." });
        return { op: "lesson.draft.dismiss", events: events as never };
      }
      case "mcp.servers":
        return { op: "mcp.servers", servers: await this.hub.views() };
      case "mcp.add":
        return { op: "mcp.add", server: await this.hub.add(op.name, op.url) };
      case "mcp.remove":
        await this.hub.remove(op.serverId);
        return { op: "mcp.remove" };
      case "mcp.refresh":
        return { op: "mcp.refresh", server: await this.hub.refresh(op.serverId) };
      case "mcp.level":
        return { op: "mcp.level", server: await this.hub.setLevel(op.serverId, op.level, { ...(op.tool ? { tool: op.tool } : {}), ...(op.group ? { group: op.group } : {}) }) };
      default:
        return undefined;
    }
  }
}
