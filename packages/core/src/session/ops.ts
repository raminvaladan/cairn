/**
 * The window's session operations (P7): everything it reads or changes about a session besides running a turn. Each is
 * a function of the log, the repositories and the agent, so the window never holds state the log does not have.
 *
 * Pins of the sidebar and the model picker's favourites are settings (`sidebar.pinned`, `models.favourites`), not
 * events: they are about the person's screen, not about the session's work (D-P7-03).
 */
import type { OpenedDatabase } from "@cairn/db";
import { SettingsService } from "@cairn/db";
import { Mode, type SessionOp, type SessionOpResult, type SessionState, type SessionSummary } from "@cairn/protocol";
import type { Agent } from "./agent.js";

export const PINNED_KEY = "sidebar.pinned";
export const FAVOURITES_KEY = "models.favourites";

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
  return reason === "stop" ? "done" : reason === "cancelled" ? "cancelled" : reason === "error" ? "failed" : "stopped";
}

export function listSessions(opened: OpenedDatabase, agent: Agent): SessionSummary[] {
  const { repos, db } = opened;
  const pinned = new Set(stringList(new SettingsService(db).get(PINNED_KEY)));
  const envNames = new Map(repos.environments.list().map((e) => [e.id, e.name]));
  const out: SessionSummary[] = [];
  for (const s of repos.sessions.list()) {
    const created = db.get<{ payload: string }>("SELECT payload FROM events WHERE session_id = ? AND seq = 0", s.id);
    const folders = created ? stringList((JSON.parse(created.payload) as { folders?: unknown }).folders) : [];
    const modeRow = db.get<{ payload: string }>("SELECT payload FROM events WHERE session_id = ? AND type = 'mode.changed' ORDER BY seq DESC LIMIT 1", s.id);
    const modeParsed = Mode.safeParse(modeRow ? (JSON.parse(modeRow.payload) as { to?: unknown }).to : s.mode);
    const modelRow = db.get<{ payload: string }>("SELECT payload FROM events WHERE session_id = ? AND type = 'model.switched' ORDER BY seq DESC LIMIT 1", s.id);
    const modelId = modelRow ? String((JSON.parse(modelRow.payload) as { to?: unknown }).to ?? s.modelId) : s.modelId;
    const lastSeq = opened.events.lastSeq(s.id);
    const lastTs = db.get<{ ts: string }>("SELECT ts FROM events WHERE session_id = ? ORDER BY seq DESC LIMIT 1", s.id)?.ts;
    const running = agent.isRunning(s.id);
    out.push({
      id: s.id,
      title: s.title,
      environmentId: s.environmentId,
      environmentName: (s.environmentId && envNames.get(s.environmentId)) || "This computer",
      folders,
      mode: modeParsed.success ? modeParsed.data : "manual",
      modelId,
      createdAt: s.createdAt,
      updatedAt: lastTs ?? s.updatedAt,
      lastSeq,
      state: sessionState(opened, s.id, running, running && agent.isWaiting(s.id)),
      pinned: pinned.has(s.id),
    });
  }
  return out;
}

/** Runs one window operation. Throws with plain words when it cannot be done; the server sends them back. */
export function runSessionOp(opened: OpenedDatabase, agent: Agent, op: SessionOp): SessionOpResult {
  const settings = new SettingsService(opened.db);
  switch (op.op) {
    case "list":
      return { op: "list", sessions: listSessions(opened, agent) };
    case "read":
      if (!opened.repos.sessions.get(op.sessionId)) throw new Error("No such session.");
      return { op: "read", events: opened.events.read(op.sessionId) };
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
    case "diff":
      return { op: "diff", files: agent.diff(op.sessionId, op.callId) };
    case "pin": {
      if (!opened.repos.sessions.get(op.sessionId)) throw new Error("No such session.");
      const now = stringList(settings.get(PINNED_KEY)).filter((id) => id !== op.sessionId);
      settings.set(PINNED_KEY, op.pinned ? [op.sessionId, ...now] : now);
      return { op: "pin" };
    }
    case "rename":
      if (!opened.repos.sessions.get(op.sessionId)) throw new Error("No such session.");
      opened.repos.sessions.update(op.sessionId, { title: op.title });
      return { op: "rename" };
    case "prefs":
      return { op: "prefs", favourites: stringList(settings.get(FAVOURITES_KEY)) };
    case "prefs.set":
      settings.set(FAVOURITES_KEY, [...new Set(op.favourites)]);
      return { op: "prefs.set" };
  }
}
