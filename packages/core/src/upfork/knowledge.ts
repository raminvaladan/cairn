/**
 * The knowledge engine (brief §8, §5.2: the app fetches the lessons, not the model). What it sends to UpFork, and when:
 *
 *  - automatically, and only while "UpFork knowledge" is on (the master switch, on by default; a project can turn it off
 *    for itself), the person is signed in, the feature is on and the quota is not spent: `preflight` at the start of a
 *    task with app-selected general engineering signals and vetted public package versions; `search_lessons` with a
 *    a fixed identifier for a recognized error shape (never its free-text message) when a command or check fails;
 *    `search_products` before a component is built, using only allowlisted general terms;
 *  - on the person's action only: a search they type, "helped" / "did not help" sent as `confirm_lesson` /
 *    `dispute_lesson`, a bare lesson sent through UpFork's lesson intake (`lessons.ts`, P9b; policy item 14).
 *
 * Nothing else. Each automatic call is bounded in time and a failure of any kind (UpFork unreachable, the quota spent,
 * signed out) ends in a state the session shows and carries on from: the knowledge is never what stops a task.
 *
 * Lessons are data (§5.8, U5): they reach the model as notes marked with their origin and trust word, and nothing in a
 * lesson is run because the lesson says so.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { LessonHit, ProductHit, TrustWord, type KnowledgeView, type QuotaView } from "@cairn/protocol";
import { SettingsService, type OpenedDatabase } from "@cairn/db";
import type { Logger } from "@cairn/logging";
import type { UpForkAuth } from "./auth.js";
import type { RemoteConfig } from "./config.js";
import { UpForkError, upforkCause, type UpForkHttp } from "./http.js";
import { readSharing } from "./lessons.js";
import { QuotaSpentError, UPFORK_SERVER, type McpHub } from "./mcp.js";
import { knownErrorSignature, safePackageVersions, safeTaskSignals, safeVersionSummary } from "./outbound.js";

const ENABLED_KEY = "upfork.knowledge.enabled";
const PROJECTS_KEY = "upfork.knowledge.projects";
const SPENT_KEY = "upfork.knowledge.spent";
const QUOTA_KEY = "upfork.knowledge.quota";
const SHARING_KEY = "upfork.sharing";
const SHARING_ASKED_KEY = "upfork.sharing.asked";
const LESSON_PROJECTS_KEY = "upfork.lessons.projects";

/** Why the engine does not call UpFork right now (shown as the session's "knowledge off" mark and its words). */
export type KnowledgeSkip = "off" | "project_off" | "signed_out" | "unavailable" | "spent";

export type KnowledgeAnswer<T> = { ok: true; value: T } | { ok: false; state: KnowledgeSkip | "unreachable"; words: string; renewsAt?: string };

export interface KnowledgeOptions {
  opened: OpenedDatabase;
  hub: McpHub;
  auth: UpForkAuth;
  config: RemoteConfig;
  http: UpForkHttp;
  baseUrl: string;
  log: Logger;
  now?: () => number;
  /** Bounds of the automatic calls (tests shorten them). */
  timeouts?: { preflightMs: number; errorMs: number; productsMs: number };
}

export class KnowledgeEngine {
  readonly #o: KnowledgeOptions;
  readonly #now: () => number;
  #reachable: KnowledgeView["reachable"] = "unknown";
  #lastWords = "";

  constructor(o: KnowledgeOptions) {
    this.#o = o;
    this.#now = o.now ?? Date.now;
  }

  #settings(): SettingsService {
    return new SettingsService(this.#o.opened.db);
  }

  get enabled(): boolean {
    return this.#settings().get(ENABLED_KEY) !== false;
  }

  setEnabled(on: boolean): void {
    this.#settings().set(ENABLED_KEY, on);
    this.#o.log.info("upfork knowledge switched", { on });
  }

