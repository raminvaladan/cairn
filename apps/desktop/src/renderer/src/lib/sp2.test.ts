/**
 * SP2 — the screen's projection of the contract: one contract row per task, replaced as the model or the person
 * changes it, waiting while Cairn holds the work, read only once the card is written; a successful criteria call is
 * the card, not a second step; the proof card's words for each criterion, each number's sample, and said apart from seen.
 */
import { describe, expect, it } from "vitest";
import type { EventPayload, StoredEvent } from "@cairn/protocol";
import { Timeline, scopeWords, type CheckRow, type ContractRow } from "./timeline";
import { sampleWords } from "../frame/ProofCard";
import { proofWords } from "../frame/Contract";

let seq = 0;
const SID = "01JAAAAAAAAAAAAAAAAAAAAAAA";
function ev(type: string, payload: unknown, extra: Partial<StoredEvent> = {}): StoredEvent {
  return { id: `E${String(seq).padStart(25, "0")}`, sessionId: SID, seq: seq++, type, v: 1, ts: new Date(1_700_000_000_000 + seq * 1000).toISOString(), turnId: "T", stepId: null, parentId: null, payload, checksum: "x", ...extra } as StoredEvent;
}
const created = () => ev("session.created", { environmentId: SID, folders: ["C:/p"], title: "t", mode: "manual", modelId: "m1" });
const c1 = { id: "c1", text: "A 10% code on a 200 cart gives 180", by: "model", proof: { test: { file: "test/discount.test.js", name: "a 10% code on a 200 cart gives 180" } } };
const c2 = { id: "c2", text: "The page says which code was used", by: "model" };

describe("ST2 model recovery on screen", () => {
  it("keeps the new model in Auto and remembers each withdrawn model after replay", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("model.switched", { from: "m1", to: "m2", by: "auto", reason: "Auto chose m2" }),
      ev("model.switched", { from: "m2", to: "m3", by: "fallback", reason: "m2 was withdrawn" }),
    ]);
    expect(t.modelId).toBe("m3");
    expect(t.autoSwitch?.to).toBe("m3");
    expect(t.replacement?.to).toBe("m3");
    expect([...t.withdrawnModels]).toEqual(["m2"]);
    t.applyAll([ev("model.switched", { from: "m3", to: "m4", by: "user", withdrawn: true, reason: "User chose m4" })]);
    expect(t.autoSwitch).toBeUndefined();
    expect(t.replacement).toBeUndefined();
    expect([...t.withdrawnModels]).toEqual(["m2", "m3"]);
  });
});

