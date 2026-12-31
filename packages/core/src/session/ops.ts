/**
 * The window's session operations (P7): everything it reads or changes about a session besides running a turn. Each is
 * a function of the log, the repositories and the agent, so the window never holds state the log does not have.
 *
 * Pins of the sidebar and the model picker's favourites are settings (`sidebar.pinned`, `models.favourites`), not
 * events: they are about the person's screen, not about the session's work (D-P7-03).
 */
import type { OpenedDatabase } from "@cairn/db";
import { SettingsService } from "@cairn/db";
import { isSarvamGlm, sarvamPolicy } from "@cairn/providers";
import { ArchitectureRecord, CheckKind, Mode, type HomeView, type SessionOp, type SessionOpResult, type SessionState, type SessionSummary } from "@cairn/protocol";
import { ASK_DEFAULT_KEY, ASK_NO_ASSUME_KEY, ASK_STOPS_KEY, DEFAULT_NO_PROGRESS_ROUNDS, KEEP_AWAKE_KEY, LEARNING_KEY, NO_PROGRESS_KEY, NOTIFY_KEY, type Agent } from "./agent.js";
import { DEFAULT_ASK_MINUTES } from "./ask.js";
import { AUTO_REPLACE_KEY, BACKUP_MODEL_KEY, CHECKER_MODEL_KEY } from "./model-policy.js";
import { ORCHESTRA_KEY } from "./orchestra.js";
import { CHECKER_KEY, CONTRACT_WAIT_KEY, LARGE_KEYS, largeLimits } from "./contract.js";
import { AUTO_ARCHIVE_KEY, autoArchive, autoArchiveDays, cairnNow, deleteSession } from "./archive.js";
import { exportSettings, importSettings } from "../settings/transfer.js";
import { answerTiming, checksView, confirmChecks, markCheck } from "../checks/store.js";
import { forgetGreen } from "../checks/green.js";
import { gitBranch } from "../checks/git.js";

export const PINNED_KEY = "sidebar.pinned";
export const FAVOURITES_KEY = "models.favourites";

