/**
 * JSONL export and import (brief §3.5: "The export to JSONL chat format is one command and is tested from P3 on").
 *
 * The session is its event log, so the lossless unit is the event stream: {@link exportSessionEventsJsonl} writes one
 * event per line and {@link importSessionEventsJsonl} reads them back, verifying each checksum and inserting the rows
 * verbatim (ids, sequence and checksums preserved). Export → import → export is byte-identical — the P3 round-trip
 * proof. {@link exportSessionChatJsonl} is the human- and training-facing projection to chat messages; it is lossy by
 * design (deltas coalesced, tool mechanics dropped) and is not the round-trip format.
 */
import { parseStoredEvent, type StoredEvent } from "@cairn/protocol";
import { eventChecksum } from "./checksum.js";
import { rowToEvent } from "./event-store.js";
import type { CairnDatabase, Row } from "./sqlite.js";

/** Every event of a session as JSONL, one {@link StoredEvent} per line, in `seq` order. */
export function exportSessionEventsJsonl(db: CairnDatabase, sessionId: string): string {
  const rows = db.all<Row>("SELECT * FROM events WHERE session_id = ? ORDER BY seq ASC", sessionId);
  if (rows.length === 0) return "";
  return rows.map((r) => JSON.stringify(rowToEvent(r))).join("\n") + "\n";
}

export interface ImportResult {
  sessionId: string;
  count: number;
}

/**
 * Insert the events in `jsonl` verbatim into `db`. Every line is parsed against the schema and its checksum
 * recomputed and checked, so a corrupt or tampered export is refused rather than imported. A placeholder `sessions`
 * row is created if one does not exist, so the foreign key holds; its fields come from the `session.created` event
 * when present. All events must belong to one session.
 */
export function importSessionEventsJsonl(db: CairnDatabase, jsonl: string): ImportResult {
  const lines = jsonl.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const events: StoredEvent[] = lines.map((line) => {
    const event = parseStoredEvent(JSON.parse(line));
    const recomputed = eventChecksum({
      id: event.id,
      sessionId: event.sessionId,
      seq: event.seq,
      type: event.type,
      v: event.v,
      ts: event.ts,
      turnId: event.turnId,
      stepId: event.stepId,
      parentId: event.parentId,
      payload: event.payload,
    });
    if (recomputed !== event.checksum) {
      throw new Error(`importSessionEventsJsonl: checksum mismatch at seq ${event.seq}`);
    }
    return event;
  });

  if (events.length === 0) throw new Error("importSessionEventsJsonl: no events");
  const sessionId = events[0]!.sessionId;
  for (const e of events) {
    if (e.sessionId !== sessionId) throw new Error("importSessionEventsJsonl: events span more than one session");
  }

  const insert = db.prepare(
    `INSERT INTO events (id, session_id, seq, type, v, ts, turn_id, step_id, parent_id, payload, checksum)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  db.transaction(() => {
    ensureSessionRow(db, sessionId, events);
    for (const e of events) {
      insert.run(
        e.id,
        e.sessionId,
        e.seq,
        e.type,
        e.v,
        e.ts,
        e.turnId,
        e.stepId,
        e.parentId,
        JSON.stringify(e.payload),
        e.checksum,
      );
    }
  });

  return { sessionId, count: events.length };
}

function ensureSessionRow(db: CairnDatabase, sessionId: string, events: readonly StoredEvent[]): void {
  if (db.get("SELECT 1 AS one FROM sessions WHERE id = ?", sessionId)) return;
  const created = events.find((e) => e.type === "session.created");
  const p = created?.type === "session.created" ? created.payload : undefined;
  const ts = events[0]?.ts ?? new Date().toISOString();
  db.run(
    `INSERT INTO sessions (id, environment_id, parent_session_id, title, brief, result, mode, model_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    sessionId,
    null,
    p?.parentSessionId ?? null,
    p?.title ?? "(imported)",
    p?.brief ?? null,
    null,
    p?.mode ?? "manual",
    p?.modelId ?? "(unknown)",
    ts,
    ts,
  );
}

/** A line of the chat projection. Lossy: deltas are coalesced and non-message events are dropped. */
export interface ChatLine {
  role: "user" | "assistant";
  content: string;
  modelId?: string;
  lang?: string;
}

/** A session projected to chat messages as JSONL. For reading and for training export, not for round-tripping. */
export function exportSessionChatJsonl(db: CairnDatabase, sessionId: string): string {
  const rows = db.all<Row>("SELECT * FROM events WHERE session_id = ? ORDER BY seq ASC", sessionId);
  const lines: ChatLine[] = [];
  let buffer: { text: string; modelId: string } | null = null;

  const flush = (): void => {
    if (buffer) {
      lines.push({ role: "assistant", content: buffer.text, modelId: buffer.modelId });
      buffer = null;
    }
  };

  for (const row of rows) {
    // The payload is read untyped here: this projection only touches message text and is driven by the `type` column.
    const type = String(row["type"]);
    if (type === "message.user") {
      const p = JSON.parse(String(row["payload"])) as { text: string; lang: string };
      flush();
      lines.push({ role: "user", content: p.text, lang: p.lang });
    } else if (type === "message.model.delta") {
      const p = JSON.parse(String(row["payload"])) as { text: string; modelId: string };
      const prev: string = buffer === null ? "" : buffer.text;
      buffer = { text: prev + p.text, modelId: p.modelId };
    } else if (type === "message.model.completed") {
      flush();
    }
  }
  flush();
  return lines.map((l) => JSON.stringify(l)).join("\n") + (lines.length ? "\n" : "");
}
