/**
 * The append-only event store (brief §3.4). A session is a gap-free sequence of events. Appending is atomic: the
 * next `seq` is read and the row written inside one transaction, and `(session_id, seq)` is unique, so two writers
 * cannot take the same number and a crash cannot leave a torn (half-written) row. Every row carries a checksum over
 * its canonical envelope and payload; {@link EventStore.verifyIntegrity} recomputes them and checks the sequence,
 * which is how the P3 kill test proves the store never corrupts.
 *
 * Reads trust the database and skip re-validation for speed (a 5,000-event session is read often, P7); integrity
 * verification is the explicit, separate pass.
 */
import { parseNewEventPayload, type EventType, type NewEvent, type StoredEvent } from "@cairn/protocol";
import { eventChecksum } from "./checksum.js";
import { ulid as defaultUlid } from "./ulid.js";
import type { CairnDatabase, Row } from "./sqlite.js";

/** The schema version stamped on new events. Bump per type here when a payload shape changes incompatibly. */
const EVENT_SCHEMA_VERSION = 1;

export interface ReadRange {
  /** Inclusive lower bound on `seq`. */
  fromSeq?: number;
  /** Inclusive upper bound on `seq`. */
  toSeq?: number;
  /** Most rows to return. */
  limit?: number;
}

export interface IntegrityReport {
  ok: boolean;
  /** Rows checked. */
  count: number;
  /** The first `seq` that failed, if any. */
  badSeq?: number;
  /** Why it failed: a checksum mismatch, a gap, or a non-increasing sequence. */
  reason?: "checksum" | "gap" | "order";
}

export class EventStore {
  readonly #db: CairnDatabase;
  readonly #ulid: () => string;
  readonly #now: () => string;

  constructor(db: CairnDatabase, options: { ulid?: () => string; now?: () => string } = {}) {
    this.#db = db;
    this.#ulid = options.ulid ?? defaultUlid;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  /** Append one event, assigning its `id`, `seq`, `ts`, `v` and `checksum`. Returns the stored event. */
  append(sessionId: string, event: NewEvent): StoredEvent {
    return this.appendMany(sessionId, [event])[0] as StoredEvent;
  }

  /** Append several events in one transaction; their `seq` values are contiguous. Returns the stored events. */
  appendMany(sessionId: string, events: readonly NewEvent[], project?: (events: readonly StoredEvent[]) => void): StoredEvent[] {
    if (events.length === 0) return [];
    // Validate every payload before opening the transaction, so a bad event never half-writes a batch.
    for (const e of events) parseNewEventPayload(e.type, e.payload);

    const insert = this.#db.prepare(
      `INSERT INTO events (id, session_id, seq, type, v, ts, turn_id, step_id, parent_id, payload, checksum)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    return this.#db.transaction(() => {
      let seq = this.#nextSeq(sessionId);
      const stored: StoredEvent[] = [];
      for (const event of events) {
        const id = this.#ulid();
        const ts = this.#now();
        const turnId = event.turnId ?? null;
        const stepId = event.stepId ?? null;
        const parentId = event.parentId ?? null;
        const checksum = eventChecksum({
          id,
          sessionId,
          seq,
          type: event.type,
          v: EVENT_SCHEMA_VERSION,
          ts,
          turnId,
          stepId,
          parentId,
          payload: event.payload,
        });
        insert.run(
          id,
          sessionId,
          seq,
          event.type,
          EVENT_SCHEMA_VERSION,
          ts,
          turnId,
          stepId,
          parentId,
          JSON.stringify(event.payload),
          checksum,
        );
        stored.push({
          id,
          sessionId,
          seq,
          type: event.type,
          v: EVENT_SCHEMA_VERSION,
          ts,
          turnId,
          stepId,
          parentId,
          payload: event.payload,
          checksum,
        } as StoredEvent);
        seq++;
      }
      project?.(stored);
      return stored;
    });
  }

  /** The next `seq` for a session (0 for the first event). */
  #nextSeq(sessionId: string): number {
    const row = this.#db.get<{ next: number }>(
      "SELECT COALESCE(MAX(seq), -1) + 1 AS next FROM events WHERE session_id = ?",
      sessionId,
    );
    return row?.next ?? 0;
  }

  /** How many events a session has. */
  count(sessionId: string): number {
    const row = this.#db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE session_id = ?", sessionId);
    return row?.n ?? 0;
  }

  /** The highest `seq` written for a session, or -1 if none. */
  lastSeq(sessionId: string): number {
    const row = this.#db.get<{ last: number }>(
      "SELECT COALESCE(MAX(seq), -1) AS last FROM events WHERE session_id = ?",
      sessionId,
    );
    return row?.last ?? -1;
  }

  /** Read a session's events in order. Trusts the stored rows (see {@link verifyIntegrity} for the checked read). */
  read(sessionId: string, range: ReadRange = {}): StoredEvent[] {
    const clauses = ["session_id = ?"];
    const params: (string | number)[] = [sessionId];
    if (range.fromSeq !== undefined) {
      clauses.push("seq >= ?");
      params.push(range.fromSeq);
    }
    if (range.toSeq !== undefined) {
      clauses.push("seq <= ?");
      params.push(range.toSeq);
    }
    let sql = `SELECT * FROM events WHERE ${clauses.join(" AND ")} ORDER BY seq ASC`;
    if (range.limit !== undefined) {
      sql += " LIMIT ?";
      params.push(range.limit);
    }
    return this.#db.all<Row>(sql, ...params).map(rowToEvent);
  }

  /**
   * Recompute every checksum and check the sequence is gap-free and strictly increasing. This is the detector the
   * kill test uses: after a process is killed mid-write, a reopened database must pass this for every session.
   */
  verifyIntegrity(sessionId: string): IntegrityReport {
    const rows = this.#db.all<Row>("SELECT * FROM events WHERE session_id = ? ORDER BY seq ASC", sessionId);
    let expected = 0;
    for (const row of rows) {
      const event = rowToEvent(row);
      if (event.seq !== expected) {
        return { ok: false, count: rows.length, badSeq: event.seq, reason: event.seq < expected ? "order" : "gap" };
      }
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
        return { ok: false, count: rows.length, badSeq: event.seq, reason: "checksum" };
      }
      expected++;
    }
    return { ok: true, count: rows.length };
  }
}

/** Map a raw `events` row to a typed event, parsing the JSON payload. Does not re-validate against the schema. */
function rowToEvent(row: Row): StoredEvent {
  return {
    id: row["id"] as string,
    sessionId: row["session_id"] as string,
    seq: Number(row["seq"]),
    type: row["type"] as EventType,
    v: Number(row["v"]),
    ts: row["ts"] as string,
    turnId: (row["turn_id"] as string | null) ?? null,
    stepId: (row["step_id"] as string | null) ?? null,
    parentId: (row["parent_id"] as string | null) ?? null,
    payload: JSON.parse(row["payload"] as string) as unknown,
    checksum: row["checksum"] as string,
  } as StoredEvent;
}

export { rowToEvent };
