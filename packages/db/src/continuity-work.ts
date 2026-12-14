import { Ulid, type StoredEvent } from "@cairn/protocol";
import { z } from "zod";
import { canonicalJson } from "./checksum.js";
import { EventStore, rowToEvent } from "./event-store.js";
import { assertNoSecret } from "./guard.js";
import type { Encryptor } from "./secrets.js";
import type { CairnDatabase, Row } from "./sqlite.js";

const base = { operationId: Ulid, sessionId: Ulid, projectId: Ulid, sourceEventId: Ulid };
const command = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("work"), workId: Ulid, title: z.string().min(1).max(4000) }),
  z.strictObject({ ...base, kind: z.literal("step"), workId: Ulid, stepId: Ulid, ordinal: z.number().int().nonnegative(), title: z.string().min(1).max(4000), dependencies: z.array(Ulid).max(100) }),
  z.strictObject({ ...base, kind: z.literal("pin"), workId: Ulid, stepId: Ulid, entityId: Ulid, revision: z.number().int().positive() }),
  z.strictObject({ ...base, kind: z.literal("complete"), workId: Ulid, stepId: Ulid }),
  z.strictObject({ ...base, kind: z.literal("attempt"), workId: Ulid, stepId: Ulid, attemptId: Ulid }),
  z.strictObject({ ...base, kind: z.literal("checkpoint"), workId: Ulid, stepId: Ulid, attemptId: Ulid, checkpointId: Ulid, text: z.string().min(1).max(10000) }),
  z.strictObject({ ...base, kind: z.literal("finishAttempt"), workId: Ulid, stepId: Ulid, attemptId: Ulid, result: z.enum(["completed", "interrupted"]) }),
]);
export type WorkCommand = z.infer<typeof command>;
export function parseWorkCommand(value: unknown): WorkCommand { return command.parse(value); }

