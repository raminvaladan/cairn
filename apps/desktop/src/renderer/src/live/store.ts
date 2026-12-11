/**
 * The window's live data (P7): the session list, provider accounts, favourites, and one {@link Timeline} per opened
 * session, fed by the core through the preload bridge. Everything on screen is a projection of what the core sent;
 * the store holds nothing the log does not have, except which runs this window has seen accepted and not yet ended.
 *
 * A plain external store read with `useSyncExternalStore`: one version number, bumped once per stream batch (the batch
 * is already one per frame), so a fast stream costs one render per frame at most.
 */
import { useSyncExternalStore } from "react";
import type { AccountView, BrowserDownloadAsk, CheckKind, CheckSpec, EnvironmentView, ChecksView, ContextItemView, FileChange, FileDiff, Mode, OrchestraSetting, RunOutcome, SessionAction, SessionOp, SessionOpResult, SessionStreamBatch, SessionSummary, StoredEvent, UpForkAccount } from "@cairn/protocol";
import { Timeline } from "../lib/timeline";
import { bridge } from "../ui/presence";
import { AUTO, mineModels } from "../lib/models";

const DEFAULT_ASK_MINUTES = 30;

export interface ContextSnapshot {
  items: ContextItemView[];
  budget: number;
  fixedTokens: number;
  toolCount: number;
  /** The session's lastSeq when it was read. */
  atSeq: number;
}

type Listener = () => void;

/** Events that change what the sidebar shows: the list is read again (throttled) when one arrives. */
const LIST_EVENTS = new Set(["session.created", "turn.started", "turn.ended", "mode.changed", "model.switched", "proof.card", "queue.added", "queue.removed", "ask.opened", "ask.answered", "work.waiting", "assumption.made", "question.asked", "question.answered", "permission.asked", "permission.answered"]);

const LAST_MODEL_KEY = "cairn.last-model";

export class LiveStore {
  version = 0;
  ready = false;
  /** Plain words when the core could not be reached for the list. */
  error: string | undefined;
  sessions: SessionSummary[] = [];
  accounts: AccountView[] = [];
  accountsLoaded = false;
  upforkAccount: UpForkAccount | undefined;
  /** P11: every environment (names of variables only), read when the picker or the Environments page needs them. */
  environments: EnvironmentView[] = [];
  environmentsLoaded = false;
  favourites: string[] = [];
  readonly timelines = new Map<string, Timeline>();
  /** Runs accepted by the core and not yet ended, as this window saw them. */
  readonly running = new Set<string>();
  readonly outcomes = new Map<string, RunOutcome>();
  readonly #pendingTitles = new Map<string, { expectedTitle: string; cancelled: boolean }>();
  readonly contexts = new Map<string, ContextSnapshot>();
  readonly browserDownloads = new Map<string, BrowserDownloadAsk>();
  /** Sessions whose picker is on Auto (kept here, not in a component, so it survives the view being rebuilt). */
  /** A new session's choices before it starts: kept while its folder is picked (the view is rebuilt then). */
  draft: { model: string; mode: Mode } = { model: globalThis.localStorage?.getItem(LAST_MODEL_KEY) ?? "auto", mode: "manual" };