function modelChoicePrefs(settings: SettingsService): { backupModel?: string; checkerModel?: string } {
  const backupModel = settings.get(BACKUP_MODEL_KEY);
  const checkerModel = settings.get(CHECKER_MODEL_KEY);
  return { ...(typeof backupModel === "string" ? { backupModel } : {}), ...(typeof checkerModel === "string" ? { checkerModel } : {}) };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

/** Where a session stands, from its last turn events and whether a run is live (cheap: an indexed query per session). */
export function sessionState(opened: OpenedDatabase, sessionId: string, running: boolean, waiting: boolean): SessionState {
  if (running) return waiting ? "waiting" : "running";
  const last = opened.db.get<{ type: string; payload: string }>(
    "SELECT type, payload FROM events WHERE session_id = ? AND type IN ('turn.started', 'turn.ended') ORDER BY seq DESC LIMIT 1",
    sessionId,
  );
  if (!last) return "new";
  if (last.type === "turn.started") return "interrupted";
  const reason = (JSON.parse(last.payload) as { reason?: string }).reason;
  return reason === "stop" ? "done" : reason === "cancelled" ? "cancelled" : reason === "error" || reason === "checks_failed" ? "failed" : "stopped";
}

export function listSessions(opened: OpenedDatabase, agent: Agent): SessionSummary[] {
  const { repos, db } = opened;
  const pinned = new Set(stringList(new SettingsService(db).get(PINNED_KEY)));
  const envNames = new Map(repos.environments.list().map((e) => [e.id, e.name]));
  const out: SessionSummary[] = [];
  for (const s of repos.sessions.list()) {
    const created = db.get<{ payload: string }>("SELECT payload FROM events WHERE session_id = ? AND seq = 0", s.id);
    const createdPayload = created ? (JSON.parse(created.payload) as { folders?: unknown; worktrees?: { source?: unknown; path?: unknown; branch?: unknown }[]; modelId?: unknown; autoModel?: unknown }) : {};
    const folders = stringList(createdPayload.folders);
    // P11: the person's own folder behind each worktree, and its branch.
    const wts = Array.isArray(createdPayload.worktrees) ? createdPayload.worktrees : [];
    const sources = folders.map((p) => String(wts.find((w) => w.path === p)?.source ?? p));
    const branches = wts.length > 0 ? folders.map((p) => String(wts.find((w) => w.path === p)?.branch ?? "")) : undefined;
    const modeRow = db.get<{ payload: string }>("SELECT payload FROM events WHERE session_id = ? AND type = 'mode.changed' ORDER BY seq DESC LIMIT 1", s.id);
    const modeParsed = Mode.safeParse(modeRow ? (JSON.parse(modeRow.payload) as { to?: unknown }).to : s.mode);
    const modelRow = db.get<{ payload: string }>("SELECT payload FROM events WHERE session_id = ? AND type = 'model.switched' ORDER BY seq DESC LIMIT 1", s.id);
    const modelPayload = modelRow ? JSON.parse(modelRow.payload) as { to?: unknown; by?: unknown } : undefined;
    const modelId = typeof modelPayload?.to === "string" ? modelPayload.to : s.modelId;
    const selectedRow = modelPayload?.by === "fallback"
      ? db.get<{ payload: string }>("SELECT payload FROM events WHERE session_id = ? AND type = 'model.switched' AND json_extract(payload, '$.by') IN ('user', 'auto') ORDER BY seq DESC LIMIT 1", s.id)
      : modelRow;
    const selectedPayload = selectedRow ? JSON.parse(selectedRow.payload) as { to?: unknown; by?: unknown } : undefined;
    const selectedModelId = selectedPayload?.by === "auto" ? "auto"
      : selectedPayload?.by === "user" && typeof selectedPayload.to === "string" ? selectedPayload.to
      : createdPayload.autoModel === true ? "auto"
      : typeof createdPayload.modelId === "string" ? createdPayload.modelId : s.modelId;
    const lastSeq = opened.events.lastSeq(s.id);
    const lastTs = db.get<{ ts: string }>("SELECT ts FROM events WHERE session_id = ? ORDER BY seq DESC LIMIT 1", s.id)?.ts;
    const running = agent.isRunning(s.id);
    out.push({
      id: s.id,
      title: s.title,
      environmentId: s.environmentId,
      environmentName: (s.environmentId && envNames.get(s.environmentId)) || "This computer",
      folders,
      ...(wts.length > 0 ? { sources, branches } : {}),
      mode: modeParsed.success ? modeParsed.data : "manual",
      modelId,
      selectedModelId,
      createdAt: s.createdAt,
      updatedAt: lastTs ?? s.updatedAt,
      lastSeq,
      state: sessionState(opened, s.id, running, running && agent.isWaiting(s.id)),
      pinned: pinned.has(s.id),
      ...boardFacts(opened, s.id),
      ...(s.parentSessionId ? { parentSessionId: s.parentSessionId } : {}),
      ...(s.archivedAt ? { archived: { at: s.archivedAt, by: s.archivedBy ?? "person" } } : {}),
    });
  }
  return out;
}

/** ST1: the settings this phase gathered into the prefs (each as the code that uses it reads it). */
function prefsST1(settings: SettingsService): { autoArchiveDays: number; largeCriteria: number; largeWords: number; largeFiles: number; noProgressRounds: number } {
  const get = (k: string): unknown => settings.get(k);
  const large = largeLimits(get);
  const rounds = get(NO_PROGRESS_KEY);
  return {
    autoArchiveDays: autoArchiveDays(get),
    largeCriteria: large.criteria,
    largeWords: large.words,
    largeFiles: large.files,
    noProgressRounds: typeof rounds === "number" ? Math.min(20, Math.max(2, Math.round(rounds))) : DEFAULT_NO_PROGRESS_ROUNDS,
  };
}

/** The stored minutes before a card's default, or Cairn's default when the value is absent or invalid. */
function askMinutes(stored: unknown): number {
  return typeof stored === "number" && Number.isInteger(stored) && stored >= 0 && stored <= 1440 ? stored : DEFAULT_ASK_MINUTES;
}

/** What the overnight board shows of a session (P8): its queue, its last proof card's verdict, its last turn's length. */
function boardFacts(opened: OpenedDatabase, sessionId: string): Pick<SessionSummary, "queued" | "verdict" | "lastTurnMs" | "asking"> {
  const { db } = opened;
  const added = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND type = 'queue.added'", sessionId)?.n ?? 0;
  const removed = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND type = 'queue.removed'", sessionId)?.n ?? 0;
  const card = db.get<{ payload: string }>("SELECT payload FROM events WHERE session_id = ? AND type = 'proof.card' ORDER BY seq DESC LIMIT 1", sessionId);
  const verdict = card ? (JSON.parse(card.payload) as { verdict?: unknown }).verdict : undefined;
  const ended = db.get<{ ts: string; turn_id: string | null }>("SELECT ts, turn_id FROM events WHERE session_id = ? AND type = 'turn.ended' ORDER BY seq DESC LIMIT 1", sessionId);
  const began = ended?.turn_id ? db.get<{ ts: string }>("SELECT ts FROM events WHERE session_id = ? AND type = 'turn.started' AND turn_id = ? LIMIT 1", sessionId, ended.turn_id) : undefined;
  const out: Pick<SessionSummary, "queued" | "verdict" | "lastTurnMs" | "asking"> = {};
  if (added - removed > 0) out.queued = added - removed;
  const asked = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND type = 'ask.opened'", sessionId)?.n ?? 0;
  const answered = asked > 0 ? (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND type = 'ask.answered'", sessionId)?.n ?? 0) : 0;
  if (asked - answered > 0) out.asking = asked - answered;
  if (verdict === "done" || verdict === "failed" || verdict === "not_verified") out.verdict = verdict;
  if (ended && began) out.lastTurnMs = Math.max(0, Date.parse(ended.ts) - Date.parse(began.ts));
  return out;
}

/** A project's home page (brief §6.2, P8): its checks, its branch, and the latest result of each check across its sessions. */
export function homeView(opened: OpenedDatabase, environmentId: string): HomeView {
  const { repos, db } = opened;
  const env = repos.environments.get(environmentId);
  if (!env) throw new Error("No such environment: it is not in Cairn's records (it may have been removed). Cairn did nothing. Pick another environment.");
  const folders = repos.environments.folders(environmentId).map((f) => f.path);
  const lastResults: HomeView["lastResults"] = [];
  const seen = new Set<string>();
  // Newest first across the environment's sessions: the first result of each kind is its latest.
  const rows = db.all<{ session_id: string; payload: string; ts: string; type: string; seq: number }>(
    "SELECT e.session_id, e.payload, e.ts, e.type, e.seq FROM events e JOIN sessions s ON s.id = e.session_id WHERE s.environment_id = ? AND e.type IN ('check.started', 'check.result') ORDER BY e.ts DESC, e.seq DESC",
    environmentId,
  );
  const kindOf = new Map<string, string>();
  // SP2: a run of the acceptance criteria's named tests is not the project's test check.
  for (const r of rows) if (r.type === "check.started") { const p = JSON.parse(r.payload) as { checkId: string; kind: string; scope?: string }; if (p.scope !== "criteria") kindOf.set(p.checkId, p.kind); }
  for (const r of rows) {
    if (r.type !== "check.result") continue;
    const p = JSON.parse(r.payload) as { checkId: string; ok: boolean; stopped?: string; counts: { passed: number; failed: number; skipped: number }; unit?: string; countsFound?: boolean };
    const kind = CheckKind.safeParse(kindOf.get(p.checkId));
    if (!kind.success || seen.has(kind.data)) continue;
    seen.add(kind.data);
    lastResults.push({ kind: kind.data, ok: p.ok, stopped: p.stopped !== undefined, at: r.ts, sessionId: r.session_id, ...p.counts, ...(p.unit ? { unit: p.unit } : {}), countsFound: p.countsFound ?? true });
  }
  // P13: the architecture decision recorded for this environment (or the person's skip), for the home page.
  const record = ArchitectureRecord.safeParse(new SettingsService(db).get(`architecture.${environmentId}`));
  return { environmentId, name: env.name, folders, branch: folders[0] ? gitBranch(folders[0]) : null, checks: checksView(opened, environmentId, folders[0] ?? ""), lastResults, architecture: record.success ? record.data : null };
}

/** Runs one window operation. Throws with plain words when it cannot be done; the server sends them back. */
export function runSessionOp(opened: OpenedDatabase, agent: Agent, op: SessionOp, now: () => number = cairnNow): SessionOpResult {
  const settings = new SettingsService(opened.db);
  switch (op.op) {
    case "list":
      // ST1 (item 31.2): the automatic archive runs as the list is read (one query per session, as the list does).
      autoArchive(opened, agent, now());
      return { op: "list", sessions: listSessions(opened, agent) };
    case "archive":
      if (!opened.repos.sessions.get(op.sessionId)) throw new Error("No such session: it is not in Cairn's records (it may have been deleted). Cairn did nothing.");
      if (op.archived) opened.repos.sessions.archive(op.sessionId, "person");
      else opened.repos.sessions.restore(op.sessionId);
      return { op: "archive", archived: op.archived };
    case "delete":
      deleteSession(opened, agent, op.sessionId);
      return { op: "delete" };
    case "model.reasoning": {
      const row = opened.repos.providers.getModel(op.modelId);
      if (!row?.enabled) throw new Error("Choose an enabled model to save its reasoning preference.");
      const account = opened.repos.providers.getAccount(row.providerAccountId);
      const policy = account?.format === "openai" ? sarvamPolicy(account.baseUrl ?? "", row.modelKey) : undefined;
      if (policy?.chat === false) throw new Error("Choose a Sarvam chat model.");
      if (op.choice !== "default" && policy?.thinking === "none") throw new Error("This model only supports Auto.");
      if (op.choice === "medium" && policy?.noMedium) {
        const name = isSarvamGlm(account?.baseUrl ?? "", row.modelKey) ? "Sarvam GLM" : "Gemma 4";
        throw new Error(`${name} supports Auto, Low and High in Cairn.`);
      }
      settings.set(`reasoning.${row.id}`, op.choice);
      return { op: op.op };
    }
    case "settings.export":
      return { op: "settings.export", file: exportSettings(opened) };
    case "settings.import":
      return { op: "settings.import", ...importSettings(opened, op.file) };
    case "read":
      if (!opened.repos.sessions.get(op.sessionId)) throw new Error("No such session: it is not in Cairn's records (it may have been deleted). Cairn did nothing. Open another session from the sidebar.");
      return { op: "read", events: agent.reconcileDesktopShutdown(op.sessionId, opened.events.read(op.sessionId)) };
    case "mode":
      return { op: "mode", events: agent.setMode(op.sessionId, op.mode) };
    case "model":
      return { op: "model", events: agent.switchModel(op.sessionId, op.model, op.by, op.reason) };
    case "rewind": {
      const { events, result } = agent.rewind(op.sessionId, op.toSeq);
      return { op: "rewind", events, restored: result.restored.map((r) => r.path), deleted: result.deleted, skipped: result.skipped.map((s) => ({ path: s.path, reason: s.reason.slice(0, 500) })) };
    }
    case "context":
      return { op: "context", ...agent.contextView(op.sessionId) };
    case "touch":
      return { op: "touch", events: agent.touchItem(op.sessionId, op.itemId, op.action, "user") };
    case "output":
      return { op: "output", ...agent.output(op.sessionId, op.callId) };
    case "media":
      return { op: "media", data: agent.media(op.sessionId, op.hash) };
    case "image":
      return { op: "image", png: agent.image(op.sessionId, op.hash) };
    case "attachment.image":
      return { op: "attachment.image", preview: agent.attachmentImage(op.sessionId, op.seq, op.index) };
    case "diff":
      return { op: "diff", files: agent.diff(op.sessionId, op.callId) };
    case "pin": {
      if (!opened.repos.sessions.get(op.sessionId)) throw new Error("No such session: it is not in Cairn's records (it may have been deleted). Cairn did nothing. Open another session from the sidebar.");
      const now = stringList(settings.get(PINNED_KEY)).filter((id) => id !== op.sessionId);
      settings.set(PINNED_KEY, op.pinned ? [op.sessionId, ...now] : now);
      return { op: "pin" };
    }
    case "rename":
      if (!opened.repos.sessions.get(op.sessionId)) throw new Error("No such session: it is not in Cairn's records (it may have been deleted). Cairn did nothing. Open another session from the sidebar.");
      opened.repos.sessions.rename(op.sessionId, op.title);
      return { op: "rename" };
    case "prefs":
      return { op: "prefs", favourites: stringList(settings.get(FAVOURITES_KEY)), learning: settings.get(LEARNING_KEY) !== false, notify: settings.get(NOTIFY_KEY) !== false, orchestra: agent.orchestraSetting(), keepAwake: settings.get(KEEP_AWAKE_KEY) === true, contractWait: settings.get(CONTRACT_WAIT_KEY) === "always", checkerAlways: settings.get(CHECKER_KEY) === "always", askDefaultMinutes: askMinutes(settings.get(ASK_DEFAULT_KEY)), askNoAssumptions: settings.get(ASK_NO_ASSUME_KEY) === true, askStopsWork: settings.get(ASK_STOPS_KEY) === true, ...prefsST1(settings), autoReplaceModel: settings.get(AUTO_REPLACE_KEY) !== false, ...modelChoicePrefs(settings) };
    case "prefs.set":
      if (op.autoReplaceModel !== undefined) settings.set(AUTO_REPLACE_KEY, op.autoReplaceModel);
      if (op.backupModel !== undefined) settings.set(BACKUP_MODEL_KEY, op.backupModel);
      if (op.checkerModel !== undefined) settings.set(CHECKER_MODEL_KEY, op.checkerModel);
      if (op.favourites) settings.set(FAVOURITES_KEY, [...new Set(op.favourites)]);
      if (op.learning !== undefined) settings.set(LEARNING_KEY, op.learning);
      if (op.notify !== undefined) settings.set(NOTIFY_KEY, op.notify);
      if (op.orchestra !== undefined) settings.set(ORCHESTRA_KEY, op.orchestra);
      if (op.keepAwake !== undefined) settings.set(KEEP_AWAKE_KEY, op.keepAwake);
      // SP2 (item 20): the person's own rule may only add waits; off returns to Cairn's rule, never to fewer than it.
      if (op.contractWait !== undefined) settings.set(CONTRACT_WAIT_KEY, op.contractWait ? "always" : "auto");
      // SP2 (22.3, item 20): the person's rule may only add checks; off returns to Cairn's rule (large tasks).
      if (op.checkerAlways !== undefined) settings.set(CHECKER_KEY, op.checkerAlways ? "always" : "large");
      // Q1 (item 32.5): the minutes before a card that can be undone goes on with its default; 0 turns it off.
      if (op.askDefaultMinutes !== undefined) settings.set(ASK_DEFAULT_KEY, op.askDefaultMinutes);
      // Q1 (item 20): only stricter: never an assumption card; every question stops the work.
      if (op.askNoAssumptions !== undefined) settings.set(ASK_NO_ASSUME_KEY, op.askNoAssumptions);
      if (op.askStopsWork !== undefined) settings.set(ASK_STOPS_KEY, op.askStopsWork);
      // ST1: the schema keeps each within its bounds (the three numbers never above SP2's: item 20).
      if (op.autoArchiveDays !== undefined) settings.set(AUTO_ARCHIVE_KEY, op.autoArchiveDays);
      if (op.largeCriteria !== undefined) settings.set(LARGE_KEYS.criteria, op.largeCriteria);
      if (op.largeWords !== undefined) settings.set(LARGE_KEYS.words, op.largeWords);
      if (op.largeFiles !== undefined) settings.set(LARGE_KEYS.files, op.largeFiles);
      if (op.noProgressRounds !== undefined) settings.set(NO_PROGRESS_KEY, op.noProgressRounds);
      return { op: "prefs.set" };
    case "orchestra.revoke":
      return { op: "orchestra.revoke", events: agent.revokeStanding(op.sessionId) };
    case "changes":
      return { op: "changes", files: agent.changes(op.sessionId) };
    case "revert":
      return { op: "revert", events: agent.revert(op.sessionId, op.path, op.hunk, op.expectHash) };
    case "comment":
      return { op: "comment", events: agent.comment(op.sessionId, op.path, op.line, op.side, op.text) };
    case "checks": {
      const env = agent.environmentForFolder(op.folder, false);
      return { op: "checks", checks: checksView(opened, env?.id ?? null, op.folder) };
    }
    case "checks.confirm": {
      const env = agent.environmentForFolder(op.folder, true)!;
      confirmChecks(opened, env.id, op.checks);
      return { op: "checks.confirm", checks: checksView(opened, env.id, op.folder) };
    }
    case "checks.timing.answer": {
      const env = agent.environmentForFolder(op.folder, false);
      if (!env) throw new Error("This folder has no confirmed checks yet.");
      answerTiming(opened, env.id, op, op.accept);
      return { op: "checks.timing.answer", checks: checksView(opened, env.id, op.folder) };
    }
    case "checks.mark": {
      const env = agent.environmentForFolder(op.folder, false);
      if (!env) throw new Error("This folder has no confirmed checks yet. Cairn did nothing.");
      markCheck(opened, env.id, op.kind, op.timingSensitive);
      return { op: "checks.mark", checks: checksView(opened, env.id, op.folder) };
    }
    case "checks.hold":
      return { op: "checks.hold", answered: agent.answerHold(op.sessionId, op.choice) };
    case "checks.forgetGreen": {
      const env = agent.environmentForFolder(op.folder, false);
      return { op: "checks.forgetGreen", forgotten: env ? forgetGreen(opened, env.id) : 0 };
    }
    case "done":
      return { op: "done", events: agent.setDone(op.sessionId, op.kinds) };
    case "criteria":
      return { op: "criteria", events: agent.setCriteria(op.sessionId, op.criteria, op.confirm) };
    case "queue.add":
      return { op: "queue.add", events: agent.queueAdd(op.sessionId, op.text, op.when) };
    case "queue.remove":
      return { op: "queue.remove", events: agent.queueRemove(op.sessionId, op.queueId) };
    case "desktop.shutdown.cancel":
      return { op: "desktop.shutdown.cancel", cancelled: agent.cancelDesktopShutdown(op.sessionId) };
    case "queue.change":
      return { op: "queue.change", events: agent.queueChange(op.sessionId, op.queueId, { text: op.text, when: op.when, index: op.index }) };
    case "ask.answer":
      return { op: "ask.answer", events: agent.answerAsk(op.sessionId, op.askId, op.answers, op.remember) };
    case "assumption.change":
      return { op: "assumption.change", events: agent.changeAssumption(op.sessionId, op.assumptionId, op.to) };
    case "decisions":
      return { op: "decisions", decisions: agent.decisions() };
    case "home":
      return { op: "home", home: homeView(opened, op.environmentId), sessions: listSessions(opened, agent).filter((s) => s.environmentId === op.environmentId) };
    case "environments":
    case "environment.save":
    case "project.create":
    case "environment.reveal":
    case "environment.removal":
    case "environment.remove":
    case "folder.probe":
    case "worktree.remove":
      // Async (they run git and read secure storage): the core server answers these before this function (P11).
      throw new Error("That environment request was not handled: this version of the core does not know it (a fault in Cairn). Cairn did nothing. Restart Cairn; if it happens again, tell UpFork.");
    default:
      // Git and GitHub (P12), skills and the architecture gate (P13) are answered by the core server before this function.
      throw new Error("That request was not handled: this version of the core does not know it (a fault in Cairn). Cairn did nothing. Restart Cairn; if it happens again, tell UpFork.");
  }
}