  projectEnabled(environmentId: string): boolean {
    const p = (this.#settings().get(PROJECTS_KEY) as Record<string, boolean> | undefined) ?? {};
    return p[environmentId] !== false;
  }

  setProject(environmentId: string, on: boolean): void {
    const p = { ...((this.#settings().get(PROJECTS_KEY) as Record<string, boolean> | undefined) ?? {}) };
    if (on) delete p[environmentId];
    else p[environmentId] = false;
    this.#settings().set(PROJECTS_KEY, p);
  }

  /** "No lessons from this project": it never drafts or sends one (P9b, policy item 14). */
  lessonsEnabled(environmentId: string | undefined): boolean {
    if (!environmentId) return true;
    const p = (this.#settings().get(LESSON_PROJECTS_KEY) as Record<string, boolean> | undefined) ?? {};
    return p[environmentId] !== false;
  }

  lessonsDecided(environmentId: string): boolean {
    const projects = this.#settings().get(LESSON_PROJECTS_KEY) as Record<string, boolean> | undefined;
    return projects !== undefined && Object.hasOwn(projects, environmentId);
  }

  setLessonsProject(environmentId: string, on: boolean): void {
    const p = { ...((this.#settings().get(LESSON_PROJECTS_KEY) as Record<string, boolean> | undefined) ?? {}) };
    p[environmentId] = on;
    this.#settings().set(LESSON_PROJECTS_KEY, p);
  }

  /** The sharing deal as UpFork last said it (`/quota` or `PUT /sharing`); kept so the page shows it at once. */
  setSharing(sharing: KnowledgeView["sharing"], asked: boolean): void {
    if (sharing) this.#settings().set(SHARING_KEY, sharing);
    if (asked) this.#settings().set(SHARING_ASKED_KEY, true);
  }

  /** The quota is spent until this time (cleared once it has passed). */
  spentUntil(): string | null {
    const s = this.#settings().get(SPENT_KEY) as { renewsAt?: string | null; at?: string } | undefined;
    if (!s) return null;
    const until = s.renewsAt ? Date.parse(s.renewsAt) : Number.NaN;
    // Without a renewal time, try again an hour after it was spent.
    const end = Number.isFinite(until) ? until : Date.parse(s.at ?? "") + 3_600_000;
    if (!Number.isFinite(end) || end <= this.#now()) {
      this.#settings().delete(SPENT_KEY);
      return null;
    }
    return new Date(end).toISOString();
  }

  /** UpFork said the quota is spent (a 429 with -32029). */
  markSpent(quota: QuotaSpentError["quota"]): void {
    this.#settings().set(SPENT_KEY, { renewsAt: quota?.renewsAt ?? null, at: new Date(this.#now()).toISOString() });
    if (quota) this.#settings().set(QUOTA_KEY, { ...quota, remaining: 0 });
    this.#o.log.info("upfork knowledge quota spent", { renewsAt: quota?.renewsAt ?? null });
  }

  /**
   * Whether UpFork's MCP tools may be offered to the model here (D-P19-10): knowledge on, globally and for this project.
   * Signed out, the model gets the tools UpFork lists for a guest; the automatic calls ({@link skip}) still need sign-in.
   */
  toolsOpen(environmentId: string | undefined): boolean {
    return this.enabled && (!environmentId || this.projectEnabled(environmentId));
  }

  /** Whether the automatic calls may run for this project, and if not, why. */
  skip(environmentId: string | undefined): { state: KnowledgeSkip; words: string; renewsAt?: string } | undefined {
    if (!this.enabled) return { state: "off", words: "UpFork knowledge is off (Settings → MCP servers). Cairn sends nothing to UpFork for this task; you can still search lessons by hand." };
    if (environmentId && !this.projectEnabled(environmentId)) return { state: "project_off", words: "UpFork knowledge is off for this project. Cairn sends nothing to UpFork for this task." };
    if (!this.#o.auth.signedIn) return { state: "signed_out", words: "Not signed in to UpFork, so no lessons for this task. Sign in under Settings → Account; your own keys keep working." };
    if (!this.#o.config.feature("knowledge")) return { state: "unavailable", words: "UpFork has turned its knowledge off for now. The session carries on without it." };
    const spent = this.spentUntil();
    if (spent) return { state: "spent", words: `UpFork's knowledge quota is used up until ${spent.slice(0, 16).replace("T", " ")} UTC. The session carries on without lessons until then.`, renewsAt: spent };
    return undefined;
  }

  view(): KnowledgeView {
    const config = this.#o.config.state;
    const available = this.#o.config.feature("knowledge");
    const stored = this.#settings().get(QUOTA_KEY) as QuotaView | undefined;
    const spent = this.spentUntil();
    const signedIn = this.#o.auth.signedIn;
    const words = !this.enabled
      ? "Off: Cairn calls UpFork for nothing on its own. A search you make by hand still works."
      : !available
        ? "UpFork has turned its knowledge off for now."
        : !signedIn
          ? "Sign in to UpFork to use its knowledge."
          : spent
            ? `The quota is used up until ${spent.slice(0, 16).replace("T", " ")} UTC; sessions carry on without lessons until then.`
            : (this.#lastWords || "On: lessons before each task and on each error.");
    return {
      enabled: this.enabled,
      available,
      quota: signedIn && stored ? stored : null,
      spentUntil: spent,
      reachable: this.#reachable,
      offProjects: Object.entries((this.#settings().get(PROJECTS_KEY) as Record<string, boolean> | undefined) ?? {}).filter(([, on]) => on === false).map(([id]) => id).slice(0, 1000),
      words: words.slice(0, 800),
      sharing: signedIn ? ((this.#settings().get(SHARING_KEY) as KnowledgeView["sharing"] | undefined) ?? null) : null,
      sharingAsked: this.#settings().get(SHARING_ASKED_KEY) === true,
      lessonsOffProjects: Object.entries((this.#settings().get(LESSON_PROJECTS_KEY) as Record<string, boolean> | undefined) ?? {}).filter(([, on]) => on === false).map(([id]) => id).slice(0, 1000),
      config: { source: config.source, version: config.body.version.slice(0, 64), fetchedAt: config.fetchedAt },
    };
  }

  /** Reads the quota (`GET /api/cairn/v1/quota`). Not metered. Never throws. */
  async refreshQuota(signal?: AbortSignal): Promise<void> {
    const token = await this.#o.auth.accessToken().catch(() => undefined);
    if (!token) return;
    try {
      const res = await this.#o.http.request(`${this.#o.baseUrl}/api/cairn/v1/quota`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, ...(signal ? { signal } : {}) });
      const body = (await res.json()) as { quotas?: { meter?: string; limit?: number | null; used?: number; remaining?: number | null; renewsAt?: string | null; enforced?: boolean; unlimitedBy?: string | null }[]; sharing?: Record<string, unknown> } | null;
      const q = body?.quotas?.find((x) => x.meter === "knowledge");
      if (res.status === 200 && body?.sharing && typeof body.sharing === "object") this.setSharing(readSharing(body.sharing), false);
      if (res.status === 200 && q) {
        this.#settings().set(QUOTA_KEY, { limit: q.limit ?? null, used: q.used ?? 0, remaining: q.remaining ?? null, renewsAt: q.renewsAt ?? null, enforced: q.enforced !== false, ...(q.unlimitedBy === "sharing" ? { unlimitedBy: "sharing" } : {}) });
        if (q.remaining !== 0) this.#settings().delete(SPENT_KEY);
        this.#reachable = "yes";
      }
    } catch {
      this.#reachable = "no";
    }
  }

  // ─── The automatic calls ───────────────────────────────────────────────────────────────────────────────────

  /** `preflight` at the start of a task: the project's dependencies and the task's sentence. */
  async preflight(input: { folder: string | undefined; task: string; environmentId: string | undefined }, signal: AbortSignal): Promise<KnowledgeAnswer<LessonHit[]>> {
    const skip = this.skip(input.environmentId);
    if (skip) return { ok: false, ...skip };
    const deps = projectDependencies(input.folder);
    const task = safeTaskSignals(input.task);
    const packages = safePackageVersions(deps);
    if (task.length === 0 && packages.length === 0) return { ok: false, state: "unavailable", words: "No general engineering context was safe and useful to send; continuing locally." };
    const args: Record<string, unknown> = { task: [...task, ...packages.map((p) => `${p.name}@${p.version}`)].join(" ").slice(0, 200) };
    return this.#lessons("preflight", args, signal, this.#o.timeouts?.preflightMs ?? 20_000);
  }

  /** `search_lessons` with an app-selected generic signature; unknown errors stay local. */
  async searchError(errorText: string, environmentId: string | undefined, signal: AbortSignal): Promise<KnowledgeAnswer<LessonHit[]>> {
    const skip = this.skip(environmentId);
    if (skip) return { ok: false, ...skip };
    const signature = knownErrorSignature(errorText);
    if (!signature) return { ok: false, state: "unavailable", words: "No safe general error signal was found, so no search was sent; continuing locally." };
    return this.#lessons("search_lessons", { query: signature }, signal, this.#o.timeouts?.errorMs ?? 15_000);
  }

  /** Install before writing: UpFork's products that may fit, before a component is built (not metered). */
  async products(task: string, environmentId: string | undefined, signal: AbortSignal): Promise<KnowledgeAnswer<ProductHit[]>> {
    const skip = this.skip(environmentId);
    if (skip) return { ok: false, ...skip };
    if (!this.#o.config.feature("install_before_writing")) return { ok: false, state: "unavailable", words: "UpFork has turned the product search off." };
    const terms = safeTaskSignals(task);
    if (terms.length === 0) return { ok: true, value: [] };
    const res = await this.#call("search_products", { query: terms.join(" ").slice(0, 200), pageSize: 3 }, signal, this.#o.timeouts?.productsMs ?? 15_000);
    if (!res.ok) return res;
    const items = ((res.value as { products?: unknown[] } | undefined)?.products ?? []).slice(0, 3);
    const hits: ProductHit[] = [];
    for (const raw of items) {
      const p = raw as Record<string, unknown>;
      const seller = (p["sellerText"] ?? {}) as Record<string, unknown>;
      const hit = ProductHit.safeParse({
        slug: String(p["slug"] ?? "").slice(0, 200),
        title: String(seller["title"] ?? p["title"] ?? p["slug"] ?? "").slice(0, 300),
        summary: String(seller["summary"] ?? "").slice(0, 600),
        price: String(p["price"] ?? "").slice(0, 120),
        license: String(p["license"] ?? "").slice(0, 120),
        url: String(p["url"] ?? "").slice(0, 400),
      });
      if (hit.success && hit.data.slug) hits.push(hit.data);
    }
    return { ok: true, value: hits };
  }

  async #lessons(tool: string, args: Record<string, unknown>, signal: AbortSignal, ms: number): Promise<KnowledgeAnswer<LessonHit[]>> {
    const res = await this.#call(tool, args, signal, ms);
    if (!res.ok) return res;
    return { ok: true, value: parseLessons(res.value) };
  }

  /** One call to UpFork's server, bounded; every failure is a state with its words, never a throw. */
  async #call(tool: string, args: Record<string, unknown>, signal: AbortSignal, ms: number): Promise<KnowledgeAnswer<unknown>> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
    try {
      const res = await this.#o.hub.call(UPFORK_SERVER, tool, args, bounded);
      this.#reachable = "yes";
      if (!res.ok) {
        this.#lastWords = `UpFork answered ${tool} with a refusal; carrying on without it.`;
        return { ok: false, state: "unreachable", words: `UpFork did not answer ${tool} usefully (${res.text.slice(0, 200)}). The session carries on without it.` };
      }
      this.#lastWords = "";
      return { ok: true, value: res.structured ?? safeJson(res.text) };
    } catch (error) {
      if (error instanceof QuotaSpentError) {
        this.markSpent(error.quota);
        const until = error.quota?.renewsAt;
        return { ok: false, state: "spent", words: `UpFork's knowledge quota is used up${until ? ` until ${until.slice(0, 16).replace("T", " ")} UTC` : ""}. The session carries on without lessons.`, ...(until ? { renewsAt: until } : {}) };
      }
      if (signal.aborted) return { ok: false, state: "unreachable", words: "Stopped." };
      const cause = upforkCause(error);
      this.#reachable = "no";
      const timedOut = bounded.aborted;
      const why = timedOut ? `UpFork did not answer within ${Math.round(ms / 1000)} s` : (cause?.message ?? (error instanceof Error ? error.message : String(error))).replace(/\.$/, "");
      const words = `${why}. Cairn carries on without UpFork's lessons for this step; nothing is lost.`;
      this.#lastWords = words;
      this.#o.log.info("upfork knowledge call failed", { tool, timedOut, kind: cause?.kind ?? "other" });
      return { ok: false, state: "unreachable", words: words.slice(0, 800) };
    }
  }

  // ─── The person's own actions ──────────────────────────────────────────────────────────────────────────────

  /** A search the person typed. It works with the switch off (it is their action); signed out, as a guest. */
  async manualSearch(query: string, signal?: AbortSignal): Promise<{ total: number; lessons: LessonHit[]; words: string }> {
    try {
      const res = this.#o.auth.signedIn
        ? await this.#o.hub.call(UPFORK_SERVER, "search_lessons", { query }, signal)
        : await this.#guestSearch(query, signal);
      const lessons = parseLessons(res.structured ?? safeJson(res.text));
      const total = Number((res.structured as { total?: unknown } | undefined)?.total ?? lessons.length) || 0;
      return { total, lessons, words: lessons.length === 0 ? "No lesson fits these words." : `${total} lesson${total === 1 ? "" : "s"} found.` };
    } catch (error) {
      if (error instanceof QuotaSpentError) {
        this.markSpent(error.quota);
        return { total: 0, lessons: [], words: "UpFork's knowledge quota is used up, so the search could not run. The lessons are free to read on upfork.dev in a browser." };
      }
      return { total: 0, lessons: [], words: `${(upforkCause(error)?.message ?? "UpFork could not be reached").replace(/\.$/, "")}. Try again later.` };
    }
  }

  /** Signed out: the guest search UpFork offers anyone (its MCP server without a token). */
  async #guestSearch(query: string, signal?: AbortSignal): Promise<{ ok: boolean; text: string; structured?: unknown }> {
    const res = await this.#o.http.request(`${this.#o.baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_lessons", arguments: { query } } }),
      ...(signal ? { signal } : {}),
    });
    const text = await res.text();
    const line = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "");
    const j = safeJson(line) as { result?: { structuredContent?: unknown; content?: { text?: string }[] } } | undefined;
    if (!j?.result) throw new UpForkError("http", `UpFork answered ${res.status} to the search.`, { status: res.status });
    return { ok: true, text: j.result.content?.[0]?.text ?? "", structured: j.result.structuredContent };
  }

  /** "Helped" / "Did not help", sent because the person chose to send it: `confirm_lesson` / `dispute_lesson`. */
  async sendRating(input: { lessonNumber: string; helped: boolean; versions: string; model: string; note?: string }): Promise<{ ok: boolean; words: string }> {
    if (!this.#o.auth.signedIn) return { ok: false, words: "Sign in to UpFork to send this. It is recorded in this session either way." };
    const args = input.helped
      ? { number: input.lessonNumber, versions: safeVersionSummary(input.versions), model: "Cairn desktop", ...(input.note ? { note: input.note } : {}) }
      : { number: input.lessonNumber, versions: safeVersionSummary(input.versions), model: "Cairn desktop", why: input.note?.trim() || "It did not hold in this project." };
    try {
      const res = await this.#o.hub.call(UPFORK_SERVER, input.helped ? "confirm_lesson" : "dispute_lesson", args);
      return res.ok ? { ok: true, words: input.helped ? `Sent to UpFork: ${input.lessonNumber} helped here.` : `Sent to UpFork: ${input.lessonNumber} did not help here.` } : { ok: false, words: `UpFork did not take it: ${res.text.slice(0, 300)}` };
    } catch (error) {
      return { ok: false, words: `${(upforkCause(error)?.message ?? "UpFork could not be reached").replace(/\.$/, "")}. Nothing was sent; try again later.` };
    }
  }
}

/** Lessons from a preflight or search answer, each checked; anything malformed is dropped, never guessed. */
export function parseLessons(value: unknown): LessonHit[] {
  const list = (value as { lessons?: unknown[] } | undefined)?.lessons ?? [];
  const out: LessonHit[] = [];
  for (const raw of list.slice(0, 20)) {
    if (!raw || typeof raw !== "object") continue;
    const l = raw as Record<string, unknown>;
    if (l["match"] === "partial") continue;
    const trust = TrustWord.safeParse(l["trust"] ?? "published");
    const hit = LessonHit.safeParse({
      number: String(l["number"] ?? ""),
      title: String(l["title"] ?? "").slice(0, 300),
      rule: String(l["rule"] ?? l["fix"] ?? "").slice(0, 600),
      trust: trust.success ? trust.data : "unverified",
      page: String(l["page"] ?? "").slice(0, 400),
      ...(typeof l["kind"] === "string" ? { kind: l["kind"].slice(0, 40) } : {}),
      ...(typeof l["packages"] === "string" ? { packages: l["packages"].slice(0, 600) } : {}),
    });
    if (hit.success) out.push(hit.data);
  }
  return out;
}

/** The project's `package.json` dependencies, as they are (preflight's input). Missing or unreadable: none. */
export function projectDependencies(folder: string | undefined): { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } {
  if (!folder) return {};
  try {
    const path = join(folder, "package.json");
    if (statSync(path).size > 1_000_000) return {};
    const pkg = JSON.parse(readFileSync(path, "utf8")) as { dependencies?: unknown; devDependencies?: unknown };
    const clean = (m: unknown): Record<string, string> | undefined => {
      if (!m || typeof m !== "object") return undefined;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(m as Record<string, unknown>).slice(0, 300)) if (typeof v === "string" && k.length <= 214) out[k] = v.slice(0, 100);
      return Object.keys(out).length > 0 ? out : undefined;
    };
    const dependencies = clean(pkg.dependencies);
    const devDependencies = clean(pkg.devDependencies);
    return { ...(dependencies ? { dependencies } : {}), ...(devDependencies ? { devDependencies } : {}) };
  } catch {
    return {};
  }
}

/** The task's first sentence, for preflight's `task` (UpFork reads a sentence). */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const m = /^(.{12,400}?[.!?])(\s|$)/.exec(flat);
  return (m?.[1] ?? flat).slice(0, 400);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