  readonly #listeners = new Set<Listener>();
  #listTimer: ReturnType<typeof setTimeout> | undefined;
  #contextTimers = new Map<string, ReturnType<typeof setTimeout>>();
  #unsubscribe: (() => void) | undefined;
  #seedDraftModel(): void {
    if (!this.ready || !this.accountsLoaded || this.error || globalThis.localStorage?.getItem(LAST_MODEL_KEY) !== null) return;
    const models = mineModels(this.accounts);
    const candidate = [...this.sessions].filter((s) => !s.parentSessionId).sort((a, b) => a.updatedAt < b.updatedAt ? 1 : -1).find((s) => s.selectedModelId === AUTO || models.some((m) => m.id === s.selectedModelId || m.ref === s.selectedModelId));
    if (candidate?.selectedModelId) this.setDraft({ model: candidate.selectedModelId === AUTO ? AUTO : models.find((m) => m.id === candidate.selectedModelId || m.ref === candidate.selectedModelId)!.ref });
  }

  subscribe = (listener: Listener): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #changed(): void {
    this.version++;
    for (const l of this.#listeners) l();
  }

  async init(): Promise<void> {
    const b = bridge();
    if (!b || this.#unsubscribe) return;
    const offStream = b.sessions.onStream((batch) => this.#onBatch(batch));
    const offDownloads = b.browser.onDownloadAsk((ask) => {
      this.browserDownloads.set(ask.id, ask);
      this.#changed();
    });
    this.#unsubscribe = () => { offStream(); offDownloads(); };
    await Promise.all([this.refreshList(), this.refreshAccounts(), this.#loadPrefs()]);
    this.ready = true;
    this.#seedDraftModel();
    this.#changed();
  }

  async op<K extends SessionOp["op"]>(op: Extract<SessionOp, { op: K }>): Promise<Extract<SessionOpResult, { op: K }>> {
    const b = bridge();
    if (!b) throw new Error("This page is not running inside Cairn.");
    const reply = await b.sessions.op(op);
    if (!reply.ok) throw new Error(reply.error);
    const result = reply.result;
    const profile = result.op === "upfork.account" || result.op === "upfork.profile" || result.op === "upfork.signout"
      ? result.account : result.op === "upfork.signin.poll" ? result.poll.account : undefined;
    if (profile) {
      this.upforkAccount = profile;
      this.#changed();
    }
    return result as Extract<SessionOpResult, { op: K }>;
  }

  async answerDownload(id: string, save: boolean): Promise<void> {
    if (!this.browserDownloads.delete(id)) return;
    this.#changed();
    const result = await bridge()?.browser.answerDownload(id, save);
    if (!result?.ok) throw new Error(result?.error ?? "The download request is no longer available.");
  }

  async refreshList(): Promise<void> {
    try {
      this.sessions = (await this.op({ op: "list" })).sessions;
      this.error = undefined;
      this.#seedDraftModel();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
    this.#changed();
  }

  async refreshEnvironments(): Promise<EnvironmentView[]> {
    this.environments = (await this.op({ op: "environments" })).environments;
    this.environmentsLoaded = true;
    this.#changed();
    return this.environments;
  }

  async refreshAccounts(): Promise<void> {
    const reply = await bridge()?.providers.list();
    if (reply?.ok) {
      this.accounts = reply.accounts;
      this.accountsLoaded = true;
      this.#seedDraftModel();
      this.#changed();
    }
  }

  async #loadPrefs(): Promise<void> {
    try {
      const p = await this.op({ op: "prefs" });
      this.favourites = p.favourites;
      this.learning = p.learning;
      this.notify = p.notify;
      this.orchestra = p.orchestra;
      this.contractWait = p.contractWait === true;
      this.checkerAlways = p.checkerAlways === true;
      this.checkerModel = p.checkerModel ?? "";
      this.backupModel = p.backupModel ?? "";
      this.autoReplaceModel = p.autoReplaceModel !== false;
      this.askDefaultMinutes = p.askDefaultMinutes ?? DEFAULT_ASK_MINUTES;
      this.askNoAssumptions = p.askNoAssumptions === true;
      this.askStopsWork = p.askStopsWork === true;
      if (p.autoArchiveDays !== undefined) this.autoArchiveDays = p.autoArchiveDays;
      if (p.largeCriteria !== undefined) this.largeCriteria = p.largeCriteria;
      if (p.largeWords !== undefined) this.largeWords = p.largeWords;
      if (p.largeFiles !== undefined) this.largeFiles = p.largeFiles;
      if (p.noProgressRounds !== undefined) this.noProgressRounds = p.noProgressRounds;
    } catch {
      /* the core is not up yet: none */
    }
  }

  // ─── P8 ───

  /** Learning mode (principle 8) and the work-ended notification (principle 6): the person's switches. */
  // On by default (Ramin, 2026-11-13, D-P13-06); the core's prefs replace it when they are read.
  learning = true;
  notify = true;
  /** P14: before a task that could be split: always ask (the default), automatic, or never. */
  orchestra: OrchestraSetting = "ask";
  /** SP2: the person's own rule: wait for their confirmation of every task's acceptance criteria (stricter only). */
  contractWait = false;
  /** SP2 (22.3): a separate checker for every task with criteria, not only a large one (stricter only). */
  checkerAlways = false;
  checkerModel = "";
  backupModel = "";
  autoReplaceModel = true;
  /** Q1 (item 32.5): minutes before a card that can be undone goes on with its recommended answer (0: never). */
  askDefaultMinutes = DEFAULT_ASK_MINUTES;
  /** Q1 (item 20, only stricter): never an assumption card; every question stops the work. */
  askNoAssumptions = false;
  askStopsWork = false;
  /** ST1 (item 31.2): days untouched before Cairn archives a session (0: never). */
  autoArchiveDays = 30;
  /** ST1 (SP2's numbers, item 20): a task is large from this many criteria, words or changed files (only ever lower). */
  largeCriteria = 4;
  largeWords = 80;
  largeFiles = 5;
  /** P13 (D-P13-05): the checks loop stops after the same failure this many rounds in a row. */
  noProgressRounds = 3;
  /** Each folder's checks (detected, confirmed), read when a session or a home page in it is shown. */
  readonly checks = new Map<string, ChecksView>();

  async setPrefs(patch: { learning?: boolean; notify?: boolean; orchestra?: OrchestraSetting; contractWait?: boolean; checkerAlways?: boolean; checkerModel?: string | null; backupModel?: string | null; autoReplaceModel?: boolean; askDefaultMinutes?: number; askNoAssumptions?: boolean; askStopsWork?: boolean; autoArchiveDays?: number; largeCriteria?: number; largeWords?: number; largeFiles?: number; noProgressRounds?: number }): Promise<void> {
    if (patch.autoArchiveDays !== undefined) this.autoArchiveDays = patch.autoArchiveDays;
    if (patch.largeCriteria !== undefined) this.largeCriteria = patch.largeCriteria;
    if (patch.largeWords !== undefined) this.largeWords = patch.largeWords;
    if (patch.largeFiles !== undefined) this.largeFiles = patch.largeFiles;
    if (patch.noProgressRounds !== undefined) this.noProgressRounds = patch.noProgressRounds;
    if (patch.askDefaultMinutes !== undefined) this.askDefaultMinutes = patch.askDefaultMinutes;
    if (patch.askNoAssumptions !== undefined) this.askNoAssumptions = patch.askNoAssumptions;
    if (patch.askStopsWork !== undefined) this.askStopsWork = patch.askStopsWork;
    if (patch.checkerAlways !== undefined) this.checkerAlways = patch.checkerAlways;
    if (patch.orchestra !== undefined) this.orchestra = patch.orchestra;
    if (patch.contractWait !== undefined) this.contractWait = patch.contractWait;
    if (patch.learning !== undefined) this.learning = patch.learning;
    if (patch.notify !== undefined) this.notify = patch.notify;
    this.#changed();
    await this.op({ op: "prefs.set", ...patch });
    if (patch.checkerModel !== undefined) this.checkerModel = patch.checkerModel ?? "";
    if (patch.backupModel !== undefined) this.backupModel = patch.backupModel ?? "";
    if (patch.autoReplaceModel !== undefined) this.autoReplaceModel = patch.autoReplaceModel;
    this.#changed();
  }

  /** ST1 (item 31): archive or restore a session; delete one for ever. The list is read again after either. */
  async archive(sessionId: string, archived: boolean): Promise<void> {
    await this.op({ op: "archive", sessionId, archived });
    await this.refreshList();
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.op({ op: "delete", sessionId });
    this.timelines.delete(sessionId);
    await this.refreshList();
  }

  /** ST1 (item 30): the prefs read again (after a settings file was imported). */
  async reloadPrefs(): Promise<void> {
    await this.#loadPrefs();
    this.#changed();
  }

  /** SP2: the person marks a confirmed check timing-sensitive (or takes the mark off). */
  async markCheck(folder: string, kind: CheckKind, timingSensitive: boolean): Promise<void> {
    const c = (await this.op({ op: "checks.mark", folder, kind, timingSensitive })).checks;
    this.checks.set(folder, c);
    this.#changed();
  }

  async answerTiming(folder: string, kind: CheckKind, command: string, accept: boolean): Promise<void> {
    const c = (await this.op({ op: "checks.timing.answer", folder, kind, command, accept })).checks;
    this.checks.set(folder, c);
    this.#changed();
  }

  async loadChecks(folder: string): Promise<ChecksView> {
    const c = (await this.op({ op: "checks", folder })).checks;
    this.checks.set(folder, c);
    this.#changed();
    return c;
  }

  async confirmChecks(folder: string, checks: CheckSpec[]): Promise<ChecksView> {
    const c = (await this.op({ op: "checks.confirm", folder, checks })).checks;
    this.checks.set(folder, c);
    this.#changed();
    return c;
  }

  async changes(sessionId: string): Promise<FileChange[]> {
    return (await this.op({ op: "changes", sessionId })).files;
  }

  async setFavourites(favourites: string[]): Promise<void> {
    this.favourites = favourites;
    this.#changed();
    await this.op({ op: "prefs.set", favourites });
    this.#changed();
  }

  /** Reads a session's whole log once, then keeps its timeline current from the stream. */
  async open(sessionId: string, force = false): Promise<Timeline> {
    const have = this.timelines.get(sessionId);
    if (have && !force && !have.gap) return have;
    const { events } = await this.op({ op: "read", sessionId });
    const timeline = Timeline.from(events as unknown as StoredEvent[]);
    this.timelines.set(sessionId, timeline);
    this.#changed();
    void this.refreshContext(sessionId);
    return timeline;
  }

  /** Starts an action; resolves with the session id once the core accepted it (events follow on the stream). */
  async run(action: SessionAction, options?: { suggestTitle?: boolean }): Promise<string> {
    const b = bridge();
    if (!b) throw new Error("This page is not running inside Cairn.");
    const reply = await b.sessions.run(action);
    if (!reply.ok) throw new Error(reply.error);
    this.running.add(reply.sessionId);
    this.outcomes.delete(reply.sessionId);
    if (action.action === "start" && options?.suggestTitle) this.#pendingTitles.set(reply.sessionId, { expectedTitle: action.title, cancelled: false });
    this.#changed();
    if (action.action === "start") {
      void this.refreshList();
      await this.open(reply.sessionId);
    }
    return reply.sessionId;
  }

  setDraft(patch: Partial<LiveStore["draft"]>): void {
    if (patch.model !== undefined) globalThis.localStorage?.setItem(LAST_MODEL_KEY, patch.model);
    this.draft = { ...this.draft, ...patch };
    this.#changed();
  }

  async cancel(sessionId: string): Promise<void> {
    const pendingTitle = this.#pendingTitles.get(sessionId);
    if (pendingTitle) pendingTitle.cancelled = true;
    const reply = await bridge()?.sessions.cancel(sessionId);
    if (reply && !reply.ok) throw new Error(reply.error);
  }

  async setMode(sessionId: string, mode: Mode): Promise<void> {
    await this.op({ op: "mode", sessionId, mode });
    void this.refreshList();
  }

  async refreshContext(sessionId: string): Promise<void> {
    try {
      const r = await this.op({ op: "context", sessionId });
      this.contexts.set(sessionId, { items: r.items, budget: r.budget, fixedTokens: r.fixedTokens, toolCount: r.toolCount, atSeq: this.timelines.get(sessionId)?.lastSeq ?? -1 });
      this.#changed();
    } catch {
      /* the model may be gone (key removed): the meter shows nothing rather than a wrong number */
    }
  }

  async diff(sessionId: string, callId: string): Promise<FileDiff[]> {
    return (await this.op({ op: "diff", sessionId, callId })).files;
  }

  async output(sessionId: string, callId: string): Promise<string> {
    return (await this.op({ op: "output", sessionId, callId })).text;
  }

  /** Whether a run of this session is live (seen accepted here, or reported running by the core's list). */
  isRunning(sessionId: string): boolean {
    if (this.running.has(sessionId)) return true;
    const s = this.sessions.find((x) => x.id === sessionId);
    return s?.state === "running" || s?.state === "waiting";
  }

  #onBatch(batch: SessionStreamBatch): void {
    const bySession = new Map<string, StoredEvent[]>();
    let listChanged = false;
    for (const raw of batch.events) {
      const e = raw as unknown as StoredEvent;
      const list = bySession.get(e.sessionId) ?? [];
      list.push(e);
      bySession.set(e.sessionId, list);
      if (LIST_EVENTS.has(e.type)) listChanged = true;
    }
    for (const [sessionId, events] of bySession) {
      const timeline = this.timelines.get(sessionId);
      if (!timeline) continue;
      timeline.applyAll(events);
      // An event arrived out of order (the read and the stream overlapped): read the log again.
      if (timeline.gap) void this.open(sessionId, true);
      if (events.some((e) => e.type === "tool.result" || e.type === "message.model.completed" || e.type.startsWith("context."))) this.#contextSoon(sessionId);
    }
    for (const { sessionId, outcome } of batch.outcomes) {
      this.running.delete(sessionId);
      this.outcomes.set(sessionId, outcome);
      const pendingTitle = this.#pendingTitles.get(sessionId);
      if (pendingTitle) {
        // `needs_user` is a pause, not the end of the run. Keep the title
        // pending until a terminal outcome arrives.
        if (outcome.status !== "needs_user") this.#pendingTitles.delete(sessionId);
        // `not_verified` is a proof verdict, not a RunOutcome status: a normal
        // successful turn still has status `done` and should receive a title.
        if (!pendingTitle.cancelled && outcome.status === "done") {
          void this.op({ op: "session.suggest-title", sessionId, expectedTitle: pendingTitle.expectedTitle }).then((result) => {
            if (result.op === "session.suggest-title") void this.refreshList();
          }).catch(() => { void this.refreshList(); });
        }
      }
      listChanged = true;
      this.#contextSoon(sessionId);
    }
    if (listChanged) this.#listSoon();
    this.#changed();
  }

  #listSoon(): void {
    if (this.#listTimer) return;
    this.#listTimer = setTimeout(() => {
      this.#listTimer = undefined;
      void this.refreshList();
    }, 150);
  }

  #contextSoon(sessionId: string): void {
    if (this.#contextTimers.has(sessionId)) return;
    this.#contextTimers.set(
      sessionId,
      setTimeout(() => {
        this.#contextTimers.delete(sessionId);
        void this.refreshContext(sessionId);
      }, 400),
    );
  }
}

export const live = new LiveStore();

/** Re-renders on every store change and returns the store (read what you need from it). */
export function useLive(): LiveStore {
  useSyncExternalStore(live.subscribe, () => live.version);
  return live;
}
