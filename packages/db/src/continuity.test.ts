import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ContinuityStore, type ContinuityRevisionInput } from "./continuity.js";
import { EventStore } from "./event-store.js";
import { migrate } from "./migrate.js";
import { createRepositories } from "./repositories.js";
import { createAesGcmEncryptor } from "./secrets.js";
import { openDatabase, type CairnDatabase } from "./sqlite.js";
import { ulid } from "./ulid.js";
import { ClassificationQueue } from "./classification.js";
import { ContinuityWorkStore } from "./continuity-work.js";
import { rebuildContinuity } from "./continuity-rebuild.js";

const dirs: string[] = [];
const connections: CairnDatabase[] = [];
afterEach(() => {
  for (const db of connections.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("background classification", () => {
  it("resumes a partially projected response without calling the classifier again", async () => {
    const f = fixture();
    const source = f.events.append(f.session.id, { type: "message.user", payload: { text: "Maybe", attachments: [], lang: "en" } });
    const queue = new ClassificationQueue(f.db, f.encryption);
    queue.enqueue(source.id, f.project.id);
    f.db.exec("CREATE TRIGGER test_interrupt BEFORE INSERT ON continuity_revisions WHEN NEW.state = 'question' BEGIN SELECT RAISE(ABORT, 'interrupted'); END;");
    await expect(queue.runNext(async () => [{ text: "Suggestion", state: "suggestion" }, { text: "Question", state: "question" }])).rejects.toThrow(/interrupted/);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_revisions")?.["n"]).toBe(1);
    f.db.exec("DROP TRIGGER test_interrupt");
    await expect(queue.runNext(async () => { throw new Error("must not call again"); })).resolves.toBe(true);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_revisions")?.["n"]).toBe(2);
    expect(f.db.get("SELECT attempts FROM continuity_classification_jobs")?.["attempts"]).toBe(1);
  });
  it("retries failures and applies only validated proposals once", async () => {
    const f = fixture();
    const source = f.events.append(f.session.id, { type: "message.user", payload: { text: "Maybe choose SQLite", attachments: [], lang: "en" } });
    const queue = new ClassificationQueue(f.db, f.encryption);
    expect(() => queue.enqueue(source.id, ulid())).toThrow(/outside the project/);
    queue.enqueue(source.id, f.project.id);
    queue.enqueue(source.id, f.project.id);
    await expect(queue.runNext(async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(await queue.runNext(async () => [])).toBe(false);
    f.db.run("UPDATE continuity_classification_jobs SET started_at = ?", "2000-01-01T00:00:00Z");
    await expect(queue.runNext(async (data) => {
      expect(data.label).toBe("memory_data");
      return [{ text: "Consider SQLite", state: "suggestion" }, { text: "Which database?", state: "question" }];
    })).resolves.toBe(true);
    expect(f.db.all("SELECT state, source_kind FROM continuity_revisions ORDER BY state")).toEqual([
      { state: "question", source_kind: "model_proposed" }, { state: "suggestion", source_kind: "model_proposed" },
    ]);
    await expect(queue.runNext(async () => [])).resolves.toBe(false);
    expect(f.db.get("SELECT attempts, status FROM continuity_classification_jobs")).toEqual({ attempts: 2, status: "completed" });
  });

  it("rejects output that tries to confirm a fact", async () => {
    const f = fixture();
    const source = f.events.append(f.session.id, { type: "message.user", payload: { text: "Maybe", attachments: [], lang: "en" } });
    const queue = new ClassificationQueue(f.db, f.encryption);
    queue.enqueue(source.id, f.project.id);
    await expect(queue.runNext(async () => [{ text: "approved", state: "confirmed" }])).rejects.toThrow();
    expect(f.db.get("SELECT count(*) AS n FROM continuity_revisions")?.["n"]).toBe(0);
  });

  it("limits admissions and discards results when access changes or a job is removed", async () => {
    const f = fixture();
    const first = f.events.append(f.session.id, { type: "message.user", payload: { text: "One", attachments: [], lang: "en" } });
    const second = f.events.append(f.session.id, { type: "message.user", payload: { text: "Two", attachments: [], lang: "en" } });
    const queue = new ClassificationQueue(f.db, f.encryption);
    queue.enqueue(first.id, f.project.id);
    queue.enqueue(second.id, f.project.id);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_classification_jobs")?.["n"]).toBe(1);
    let resolve!: (value: unknown) => void;
    let allowed = true;
    const running = queue.runNext(() => new Promise((done) => { resolve = done; }), () => allowed);
    allowed = false;
    resolve([{ text: "candidate", state: "suggestion" }]);
    await expect(running).rejects.toThrow(/unavailable/);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_revisions")?.["n"]).toBe(0);
    allowed = true;
    f.db.run("UPDATE continuity_classification_jobs SET started_at = ?", "2000-01-01T00:00:00Z");
    const deleted = queue.runNext(() => new Promise((done) => { resolve = done; }), () => allowed);
    f.db.run("DELETE FROM continuity_classification_jobs");
    resolve([{ text: "candidate", state: "suggestion" }]);
    await expect(deleted).rejects.toThrow(/lease/);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_revisions")?.["n"]).toBe(0);
  });
});

describe("durable work", () => {
  it("refuses successful evidence for a stale dependent step but completes unaffected work", () => {
    const f = fixture();
    const start = f.events.append(f.session.id, { type: "message.user", payload: { text: "Start synthetic work", attachments: [], lang: "en" } });
    const confirmation = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "Synthetic option A" } });
    const decision = { ...record(f, confirmation), text: "Synthetic option A" };
    f.store.recordRevision(decision);
    const unaffected = { ...record(f, confirmation), text: "Synthetic option A" };
    f.store.recordRevision(unaffected);
    const store = new ContinuityWorkStore(f.db, f.encryption);
    const evidence = f.events.append(f.session.id, { type: "tool.result", payload: { callId: "synthetic-success", ok: true, output: "Synthetic result", durationMs: 1 } });
    const setup = (title: string) => {
      const workId = ulid();
      const stepId = ulid();
      const attemptId = ulid();
      const base = { sessionId: f.session.id, projectId: f.project.id, sourceEventId: start.id, workId };
      store.apply({ ...base, operationId: ulid(), kind: "work", title });
      store.apply({ ...base, operationId: ulid(), kind: "step", stepId, ordinal: 0, title, dependencies: [] });
      store.apply({ ...base, operationId: ulid(), kind: "attempt", stepId, attemptId });
      return { base, stepId, attemptId };
    };
    const dependent = setup("Dependent");
    const independent = setup("Independent");
    store.apply({ ...dependent.base, operationId: ulid(), kind: "pin", stepId: dependent.stepId, entityId: decision.entityId, revision: 1 });
    store.apply({ ...independent.base, operationId: ulid(), kind: "pin", stepId: independent.stepId, entityId: unaffected.entityId, revision: 1 });
    const revised = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "Synthetic option B" } });
    f.store.recordRevision({ ...decision, operationId: ulid(), revision: 2, sourceEventId: revised.id, confirmedAt: revised.ts, text: "Synthetic option B" });
    const before = f.events.count(f.session.id);
    expect(() => store.apply({ ...dependent.base, sourceEventId: evidence.id, operationId: ulid(), kind: "finishAttempt", stepId: dependent.stepId, attemptId: dependent.attemptId, result: "completed" })).toThrow(/stale inputs/);
    expect(() => store.apply({ ...dependent.base, sourceEventId: evidence.id, operationId: ulid(), kind: "complete", stepId: dependent.stepId })).toThrow(/stale inputs/);
    expect(f.events.count(f.session.id)).toBe(before);
    expect(store.state(f.project.id, dependent.base.workId)?.steps[0]).toMatchObject({ status: "open", attempts: [{ status: "running" }] });
    store.apply({ ...dependent.base, sourceEventId: evidence.id, operationId: ulid(), kind: "finishAttempt", stepId: dependent.stepId, attemptId: dependent.attemptId, result: "interrupted" });
    store.apply({ ...independent.base, sourceEventId: evidence.id, operationId: ulid(), kind: "finishAttempt", stepId: independent.stepId, attemptId: independent.attemptId, result: "completed" });
    store.apply({ ...independent.base, sourceEventId: evidence.id, operationId: ulid(), kind: "complete", stepId: independent.stepId });
    expect(store.state(f.project.id, independent.base.workId)?.steps[0]?.status).toBe("completed");
    const dependentState = store.state(f.project.id, dependent.base.workId);
    rebuildContinuity(f.db, f.encryption);
    expect(store.state(f.project.id, dependent.base.workId)).toEqual(dependentState);
    expect(store.state(f.project.id, independent.base.workId)?.steps[0]?.status).toBe("completed");
  });
  it("reopens completed and open steps with pinned revisions and stale dependencies", () => {
    const f = fixture();
    const start = f.events.append(f.session.id, { type: "message.user", payload: { text: "Start this work", attachments: [], lang: "en" } });
    const confirmation = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "SQLite" } });
    const decision = record(f, confirmation);
    f.store.recordRevision(decision);
    const work = new ContinuityWorkStore(f.db, f.encryption);
    const workId = ulid();
    const firstId = ulid();
    const secondId = ulid();
    const base = { sessionId: f.session.id, projectId: f.project.id, sourceEventId: start.id, workId };
    const startWork = { ...base, operationId: ulid(), kind: "work" as const, title: "Research" };
    expect(work.apply(startWork).id).toBe(work.apply(startWork).id);
    work.apply({ ...base, operationId: ulid(), kind: "step", stepId: firstId, ordinal: 0, title: "Research", dependencies: [] });
    work.apply({ ...base, operationId: ulid(), kind: "step", stepId: secondId, ordinal: 1, title: "Implement", dependencies: [firstId] });
    const attemptId = ulid();
    const checkpointId = ulid();
    work.apply({ ...base, operationId: ulid(), kind: "attempt", stepId: firstId, attemptId });
    expect(() => work.apply({ ...base, operationId: ulid(), kind: "attempt", stepId: firstId, attemptId: ulid() })).toThrow();
    work.apply({ ...base, operationId: ulid(), kind: "checkpoint", stepId: firstId, attemptId, checkpointId, text: "Research saved" });
    work.apply({ ...base, operationId: ulid(), kind: "pin", stepId: firstId, entityId: decision.entityId, revision: 1 });
    const evidence = f.events.append(f.session.id, { type: "tool.result", payload: { callId: "research", ok: true, output: "report", durationMs: 1 } });
    expect(() => work.apply({ ...base, operationId: ulid(), sourceEventId: evidence.id, kind: "complete", stepId: secondId })).toThrow(/Dependencies/);
    const completed = { ...base, operationId: ulid(), sourceEventId: evidence.id, kind: "complete" as const, stepId: firstId };
    work.apply({ ...base, operationId: ulid(), sourceEventId: evidence.id, kind: "finishAttempt", stepId: firstId, attemptId, result: "completed" });
    expect(work.apply(completed).id).toBe(work.apply(completed).id);
    const concurrent = openDatabase(f.path);
    connections.push(concurrent);
    const before = f.events.count(f.session.id);
    expect(() => new ContinuityWorkStore(concurrent, f.encryption).apply({ ...completed, operationId: ulid() })).toThrow(/not open/);
    expect(f.events.count(f.session.id)).toBe(before);
    const next = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "Postgres" } });
    f.store.recordRevision({ ...decision, operationId: ulid(), revision: 2, sourceEventId: next.id, confirmedAt: next.ts, text: "Postgres" });
    const reopened = openDatabase(f.path);
    connections.push(reopened);
    const state = new ContinuityWorkStore(reopened, f.encryption).state(f.project.id, workId)!;
    expect(state.steps.map((s) => s.status)).toEqual(["completed", "open"]);
    expect(state.steps[0]!.evidenceEventId).toBe(evidence.id);
    expect(state.steps[0]!.attempts[0]).toMatchObject({ id: attemptId, status: "completed", checkpoints: [{ id: checkpointId, data: { text: "Research saved" } }] });
    expect(state.steps[0]!.inputs).toEqual([{ entityId: decision.entityId, revision: 1, stale: true }]);
    expect(state.steps[1]!.inputs).toEqual([]);
    expect(state.steps[1]!.dependencies).toEqual([firstId]);
    expect(new ContinuityWorkStore(reopened, f.encryption).state(ulid(), workId)).toBeUndefined();
    const count = f.events.count(f.session.id);
    expect(rebuildContinuity(f.db, f.encryption)).toBeGreaterThan(0);
    expect(work.state(f.project.id, workId)).toEqual(state);
    expect(f.events.count(f.session.id)).toBe(count);
    expect(f.events.verifyIntegrity(f.session.id).ok).toBe(true);
  });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "cairn-continuity-"));
  dirs.push(dir);
  const path = join(dir, "db.sqlite");
  const db = openDatabase(path);
  connections.push(db);
  migrate(db);
  const repos = createRepositories(db);
  const project = repos.environments.create({ name: "project" });
  const session = repos.sessions.create({ title: "session", environmentId: project.id, mode: "manual", modelId: "m" });
  const events = new EventStore(db);
  const encryption = createAesGcmEncryptor(Buffer.alloc(32, 17));
  return { path, db, project, session, events, encryption, store: new ContinuityStore(db, encryption) };
}

