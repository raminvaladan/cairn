import { eventChecksum } from "./checksum.js";
import { rowToEvent } from "./event-store.js";
import { parseContinuityRevision, type ContinuityRevisionInput } from "./continuity.js";
import { parseWorkCommand, type WorkCommand } from "./continuity-work.js";
import type { Encryptor } from "./secrets.js";
import type { CairnDatabase, Row } from "./sqlite.js";
import { ulid } from "./ulid.js";

/** Rebuild materialized state atomically from committed operations, retaining explicit forget markers and jobs. */
export function rebuildContinuity(db: CairnDatabase, encryptor: Encryptor): number {
  return db.transaction(() => {
    const operations = db.all<Row>("SELECT e.*, c.operation_id FROM continuity_commands c JOIN events e ON e.id = c.event_id ORDER BY e.rowid");
    const topics = new Map<string, string>();
    for (const topic of db.all<Row>("SELECT id, project_id, body FROM continuity_topics")) {
      const label = Buffer.from(encryptor.decrypt(topic["body"] as Uint8Array)).toString("utf8");
      topics.set(`${String(topic["project_id"])}\u0000${label}`, String(topic["id"]));
    }
    db.run("DELETE FROM continuity_work");
    db.run("DELETE FROM continuity_revisions");
    db.run("DELETE FROM continuity_topics");

    const addRevision = (value: ContinuityRevisionInput, recordedAt: string, sealed: Uint8Array) => {
      const forgotten = !!db.get("SELECT 1 AS yes FROM continuity_forgotten WHERE entity_id = ? AND revision = ?", value.entityId, value.revision);
      const body = forgotten ? encryptor.encrypt(Buffer.from("", "utf8")) : sealed;
      db.run(`INSERT INTO continuity_revisions(entity_id, revision, kind, project_id, source_event_id, source_kind, state,
        observed_at, recorded_at, confirmed_at, effective_from, effective_until, forgotten, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      value.entityId, value.revision, value.kind, value.projectId, value.sourceEventId, value.sourceKind, value.state,
      value.observedAt, recordedAt, value.confirmedAt, value.effectiveFrom, value.effectiveUntil, forgotten ? 1 : 0, body);
      if (forgotten) return;
      for (const [ordinal, passage] of (value.passages ?? []).entries()) db.run(
        "INSERT INTO continuity_passages(entity_id, revision, ordinal, start_offset, end_offset, body) VALUES (?, ?, ?, ?, ?, ?)",
        value.entityId, value.revision, ordinal, passage.start, passage.end, encryptor.encrypt(Buffer.from(passage.text, "utf8")));
      for (const label of new Set(value.topics ?? [])) {
        const key = `${value.projectId}\u0000${label}`;
        const id = topics.get(key) ?? ulid();
        topics.set(key, id);
        db.run("INSERT OR IGNORE INTO continuity_topics(id, project_id, body) VALUES (?, ?, ?)", id, value.projectId, encryptor.encrypt(Buffer.from(label, "utf8")));
        db.run("INSERT OR IGNORE INTO continuity_topic_links(topic_id, entity_id, revision) VALUES (?, ?, ?)", id, value.entityId, value.revision);
      }
    };
    const addWork = (value: WorkCommand, recordedAt: string, sealed: Uint8Array) => {
      if (value.kind === "work") db.run("INSERT INTO continuity_work(id, project_id, source_event_id, status, body, recorded_at) VALUES (?, ?, ?, 'open', ?, ?)", value.workId, value.projectId, value.sourceEventId, sealed, recordedAt);
      else if (value.kind === "step") {
        db.run("INSERT INTO continuity_steps(id, work_id, ordinal, status, source_event_id, body) VALUES (?, ?, ?, 'open', ?, ?)", value.stepId, value.workId, value.ordinal, value.sourceEventId, sealed);
        for (const dependency of new Set(value.dependencies)) db.run("INSERT INTO continuity_step_dependencies(step_id, depends_on) VALUES (?, ?)", value.stepId, dependency);
      } else if (value.kind === "attempt") db.run("INSERT INTO continuity_attempts(id, step_id, source_event_id, status, body) VALUES (?, ?, ?, 'running', ?)", value.attemptId, value.stepId, value.sourceEventId, sealed);
      else if (value.kind === "checkpoint") db.run("INSERT INTO continuity_checkpoints(id, attempt_id, source_event_id, recorded_at, body) VALUES (?, ?, ?, ?, ?)", value.checkpointId, value.attemptId, value.sourceEventId, recordedAt, sealed);
      else if (value.kind === "finishAttempt") db.run("UPDATE continuity_attempts SET status = ?, result_event_id = ? WHERE id = ? AND status = 'running'", value.result, value.sourceEventId, value.attemptId);
      else if (value.kind === "pin") db.run("INSERT INTO continuity_inputs(step_id, entity_id, revision) VALUES (?, ?, ?)", value.stepId, value.entityId, value.revision);
      else if (db.run("UPDATE continuity_steps SET status = 'completed', evidence_event_id = ? WHERE id = ? AND work_id = ? AND status = 'open'", value.sourceEventId, value.stepId, value.workId) !== 1) throw new Error("Invalid step transition in event history");
    };

    for (const row of operations) {
      const event = rowToEvent(row);
      const checksum = eventChecksum({ id: event.id, sessionId: event.sessionId, seq: event.seq, type: event.type, v: event.v,
        ts: event.ts, turnId: event.turnId, stepId: event.stepId, parentId: event.parentId, payload: event.payload });
      if (checksum !== event.checksum) throw new Error("Continuity event checksum mismatch");
      if (event.type === "architecture.decided" && event.payload.outcome === "decided" && event.payload.chosen) {
        const session = db.get<Row>("SELECT environment_id FROM sessions WHERE id = ?", event.sessionId);
        const projectId = String(session?.["environment_id"] ?? "");
        const prior = db.get<Row>("SELECT max(revision) AS n FROM continuity_revisions WHERE entity_id = ?", projectId);
        const value = parseContinuityRevision({ operationId: event.id, sessionId: event.sessionId, projectId, entityId: projectId,
          sourceEventId: event.id, revision: Number(prior?.["n"] ?? 0) + 1, kind: "decision", sourceKind: "user_confirmed", state: "confirmed",
          observedAt: null, confirmedAt: event.ts, effectiveFrom: null, effectiveUntil: null, text: event.payload.chosen, originalTimeWording: null, timezone: null });
        addRevision(value, event.ts, encryptor.encrypt(Buffer.from(JSON.stringify(value), "utf8")));
      } else if (event.type === "continuity.recorded") {
        if (event.payload.algorithm !== encryptor.algo || event.payload.operationId !== row["operation_id"]) throw new Error("Invalid continuity event envelope");
        const sealed = Buffer.from(event.payload.ciphertext, "base64");
        const raw = JSON.parse(Buffer.from(encryptor.decrypt(sealed)).toString("utf8")) as { kind?: string; operationId?: string; sessionId?: string };
        if (raw.operationId !== event.payload.operationId || raw.sessionId !== event.sessionId) throw new Error("Invalid continuity event identity");
        if (["work", "step", "pin", "complete", "attempt", "checkpoint", "finishAttempt"].includes(raw.kind ?? "")) addWork(parseWorkCommand(raw), event.ts, sealed);
        else addRevision(parseContinuityRevision(raw), event.ts, sealed);
      } else throw new Error("Unsupported continuity operation event");
    }
    return operations.length;
  });
}