/** Explicit work graph writes; never infers work items from conversation text. */
export class ContinuityWorkStore {
  readonly #events: EventStore;
  constructor(readonly db: CairnDatabase, readonly encryptor: Encryptor) { this.#events = new EventStore(db); }

  apply(input: WorkCommand): StoredEvent {
    const value = command.parse(input);
    assertNoSecret("continuity work", value);
    const existing = this.#existing(value.operationId);
    if (existing) return this.#same(existing, value);
    const ciphertext = this.encryptor.encrypt(Buffer.from(canonicalJson(value), "utf8"));
    try {
      const [event] = this.#events.appendMany(value.sessionId, [{ type: "continuity.recorded", payload: {
        operationId: value.operationId, ciphertext: Buffer.from(ciphertext).toString("base64"), algorithm: this.encryptor.algo, projectionVersion: 1,
      } }], (written) => {
        const source = this.db.get<Row>(`SELECT e.type, e.payload, s.environment_id FROM events e JOIN sessions s ON s.id = e.session_id WHERE e.id = ?`, value.sourceEventId);
        const session = this.db.get<Row>("SELECT environment_id FROM sessions WHERE id = ?", value.sessionId);
        if (!source || source["environment_id"] !== value.projectId || session?.["environment_id"] !== value.projectId) throw new Error("Source or session is outside the project");
        if (value.kind === "work") {
          this.db.run("INSERT INTO continuity_work(id, project_id, source_event_id, status, body, recorded_at) VALUES (?, ?, ?, 'open', ?, ?)", value.workId, value.projectId, value.sourceEventId, ciphertext, written[0]!.ts);
        } else {
          const work = this.db.get<Row>("SELECT id FROM continuity_work WHERE id = ? AND project_id = ?", value.workId, value.projectId);
          if (!work) throw new Error("Work is outside the project");
          if (value.kind === "step") {
            this.db.run("INSERT INTO continuity_steps(id, work_id, ordinal, status, source_event_id, body) VALUES (?, ?, ?, 'open', ?, ?)", value.stepId, value.workId, value.ordinal, value.sourceEventId, ciphertext);
            for (const dependency of new Set(value.dependencies)) {
              const prior = this.db.get<Row>("SELECT id FROM continuity_steps WHERE id = ? AND work_id = ? AND ordinal < ?", dependency, value.workId, value.ordinal);
              if (!prior) throw new Error("Dependency must be an earlier step in the same work");
              this.db.run("INSERT INTO continuity_step_dependencies(step_id, depends_on) VALUES (?, ?)", value.stepId, dependency);
            }
          } else {
            const step = this.db.get<Row>("SELECT status FROM continuity_steps WHERE id = ? AND work_id = ?", value.stepId, value.workId);
            if (!step || step["status"] !== "open") throw new Error("Step is not open");
            if (value.kind === "complete" || (value.kind === "finishAttempt" && value.result === "completed")) {
              const stale = this.db.get<Row>(`SELECT 1 AS stale FROM continuity_inputs i WHERE i.step_id = ?
                AND EXISTS (SELECT 1 FROM continuity_revisions r WHERE r.entity_id = i.entity_id AND r.revision > i.revision) LIMIT 1`, value.stepId);
              if (stale) throw new Error("Step has stale inputs requiring review");
            }
            if (value.kind === "attempt") {
              this.db.run("INSERT INTO continuity_attempts(id, step_id, source_event_id, status, body) VALUES (?, ?, ?, 'running', ?)", value.attemptId, value.stepId, value.sourceEventId, ciphertext);
            } else if (value.kind === "checkpoint" || value.kind === "finishAttempt") {
              const attempt = this.db.get("SELECT 1 AS ok FROM continuity_attempts WHERE id = ? AND step_id = ? AND status = 'running'", value.attemptId, value.stepId);
              if (!attempt) throw new Error("Attempt is not running for this step");
              if (value.kind === "checkpoint") this.db.run("INSERT INTO continuity_checkpoints(id, attempt_id, source_event_id, recorded_at, body) VALUES (?, ?, ?, ?, ?)", value.checkpointId, value.attemptId, value.sourceEventId, written[0]!.ts, ciphertext);
              else {
                if (value.result === "completed") {
                  const payload = JSON.parse(String(source["payload"])) as { ok?: boolean; verified?: boolean };
                  const valid = source["type"] === "worker.reported" ? payload.verified === true : source["type"] === "tool.result" && payload.ok === true;
                  if (!valid) throw new Error("Completed attempt requires successful evidence");
                }
                this.db.run("UPDATE continuity_attempts SET status = ?, result_event_id = ? WHERE id = ? AND status = 'running'", value.result, value.sourceEventId, value.attemptId);
              }
            } else if (value.kind === "pin") {
              const revision = this.db.get<Row>("SELECT 1 AS ok FROM continuity_revisions WHERE entity_id = ? AND revision = ? AND project_id = ?", value.entityId, value.revision, value.projectId);
              if (!revision) throw new Error("Input revision is outside the project or missing");
              this.db.run("INSERT INTO continuity_inputs(step_id, entity_id, revision) VALUES (?, ?, ?)", value.stepId, value.entityId, value.revision);
            } else {
              const payload = JSON.parse(String(source["payload"])) as { ok?: boolean; verified?: boolean };
              const valid = source["type"] === "worker.reported" ? payload.verified === true : ["tool.result", "check.result"].includes(String(source["type"])) && payload.ok === true;
              if (!valid) throw new Error("Completion needs successful recorded evidence");
              const blocked = this.db.get<Row>(`SELECT 1 AS blocked FROM continuity_step_dependencies d JOIN continuity_steps s ON s.id = d.depends_on WHERE d.step_id = ? AND s.status <> 'completed' LIMIT 1`, value.stepId);
              if (blocked) throw new Error("Dependencies are not complete");
              if (this.db.run("UPDATE continuity_steps SET status = 'completed', evidence_event_id = ? WHERE id = ? AND status = 'open'", value.sourceEventId, value.stepId) !== 1) throw new Error("Step already advanced");
            }
          }
        }
        this.db.run("INSERT INTO continuity_commands(operation_id, event_id) VALUES (?, ?)", value.operationId, written[0]!.id);
      });
      return event!;
    } catch (error) {
      const duplicate = this.#existing(value.operationId);
      if (duplicate) return this.#same(duplicate, value);
      throw error;
    }
  }

  state(projectId: string, workId: string) {
    Ulid.parse(projectId); Ulid.parse(workId);
    const work = this.db.get<Row>("SELECT * FROM continuity_work WHERE id = ? AND project_id = ?", workId, projectId);
    if (!work) return undefined;
    const decode = (body: unknown) => command.parse(JSON.parse(Buffer.from(this.encryptor.decrypt(body as Uint8Array)).toString("utf8")));
    const steps = this.db.all<Row>("SELECT * FROM continuity_steps WHERE work_id = ? ORDER BY ordinal", workId).map((step) => ({
      id: String(step["id"]), ordinal: Number(step["ordinal"]), status: String(step["status"]), evidenceEventId: step["evidence_event_id"] as string | null,
      data: decode(step["body"]), dependencies: this.db.all<Row>("SELECT depends_on FROM continuity_step_dependencies WHERE step_id = ? ORDER BY depends_on", String(step["id"])).map((r) => String(r["depends_on"])),
      inputs: this.db.all<Row>(`SELECT i.entity_id, i.revision, (SELECT max(r.revision) FROM continuity_revisions r WHERE r.entity_id = i.entity_id) AS latest
        FROM continuity_inputs i WHERE i.step_id = ? ORDER BY i.entity_id, i.revision`, String(step["id"])).map((r) => ({ entityId: String(r["entity_id"]), revision: Number(r["revision"]), stale: Number(r["latest"]) > Number(r["revision"]) })),
      attempts: this.db.all<Row>("SELECT * FROM continuity_attempts WHERE step_id = ? ORDER BY rowid", String(step["id"])).map((attempt) => ({
        id: String(attempt["id"]), status: String(attempt["status"]), sourceEventId: String(attempt["source_event_id"]), resultEventId: attempt["result_event_id"] as string | null,
        checkpoints: this.db.all<Row>("SELECT * FROM continuity_checkpoints WHERE attempt_id = ? ORDER BY rowid", String(attempt["id"])).map((checkpoint) => ({
          id: String(checkpoint["id"]), sourceEventId: String(checkpoint["source_event_id"]), recordedAt: String(checkpoint["recorded_at"]), data: decode(checkpoint["body"]),
        })),
      })),
    }));
    return { label: "memory_data" as const, work: decode(work["body"]), status: String(work["status"]), steps };
  }

  /** Read just the work record, without loading its potentially large graph. */
  summary(projectId: string, workId: string) {
    Ulid.parse(projectId); Ulid.parse(workId);
    const row = this.db.get<Row>("SELECT body, status FROM continuity_work WHERE id=? AND project_id=?", workId, projectId);
    if (!row) return undefined;
    const data = command.parse(JSON.parse(Buffer.from(this.encryptor.decrypt(row["body"] as Uint8Array)).toString("utf8")));
    return data.kind === "work" ? { title: data.title, status: String(row["status"]) } : undefined;
  }

  #existing(id: string): StoredEvent | undefined {
    const row = this.db.get<Row>("SELECT e.* FROM continuity_commands c JOIN events e ON e.id = c.event_id WHERE c.operation_id = ?", id);
    return row ? rowToEvent(row) : undefined;
  }
  #same(event: StoredEvent, value: WorkCommand): StoredEvent {
    if (event.type !== "continuity.recorded" || event.payload.algorithm !== this.encryptor.algo) throw new Error("Invalid continuity operation");
    const plaintext = Buffer.from(this.encryptor.decrypt(Buffer.from(event.payload.ciphertext, "base64"))).toString("utf8");
    if (plaintext !== canonicalJson(value)) throw new Error("Operation ID reused with different content");
    return event;
  }
}