function record(f: ReturnType<typeof fixture>, source: ReturnType<EventStore["append"]>): ContinuityRevisionInput {
  return { operationId: ulid(), sessionId: f.session.id, projectId: f.project.id, entityId: ulid(), sourceEventId: source.id,
    revision: 1, kind: "decision", sourceKind: "user_confirmed", state: "confirmed", observedAt: null,
    confirmedAt: source.ts, effectiveFrom: null, effectiveUntil: null, text: "SQLite", originalTimeWording: null, timezone: null };
}

describe("continuity revisions", () => {
  it("selects a temporary decision only during its effective interval", () => {
    const f = fixture();
    const a = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "SQLite" } });
    const old = { ...record(f, a), effectiveFrom: "2020-01-01T00:00:00Z" };
    f.store.recordRevision(old);
    const b = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "Postgres" } });
    f.store.recordRevision({ ...old, operationId: ulid(), revision: 2, sourceEventId: b.id, confirmedAt: b.ts, text: "Postgres", effectiveFrom: "2026-01-01T00:00:00Z", effectiveUntil: "2026-02-01T00:00:00Z" });
    expect(f.store.readEffectiveDecision(f.project.id, old.entityId, "2025-01-01T00:00:00Z")?.value.text).toBe("SQLite");
    expect(f.store.readEffectiveDecision(f.project.id, old.entityId, "2025-01-01T00:00:00Z", "2025-01-01T00:00:00Z")).toBeUndefined();
    expect(f.store.readEffectiveDecision(f.project.id, old.entityId, "2026-01-15T00:00:00Z")?.value.text).toBe("Postgres");
    expect(f.store.readEffectiveDecision(f.project.id, old.entityId, "2026-02-01T00:00:00Z")?.value.text).toBe("SQLite");
    const expiry = new EventStore(f.db, { now: () => "2026-01-20T00:00:00Z" }).append(f.session.id, { type: "message.user", payload: { text: "The temporary period ended.", attachments: [], lang: "en" } });
    f.store.expireRevision(f.project.id, old.entityId, 2, expiry.id);
    f.store.expireRevision(f.project.id, old.entityId, 2, expiry.id);
    expect(f.store.readEffectiveDecision(f.project.id, old.entityId, "2026-01-19T00:00:00Z")?.value.text).toBe("Postgres");
    expect(f.store.readEffectiveDecision(f.project.id, old.entityId, "2026-01-20T00:00:00Z")?.value.text).toBe("SQLite");
    rebuildContinuity(f.db, f.encryption);
    expect(f.store.readEffectiveDecision(f.project.id, old.entityId, "2026-01-20T00:00:00Z")?.value.text).toBe("SQLite");
  });
  it("keeps an explicit confirmation encrypted, immediately readable, idempotent and durable", () => {
    const f = fixture();
    const source = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "SQLite" } });
    const input = record(f, source);
    const first = f.store.recordRevision(input);
    expect(f.store.recordRevision(input).id).toBe(first.id);
    expect(() => f.store.recordRevision({ ...input, text: "Other" })).toThrow(/different content/);
    expect(f.store.readRevision(f.project.id, input.entityId)?.value).toEqual(input);
    expect(f.store.readRevision(ulid(), input.entityId)).toBeUndefined();
    const row = f.db.get("SELECT body FROM continuity_revisions");
    expect(Buffer.from(row!["body"] as Uint8Array).includes(Buffer.from("SQLite"))).toBe(false);
    const reopened = openDatabase(f.path);
    connections.push(reopened);
    const secondWriter = new ContinuityStore(reopened, f.encryption);
    expect(secondWriter.recordRevision(input).id).toBe(first.id);
    expect(secondWriter.readRevision(f.project.id, input.entityId)?.value).toEqual(input);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_revisions")?.["n"]).toBe(1);
    expect(f.events.verifyIntegrity(f.session.id).ok).toBe(true);
  });

  it("rejects tentative text as confirmation without appending a partial event", () => {
    const f = fixture();
    const source = f.events.append(f.session.id, { type: "message.user", payload: { text: "Maybe SQLite?", attachments: [], lang: "en" } });
    const before = f.events.count(f.session.id);
    expect(() => f.store.recordRevision(record(f, source))).toThrow(/explicit matching confirmation/);
    expect(f.events.count(f.session.id)).toBe(before);
  });

  it("rejects secret-shaped content before it reaches the encrypted projection", () => {
    const f = fixture();
    const source = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "SQLite" } });
    const before = f.events.count(f.session.id);
    expect(() => f.store.recordRevision({ ...record(f, source), text: "sk-" + "a".repeat(30) })).toThrow(/secret-shaped/);
    expect(f.events.count(f.session.id)).toBe(before);
  });

  it("preserves prior revisions and time wording without refreshing observation time", () => {
    const f = fixture();
    const a = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "SQLite" } });
    const first = { ...record(f, a), observedAt: "2026-12-01T10:00:00Z", originalTimeWording: "yesterday", timezone: "Asia/Tehran" };
    f.store.recordRevision(first);
    const b = f.events.append(f.session.id, { type: "architecture.decided", payload: { outcome: "decided", chosen: "Postgres" } });
    const second = { ...first, operationId: ulid(), revision: 2, sourceEventId: b.id, text: "Postgres", confirmedAt: b.ts, observedAt: null };
    f.store.recordRevision(second);
    expect(f.store.readRevision(f.project.id, first.entityId, 1)?.value).toEqual(first);
    expect(f.store.readRevision(f.project.id, first.entityId)?.value).toEqual(second);
  });

  it("stores report passages with exact offsets and several shared topics across revisions", () => {
    const f = fixture();
    const source = f.events.append(f.session.id, { type: "tool.result", payload: { callId: "report", ok: true, output: "first report", durationMs: 1 } });
    const input: ContinuityRevisionInput = { ...record(f, source), kind: "artifact", state: "observed", sourceKind: "tool_observed", confirmedAt: null,
      text: "first report", observedAt: "2026-12-01T10:00:00Z", topics: ["research", "database"], passages: [{ start: 0, end: 5, text: "first" }] };
    f.store.recordRevision(input);
    const next = f.events.append(f.session.id, { type: "tool.result", payload: { callId: "report2", ok: true, output: "second report", durationMs: 1 } });
    const updated = { ...input, operationId: ulid(), revision: 2, sourceEventId: next.id, text: "second report", passages: [{ start: 0, end: 6, text: "second" }] };
    f.store.recordRevision(updated);
    expect(f.store.readRevision(f.project.id, input.entityId, 1)?.value).toEqual(input);
    expect(f.store.readRevision(f.project.id, input.entityId)?.value).toEqual(updated);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_topics")?.["n"]).toBe(2);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_topic_links")?.["n"]).toBe(4);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_passages")?.["n"]).toBe(2);
    expect(rebuildContinuity(f.db, f.encryption)).toBe(2);
    expect(f.store.readRevision(f.project.id, input.entityId, 1)?.value).toEqual(input);
    expect(f.db.get("SELECT count(*) AS n FROM continuity_topic_links")?.["n"]).toBe(4);
    expect(() => f.store.recordRevision({ ...updated, operationId: ulid(), revision: 3, passages: [{ start: 0, end: 5, text: "wrong" }] })).toThrow(/offsets/);
  });
});