describe("SP2 on screen", () => {
  it("one contract row per task: the model's list, the wait, the person's edit replacing it, closed by the card", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("message.user", { text: "Add codes", attachments: [], lang: "en" }),
      ev("tool.call.requested", { callId: "q1", tool: "criteria", input: { criteria: [] } }, { stepId: "S1" }),
      ev("criteria.defined", { criteria: [c1, c2], by: "model", callId: "q1", wait: { reason: "This task has 4 criteria (4 or more), so it waits." } }, { stepId: "S1" }),
      ev("question.asked", { callId: "q1", question: "Is this what done means?", options: ["Start work"] }, { stepId: "S1" }),
    ]);
    const rows = t.rows.filter((r): r is ContractRow => r.kind === "contract");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ callId: "q1", wait: "This task has 4 criteria (4 or more), so it waits.", confirmed: false, closed: false });
    expect(t.waiting).toEqual({ callId: "q1", kind: "question" });
    // The criteria call's own step is the card: TimelineRows draws it only when Cairn refused it (state failed).
    expect(t.rows.find((r) => r.kind === "tool")).toMatchObject({ tool: "criteria" });

    seq = 0;
    const later = Timeline.from([
      ...[created(), ev("turn.started", { trigger: "user" }), ev("criteria.defined", { criteria: [c1, c2], by: "model", callId: "q1" })],
      ev("criteria.defined", { criteria: [c1, { ...c2, text: "Shoppers see which code was used", by: "user" }], by: "user" }),
      ev("proof.card", { files: ["src/a.js"], checks: [], build: "not_run", verdict: "not_verified" }),
      ev("turn.ended", { reason: "stop", steps: 1 }),
      ev("turn.started", { trigger: "user" }),
      ev("criteria.defined", { criteria: [c1], by: "model", callId: "q2" }),
    ]);
    const all = later.rows.filter((r): r is ContractRow => r.kind === "contract");
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ closed: true, confirmed: true, by: "user" });
    expect(all[0]!.criteria[1]).toMatchObject({ by: "user", text: "Shoppers see which code was used" });
    expect(all[1]).toMatchObject({ closed: false, callId: "q2" });
    expect(later.contract?.id).toBe(all[1]!.id);
  });

  it("a criteria run's row names its scope and keeps each test the runner reported", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("check.started", { checkId: "k1", kind: "test", command: "npm run test", round: 1, scope: "criteria", criteria: ["c1"], ran: "npm run test" }, { stepId: "S1" }),
      ev("check.result", { checkId: "k1", ok: true, exitCode: 0, counts: { passed: 4, failed: 0, skipped: 0 }, durationMs: 300, countsFound: true, unit: "tests", tests: [{ name: "a 10% code on a 200 cart gives 180", state: "passed" }] }, { stepId: "S1" }),
    ]);
    const row = t.rows.find((r): r is CheckRow => r.kind === "check")!;
    expect(row).toMatchObject({ scope: "criteria", criteria: ["c1"], tests: [{ name: "a 10% code on a 200 cart gives 180", state: "passed" }] });
    expect(scopeWords(row)).toBe("the criteria's tests");
  });

  it("the separate checker's report is a notice: agreement, a disagreement naming the criteria, or why it could not judge", () => {
    seq = 0;
    const base = { childSessionId: "01JBBBBBBBBBBBBBBBBBBBBBBB", modelId: "m1", why: "A large task (4 criteria): checked separately by default." };
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("checker.reported", { ...base, verdicts: [{ id: "c1", met: true, reason: "ok" }, { id: "c2", met: false, reason: "The error says nothing about expiry." }] }),
      ev("checker.reported", { ...base, verdicts: [{ id: "c1", met: true, reason: "ok" }, { id: "c2", met: true, reason: "ok" }] }),
      ev("checker.reported", { ...base, verdicts: [], error: "The checker's answer held no verdicts Cairn could read." }),
    ]);
    const notices = t.rows.filter((r) => r.kind === "notice").map((r) => (r as { text: string; tone: string }));
    expect(notices.map((n) => [n.tone, n.text])).toEqual([
      ["warning", "A separate checker says 1 criterion is not met (c2). Its reasons went back to the model."],
      ["success", "A separate checker agreed on all 2 criteria. It worked in a fresh session that saw the criteria, the diff and Cairn's checks, not this conversation."],
      ["warning", "The separate checker could not judge: The checker's answer held no verdicts Cairn could read."],
    ]);
  });

  it("a held timing-sensitive check is one row: held and asked, answered, released by the person or the machine", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("check.held", { kind: "test", command: "npm run test", warning: "Running on battery: timings are not trustworthy.", asked: true }),
      ev("check.hold.answered", { choice: "wait" }),
      ev("check.released", { kind: "test", by: "machine", waitedMs: 61_000 }),
      ev("turn.ended", { reason: "stop", steps: 1 }),
      ev("turn.started", { trigger: "checks_now" }),
    ]);
    const held = t.rows.filter((r) => r.kind === "held");
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ check: "test", warning: "Running on battery: timings are not trustworthy.", asked: true, choice: "wait", released: { by: "machine", waitedMs: 61_000 } });
  });

  it("the card's words: each criterion's proof, a number with its sample and conditions, and an unrecorded one marked unsupported", () => {
    expect(proofWords(c1 as never)).toBe('Proved by the test "a 10% code on a 200 cart gives 180"');
    expect(proofWords({ proof: { check: "build" } })).toBe("Proved by the build check");
    expect(proofWords({})).toBe("No check yet");
    type Line = EventPayload<"proof.card">["checks"][number];
    const line: Line = { kind: "test", result: { ok: true, passed: 4, failed: 0, skipped: 0 }, command: "npm run test", exitCode: 0, durationMs: 300, runs: 2, at: "2026-11-19T17:03:00.000Z", conditions: "on mains, CPU 12 %, 5.9 GiB free" };
    expect(sampleWords(line)).toEqual({ words: expect.stringMatching(/^2 runs in this task · the last ended at .+ · on mains, CPU 12 %, 5\.9 GiB free$/), supported: true });
    // A P8-era line has no runs, time or conditions: its time is said to be unsupported, never shown as if measured well.
    const old: Line = { kind: "test", result: { ok: true, passed: 3, failed: 0, skipped: 0 }, command: "npm run test", exitCode: 0, durationMs: 300 };
    expect(sampleWords(old)).toEqual({ words: "its conditions were not recorded, so its time is unsupported", supported: false });
    expect(sampleWords({ kind: "test", result: "not_run" })).toBeUndefined();
  });
});
