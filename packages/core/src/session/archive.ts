/**
 * ST1 (Ramin's item 31): old sessions. A session the person archives leaves the sidebar but is still found by search,
 * marked as archived; a session untouched for the days the person set (30 by default, 0 is off) is archived by Cairn;
 * never one that is running, waiting for the person (an open question card, a queued message) or pinned. Deleting a
 * session for ever is separate, asked first, and refused while it runs. Neither touches memory: what Cairn learned
 * from a session is only removed on the Memory page (memories keep no link to a session's rows, M1).
 */
import { readFileSync } from "node:fs";
import type { OpenedDatabase } from "@cairn/db";
import { SettingsService } from "@cairn/db";
import type { Agent } from "./agent.js";

/** The settings key: days untouched before Cairn archives a session; 0 is off. */
export const AUTO_ARCHIVE_KEY = "sessions.autoArchiveDays";
export const DEFAULT_AUTO_ARCHIVE_DAYS = 30;
export const MAX_AUTO_ARCHIVE_DAYS = 3650;
const DAY_MS = 86_400_000;

export function autoArchiveDays(get: (key: string) => unknown): number {
  const v = get(AUTO_ARCHIVE_KEY);
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_AUTO_ARCHIVE_DAYS ? v : DEFAULT_AUTO_ARCHIVE_DAYS;
}

/**
 * Cairn's clock for the automatic archive. In the end-to-end tests `CAIRN_E2E_CLOCK_FILE` names a file holding the
 * time (an ISO date), read at each use, so a spec moves the clock forward without touching the system's (D-ST1-05).
 * It changes only what "now" is for this rule; a missing or unreadable file is the real time.
 */
export function cairnNow(env: NodeJS.ProcessEnv = process.env): number {
  const file = env["CAIRN_E2E_CLOCK_FILE"];
  if (file) {
    try {
      const t = Date.parse(readFileSync(file, "utf8").trim());
      if (Number.isFinite(t)) return t;
    } catch {
      // The real time.
    }
  }
  return Date.now();
}

const PINNED_KEY = "sidebar.pinned";

/** Why a session is kept out of the automatic archive, or undefined when it may go. */
export function keptBecause(f: { running: boolean; waiting: boolean; pinned: boolean; queued: number; asking: number }): string | undefined {
  if (f.running) return f.waiting ? "waiting for you" : "running";
  if (f.pinned) return "pinned";
  if (f.asking > 0) return "a question waits for you";
  if (f.queued > 0) return "a message waits to be sent";
  return undefined;
}

/**
 * Archives every session untouched for the set days (its last event, or the person's last restore, whichever is
 * later), except those {@link keptBecause} keeps. Returns the ids archived. `now` is Cairn's clock ({@link cairnNow}).
 */
export function autoArchive(opened: OpenedDatabase, agent: Pick<Agent, "isRunning" | "isWaiting">, now: number): string[] {
  const settings = new SettingsService(opened.db);
  const days = autoArchiveDays((k) => settings.get(k));
  if (days === 0) return [];
  const cutoff = now - days * DAY_MS;
  const pinned = new Set(Array.isArray(settings.get(PINNED_KEY)) ? (settings.get(PINNED_KEY) as unknown[]).filter((x): x is string => typeof x === "string") : []);
  const out: string[] = [];
  for (const s of opened.repos.sessions.list()) {
    if (s.archivedAt) continue;
    const lastTs = opened.db.get<{ ts: string }>("SELECT ts FROM events WHERE session_id = ? ORDER BY seq DESC LIMIT 1", s.id)?.ts;
    const touched = Math.max(...[lastTs, s.restoredAt ?? undefined, s.updatedAt, s.createdAt].map((t) => (t ? Date.parse(t) : 0)).filter(Number.isFinite));
    if (touched >= cutoff) continue;
    const count = (type: string): number => opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND type = ?", s.id, type)?.n ?? 0;
    const running = agent.isRunning(s.id);
    const why = keptBecause({ running, waiting: running && agent.isWaiting(s.id), pinned: pinned.has(s.id), queued: count("queue.added") - count("queue.removed"), asking: count("ask.opened") - count("ask.answered") });
    if (why) continue;
    opened.repos.sessions.archive(s.id, "auto");
    out.push(s.id);
  }
  return out;
}

/** Deletes a session for ever (asked first in the window); refused while it runs. Its memories stay (item 31.5). */
export function deleteSession(opened: OpenedDatabase, agent: Pick<Agent, "isRunning" | "cancelDesktopShutdown">, sessionId: string): void {
  if (!opened.repos.sessions.get(sessionId)) throw new Error("No such session: it is not in Cairn's records (it may have been deleted already). Cairn did nothing.");
  if (agent.isRunning(sessionId)) throw new Error("This session is working now, so it was not deleted. Stop it first, then delete it.");
  agent.cancelDesktopShutdown(sessionId);
  opened.repos.sessions.delete(sessionId);
  const settings = new SettingsService(opened.db);
  const pinned = settings.get(PINNED_KEY);
  if (Array.isArray(pinned) && pinned.includes(sessionId)) settings.set(PINNED_KEY, pinned.filter((id) => id !== sessionId));
}
