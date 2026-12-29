import { z } from "zod";
import { Ulid, type StoredEvent } from "@cairn/protocol";
import { canonicalJson } from "./checksum.js";
import { EventStore, rowToEvent } from "./event-store.js";
import { assertNoSecret } from "./guard.js";
import type { Encryptor } from "./secrets.js";
import type { CairnDatabase, Row } from "./sqlite.js";
import { ulid } from "./ulid.js";

const timestamp = z.iso.datetime({ offset: true }).nullable();
const revisionInput = z.strictObject({
  operationId: Ulid, sessionId: Ulid, projectId: Ulid, entityId: Ulid, sourceEventId: Ulid,
  revision: z.number().int().positive(),
  kind: z.enum(["decision", "artifact", "proposal"]),
  sourceKind: z.enum(["user_confirmed", "tool_observed", "model_proposed", "imported", "unknown"]),
  state: z.enum(["confirmed", "suggestion", "question", "observed"]),
  observedAt: timestamp, confirmedAt: timestamp, effectiveFrom: timestamp, effectiveUntil: timestamp,
  text: z.string().min(1).max(100000),
  originalTimeWording: z.string().max(1000).nullable(), timezone: z.string().max(100).nullable(),
  passages: z.array(z.strictObject({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), text: z.string().max(10000) })).max(100).optional(),
  topics: z.array(z.string().min(1).max(100)).max(16).optional(),
});
export type ContinuityRevisionInput = z.infer<typeof revisionInput>;
export function parseContinuityRevision(value: unknown): ContinuityRevisionInput { return revisionInput.parse(value); }

/** Encrypted, source-linked revision writer. Permissions and memory switches must be checked by the caller. */
export class ContinuityStore {
  readonly #events: EventStore;
  constructor(readonly db: CairnDatabase, readonly encryptor: Encryptor) {
    this.#events = new EventStore(db);
  }

