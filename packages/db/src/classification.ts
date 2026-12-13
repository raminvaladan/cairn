import { createHash } from "node:crypto";
import { z } from "zod";
import { assertNoSecret } from "./guard.js";
import { ContinuityStore } from "./continuity.js";
import type { Encryptor } from "./secrets.js";
import type { CairnDatabase, Row } from "./sqlite.js";
import { ulid } from "./ulid.js";

const proposals = z.array(z.strictObject({ text: z.string().min(1).max(4000), state: z.enum(["suggestion", "question"]), topics: z.array(z.string().min(1).max(100)).max(16).optional() })).max(8);
export type Classifier = (source: { label: "memory_data"; eventId: string; sessionId: string; projectId: string; modelId: string; content: string }, signal: AbortSignal) => Promise<unknown>;

// A deterministic ULID-shaped identifier makes retries of a prepared result address the same operation.
function derivedId(source: string, part: string): string {
  const bytes = createHash("sha256").update(source).update("\0").update(part).digest().subarray(0, 16);
  let value = BigInt(`0x${bytes.toString("hex")}`);
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let result = "";
  for (let i = 0; i < 26; i++) { result = alphabet[Number(value & 31n)]! + result; value >>= 5n; }
  return result;
}

/** Durable bounded queue. The caller enforces memory settings and project authorization before enqueue and run. */
export class ClassificationQueue {
  constructor(readonly db: CairnDatabase, readonly encryptor: Encryptor) {}

  enqueue(eventId: string, projectId: string): void {
    const source = this.db.get<Row>(`SELECT s.environment_id, s.id AS session_id FROM events e JOIN sessions s ON s.id = e.session_id WHERE e.id = ?`, eventId);
    if (!source || source["environment_id"] !== projectId) throw new Error("Source is outside the project");
    const now = new Date();
    const cutoff = new Date(now.getTime() - 300000).toISOString();
    // Admit one representative event per session per five minutes; a separate global limit controls provider calls.
    this.db.run(`INSERT OR IGNORE INTO continuity_classification_jobs (source_event_id, status, recorded_at)
      SELECT ?, 'pending', ? WHERE NOT EXISTS (SELECT 1 FROM continuity_classification_jobs j JOIN events e ON e.id = j.source_event_id
      WHERE e.session_id = ? AND (j.recorded_at > ? OR j.status IN ('pending','running')))`, eventId, now.toISOString(), String(source["session_id"]), cutoff);
  }

  async runNext(classify: Classifier, allowed: (projectId: string) => boolean = () => true): Promise<boolean> {
    const now = new Date();
    const token = ulid();
    const leaseUntil = new Date(now.getTime() + 60000).toISOString();
    const job = this.db.transaction(() => {
      const candidates = this.db.all<Row>(`SELECT j.source_event_id, j.result, e.session_id, e.payload, e.type, s.environment_id, s.model_id
        FROM continuity_classification_jobs j JOIN events e ON e.id = j.source_event_id JOIN sessions s ON s.id = e.session_id
        WHERE (j.attempts < 3 OR j.result IS NOT NULL) AND (j.status = 'pending' OR (j.status = 'running' AND j.lease_until <= ?))
        ORDER BY j.recorded_at, j.source_event_id LIMIT 32`, now.toISOString());
      const row = candidates.find((candidate) => typeof candidate["environment_id"] === "string" && allowed(candidate["environment_id"]));
      if (!row) return undefined;
      if (!(row["result"] instanceof Uint8Array)) {
        const cutoff = new Date(now.getTime() - 60000).toISOString();
        if (this.db.get("SELECT 1 AS recent FROM continuity_classification_jobs WHERE started_at > ? LIMIT 1", cutoff)) return undefined;
      }
      this.db.run("UPDATE continuity_classification_jobs SET status = 'running', attempts = attempts + CASE WHEN result IS NULL THEN 1 ELSE 0 END, started_at = CASE WHEN result IS NULL THEN ? ELSE started_at END, lease_until = ?, lease_token = ? WHERE source_event_id = ?", now.toISOString(), leaseUntil, token, String(row["source_event_id"]));
      return row;
    });
    if (!job) return false;
    const eventId = String(job["source_event_id"]);
    try {
      let output: z.infer<typeof proposals>;
      if (job["result"] instanceof Uint8Array) {
        output = proposals.parse(JSON.parse(Buffer.from(this.encryptor.decrypt(job["result"])).toString("utf8")));
      } else {
        const content = JSON.stringify({ type: job["type"], payload: JSON.parse(String(job["payload"])) });
        if (content.length > 16000) throw new Error("Classification source exceeds limit");
        assertNoSecret("classification source", content);
        const abort = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const raw = await Promise.race([
            classify({ label: "memory_data", eventId, sessionId: String(job["session_id"]), projectId: String(job["environment_id"]), modelId: String(job["model_id"]), content }, abort.signal),
            new Promise<never>((_, reject) => { timer = setTimeout(() => { abort.abort(); reject(new Error("Classifier timed out")); }, 30000); }),
          ]);
          output = proposals.parse(raw);
        } finally { if (timer) clearTimeout(timer); }
        assertNoSecret("classification output", output);
        const sealed = this.encryptor.encrypt(Buffer.from(JSON.stringify(output), "utf8"));
        if (!allowed(String(job["environment_id"]))) throw new Error("Project memory is unavailable");
        if (this.db.run("UPDATE continuity_classification_jobs SET result = ? WHERE source_event_id = ? AND status = 'running' AND lease_token = ? AND lease_until > ?", sealed, eventId, token, new Date().toISOString()) !== 1) throw new Error("Classification lease expired");
      }
      const store = new ContinuityStore(this.db, this.encryptor);
      for (const [i, proposal] of output.entries()) {
        store.recordRevision({ operationId: derivedId(eventId, `operation:${i}`), entityId: derivedId(eventId, `proposal:${i}`),
          sessionId: String(job["session_id"]), projectId: String(job["environment_id"]), sourceEventId: eventId,
          revision: 1, kind: "proposal", sourceKind: "model_proposed", state: proposal.state,
          observedAt: null, confirmedAt: null, effectiveFrom: null, effectiveUntil: null,
          text: proposal.text, originalTimeWording: null, timezone: null, ...(proposal.topics ? { topics: proposal.topics } : {}) }, () => {
          if (!allowed(String(job["environment_id"]))) throw new Error("Project memory is unavailable");
          const active = this.db.get<Row>("SELECT 1 AS ok FROM continuity_classification_jobs WHERE source_event_id = ? AND status = 'running' AND lease_token = ? AND lease_until > ?", eventId, token, new Date().toISOString());
          if (!active) throw new Error("Classification lease expired");
        });
      }
      if (!allowed(String(job["environment_id"]))) throw new Error("Project memory is unavailable");
      if (this.db.run("UPDATE continuity_classification_jobs SET status = 'completed', lease_until = NULL, lease_token = NULL WHERE source_event_id = ? AND lease_token = ? AND lease_until > ?", eventId, token, new Date().toISOString()) !== 1) throw new Error("Classification lease lost");
      return true;
    } catch (error) {
      this.db.run("UPDATE continuity_classification_jobs SET status = CASE WHEN attempts >= 3 AND result IS NULL THEN 'failed' ELSE 'pending' END, lease_until = NULL, lease_token = NULL WHERE source_event_id = ? AND lease_token = ?", eventId, token);
      throw error;
    }
  }
}