  /** Project an architecture confirmation inside the transaction that appends its source event. */
  projectArchitecture(event: StoredEvent, projectId: string): void {
    if (event.type !== "architecture.decided" || event.payload.outcome !== "decided" || !event.payload.chosen) return;
    Ulid.parse(projectId);
    if (this.db.get("SELECT 1 AS one FROM continuity_commands WHERE operation_id = ?", event.id)) return;
    const previous = this.db.get<Row>("SELECT max(revision) AS n FROM continuity_revisions WHERE entity_id = ?", projectId);
    const value = revisionInput.parse({ operationId: event.id, sessionId: event.sessionId, projectId, entityId: projectId,
      sourceEventId: event.id, revision: Number(previous?.["n"] ?? 0) + 1, kind: "decision", sourceKind: "user_confirmed",
      state: "confirmed", observedAt: null, confirmedAt: event.ts, effectiveFrom: null, effectiveUntil: null,
      text: event.payload.chosen, originalTimeWording: null, timezone: null });
    assertNoSecret("continuity revision", value);
    const ciphertext = this.encryptor.encrypt(Buffer.from(canonicalJson(value), "utf8"));
    this.db.run(`INSERT INTO continuity_revisions (entity_id, revision, kind, project_id, source_event_id, source_kind, state,
      observed_at, recorded_at, confirmed_at, effective_from, effective_until, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    value.entityId, value.revision, value.kind, value.projectId, value.sourceEventId, value.sourceKind, value.state,
    value.observedAt, event.ts, value.confirmedAt, value.effectiveFrom, value.effectiveUntil, ciphertext);
    this.db.run("INSERT INTO continuity_commands(operation_id, event_id) VALUES (?, ?)", event.id, event.id);
  }

  recordRevision(input: ContinuityRevisionInput, guard?: () => void): StoredEvent {
    const value = revisionInput.parse(input);
    assertNoSecret("continuity revision", value);
    if (value.kind === "decision" && value.state !== "confirmed") throw new Error("Unconfirmed decisions must be proposals");
    if (value.kind === "artifact" && value.state !== "observed") throw new Error("Artifact must be an observation");
    if (value.passages?.some((p) => value.kind !== "artifact" || p.end < p.start || value.text.slice(p.start, p.end) !== p.text)) throw new Error("Passage must match its artifact offsets");
    const existing = this.#existing(value.operationId);
    if (existing) return this.#same(existing, value);
    const ciphertext = this.encryptor.encrypt(Buffer.from(canonicalJson(value), "utf8"));
    try {
      const [event] = this.#events.appendMany(value.sessionId, [{ type: "continuity.recorded", payload: {
        operationId: value.operationId, ciphertext: Buffer.from(ciphertext).toString("base64"),
        algorithm: this.encryptor.algo, projectionVersion: 1,
      } }], (events) => {
        const written = events[0]!;
        guard?.();
        const source = this.db.get<Row>(`SELECT e.type, e.payload, e.ts, s.environment_id FROM events e
          JOIN sessions s ON s.id = e.session_id WHERE e.id = ?`, value.sourceEventId);
        if (!source || source["environment_id"] !== value.projectId) throw new Error("Source is outside the project");
        const session = this.db.get<Row>("SELECT environment_id FROM sessions WHERE id = ?", value.sessionId);
        if (session?.["environment_id"] !== value.projectId) throw new Error("Session is outside the project");
        if (value.state === "confirmed") {
          const payload = JSON.parse(String(source["payload"])) as { outcome?: string; chosen?: string };
          if (value.kind !== "decision" || value.sourceKind !== "user_confirmed" || source["type"] !== "architecture.decided" || payload.outcome !== "decided" || payload.chosen !== value.text || value.confirmedAt !== source["ts"]) {
            throw new Error("A confirmed decision requires an explicit matching confirmation event");
          }
        } else if (value.sourceKind === "user_confirmed") throw new Error("User confirmation requires confirmed state");
        if (value.state !== "confirmed" && value.confirmedAt !== null) throw new Error("Unconfirmed record has a confirmation time");
        if (value.sourceKind === "tool_observed" && source["type"] !== "tool.result") throw new Error("Tool observation requires a tool result");
        if (value.kind === "proposal" && (value.sourceKind !== "model_proposed" || !["suggestion", "question"].includes(value.state))) throw new Error("Invalid proposal");
        const prior = this.db.get<Row>("SELECT max(revision) AS n FROM continuity_revisions WHERE entity_id = ?", value.entityId);
        if (value.revision !== Number(prior?.["n"] ?? 0) + 1) throw new Error("Revision is not next");
        const priorScope = this.db.get<Row>("SELECT project_id, kind FROM continuity_revisions WHERE entity_id = ? LIMIT 1", value.entityId);
        if (priorScope && (priorScope["project_id"] !== value.projectId || priorScope["kind"] !== value.kind)) throw new Error("Revision changes identity scope");
        this.db.run(`INSERT INTO continuity_revisions (entity_id, revision, kind, project_id, source_event_id, source_kind, state,
          observed_at, recorded_at, confirmed_at, effective_from, effective_until, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        value.entityId, value.revision, value.kind, value.projectId, value.sourceEventId, value.sourceKind, value.state,
        value.observedAt, written.ts, value.confirmedAt, value.effectiveFrom, value.effectiveUntil, ciphertext);
        for (const [ordinal, passage] of (value.passages ?? []).entries()) {
          this.db.run("INSERT INTO continuity_passages(entity_id, revision, ordinal, start_offset, end_offset, body) VALUES (?, ?, ?, ?, ?, ?)",
            value.entityId, value.revision, ordinal, passage.start, passage.end, this.encryptor.encrypt(Buffer.from(passage.text, "utf8")));
        }
        for (const label of new Set(value.topics ?? [])) {
          const topics = this.db.all<Row>("SELECT id, body FROM continuity_topics WHERE project_id = ?", value.projectId);
          const found = topics.find((topic) => Buffer.from(this.encryptor.decrypt(topic["body"] as Uint8Array)).toString("utf8") === label);
          const topicId = found ? String(found["id"]) : ulid();
          if (!found) this.db.run("INSERT INTO continuity_topics(id, project_id, body) VALUES (?, ?, ?)", topicId, value.projectId, this.encryptor.encrypt(Buffer.from(label, "utf8")));
          this.db.run("INSERT OR IGNORE INTO continuity_topic_links(topic_id, entity_id, revision) VALUES (?, ?, ?)", topicId, value.entityId, value.revision);
        }
        this.db.run("INSERT INTO continuity_commands(operation_id, event_id) VALUES (?, ?)", value.operationId, written.id);
      });
      return event!;
    } catch (error) {
      const duplicate = this.#existing(value.operationId);
      if (duplicate) return this.#same(duplicate, value);
      throw error;
    }
  }

  /** Open one project-scoped revision; reading does not change observation or recorded times. */
  readRevision(projectId: string, entityId: string, revision?: number): { label: "memory_data"; recordedAt: string; value: ContinuityRevisionInput } | undefined {
    Ulid.parse(projectId);
    Ulid.parse(entityId);
    if (revision !== undefined) z.number().int().positive().parse(revision);
    const row = this.db.get<Row>(`SELECT body, recorded_at FROM continuity_revisions
      WHERE project_id = ? AND entity_id = ? AND forgotten = 0 AND (? IS NULL OR revision = ?) ORDER BY revision DESC LIMIT 1`,
    projectId, entityId, revision ?? null, revision ?? null);
    if (!row) return undefined;
    const plaintext = Buffer.from(this.encryptor.decrypt(row["body"] as Uint8Array)).toString("utf8");
    return { label: "memory_data", recordedAt: String(row["recorded_at"]), value: revisionInput.parse(JSON.parse(plaintext)) };
  }

  /** Latest confirmed revision whose effective interval includes the requested instant. */
  readEffectiveDecision(projectId: string, entityId: string, at: string, knownBy?: string) {
    Ulid.parse(projectId); Ulid.parse(entityId);
    const instant = z.iso.datetime({ offset: true }).parse(at);
    const time = Date.parse(instant);
    const knownTime = knownBy === undefined ? undefined : Date.parse(z.iso.datetime({ offset: true }).parse(knownBy));
    for (const row of this.db.all<Row>("SELECT revision, recorded_at FROM continuity_revisions WHERE project_id = ? AND entity_id = ? AND kind = 'decision' AND state = 'confirmed' ORDER BY revision DESC", projectId, entityId)) {
      if (knownTime !== undefined && Date.parse(String(row["recorded_at"])) > knownTime) continue;
      const record = this.readRevision(projectId, entityId, Number(row["revision"]));
      const expirations = this.db.all<Row>("SELECT e.ts FROM continuity_expirations x JOIN events e ON e.id = x.event_id WHERE x.entity_id = ? AND x.revision = ?", entityId, Number(row["revision"]));
      if (record && !expirations.some((event) => Date.parse(String(event["ts"])) <= time) && (!record.value.effectiveFrom || Date.parse(record.value.effectiveFrom) <= time) && (!record.value.effectiveUntil || Date.parse(record.value.effectiveUntil) > time)) return record;
    }
    return undefined;
  }

  /** Bind an observed expiry event to a specific revision, without rewriting that revision. */
  expireRevision(projectId: string, entityId: string, revision: number, eventId: string): void {
    Ulid.parse(projectId); Ulid.parse(entityId); Ulid.parse(eventId); z.number().int().positive().parse(revision);
    this.db.transaction(() => {
      const exists = this.db.get("SELECT 1 AS yes FROM continuity_revisions WHERE project_id = ? AND entity_id = ? AND revision = ?", projectId, entityId, revision);
      const source = this.db.get("SELECT 1 AS yes FROM events e JOIN sessions s ON s.id = e.session_id WHERE e.id = ? AND s.environment_id = ?", eventId, projectId);
      if (!exists || !source) throw new Error("Revision or expiry event is outside the project");
      this.db.run("INSERT OR IGNORE INTO continuity_expirations(entity_id, revision, project_id, event_id) VALUES (?, ?, ?, ?)", entityId, revision, projectId, eventId);
    });
  }

  #existing(operationId: string): StoredEvent | undefined {
    const row = this.db.get<Row>("SELECT e.* FROM continuity_commands c JOIN events e ON e.id = c.event_id WHERE c.operation_id = ?", operationId);
    return row ? rowToEvent(row) : undefined;
  }

  #same(event: StoredEvent, value: ContinuityRevisionInput): StoredEvent {
    if (event.type !== "continuity.recorded" || event.payload.algorithm !== this.encryptor.algo) throw new Error("Invalid continuity operation");
    const plaintext = Buffer.from(this.encryptor.decrypt(Buffer.from(event.payload.ciphertext, "base64"))).toString("utf8");
    if (plaintext !== canonicalJson(value)) throw new Error("Operation ID reused with different content");
    return event;
  }
}
