/**
 * P8 — the screen's projection of the verify loop, the proof card, learning mode, the queue and comments; the "Not
 * finished" task state of a turn that ended (defect b); and time remaining.
 */
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { Timeline, doneWords, taskState, type CheckRow, type ProofRow } from "./timeline";
import { timeRemaining } from "./remaining";
import { resultWords } from "../frame/ProofCard";

let seq = 0;
const SID = "01JAAAAAAAAAAAAAAAAAAAAAAA";
function ev(type: string, payload: unknown, extra: Partial<StoredEvent> = {}): StoredEvent {
  return { id: `E${String(seq).padStart(25, "0")}`, sessionId: SID, seq: seq++, type, v: 1, ts: new Date(1_700_000_000_000 + seq * 1000).toISOString(), turnId: "T", stepId: null, parentId: null, payload, checksum: "x", ...extra } as StoredEvent;
}
const created = () => ev("session.created", { environmentId: SID, folders: ["C:/p"], title: "t", mode: "manual", modelId: "m1" });

describe("defect b: a task the turn left in progress", () => {
  it("is running only while the turn runs; after it ends it is 'not finished', never a spinner", () => {
    expect(taskState({ state: "in_progress" }, true)).toBe("running");
    expect(taskState({ state: "in_progress" }, false)).toBe("unfinished");
    expect(taskState({ state: "completed" }, false)).toBe("done");
    expect(taskState({ state: "pending" }, false)).toBe("waiting");
  });
});

describe("the verify loop on screen", () => {
  it("done when, the check rows, feedback, the verdict notices, the card, learning and the queue", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("message.user", { text: "go", attachments: [], lang: "en" }),
      ev("done.defined", { checks: [{ kind: "typecheck", command: "npm run typecheck" }, { kind: "test", command: "npm run test" }], by: "cairn" }),
      ev("queue.added", { queueId: "q1", text: "next thing" }),
      ev("check.started", { checkId: "k1", kind: "test", command: "npm run test", round: 1 }, { stepId: "S1" }),
    ]);
    expect(t.rows.find((r) => r.kind === "notice" && r.icon === "done")).toMatchObject({ text: "Done when the type check and the tests pass." });
    expect(t.checking?.check).toBe("test");
    // Q1: each queued message also says when it is read ("after" this task, P8's queue).
    expect(t.queue).toEqual([{ queueId: "q1", text: "next thing", when: "after" }]);
    t.applyAll([
      ev("check.result", { checkId: "k1", ok: false, exitCode: 1, counts: { passed: 1, failed: 2, skipped: 0 }, durationMs: 900, unit: "tests", countsFound: true, tail: "2 failed" }, { stepId: "S1" }),
      ev("verify.ended", { round: 1, ceiling: 3, outcome: "fed_back", failed: ["test"] }),
      ev("turn.ended", { reason: "stop", steps: 1 }),
      ev("turn.started", { trigger: "check_failed" }),
      ev("message.user", { text: "[Cairn ran the checks…]", attachments: [], lang: "en", source: "checks" }),
    ]);
    const check = t.rows.find((r): r is CheckRow => r.kind === "check")!;
    expect(check).toMatchObject({ state: "failed", exitCode: 1, counts: { passed: 1, failed: 2, skipped: 0 }, round: 1 });
    expect(t.checking).toBeUndefined();
    expect(t.rows.find((r) => r.kind === "notice" && r.icon === "verify")).toMatchObject({ tone: "warning", text: "Tests failed: sent back to the model to fix (round 1 of 3)." });
    // The feedback is its own row, not a message from the person.
    expect(t.rows.filter((r) => r.kind === "user")).toHaveLength(1);
    expect(t.rows.at(-1)!.kind).toBe("feedback");
    t.applyAll([
      ev("proof.card", { files: ["src/a.ts"], checks: [{ kind: "test", result: { ok: true, passed: 3, failed: 0, skipped: 0 }, exitCode: 0, unit: "tests", countsFound: true }], build: "not_run", verdict: "done", rounds: 2, ceiling: 3 }),
      ev("message.user", { text: "explain", attachments: [], lang: "en", source: "learning" }),
      ev("message.model.completed", { messageId: "M9", modelId: "m1", stopReason: "end", content: [{ type: "text", text: "I fixed the sign." }] }, { stepId: "M9" }),
      ev("turn.ended", { reason: "stop", steps: 2 }),
      ev("turn.started", { trigger: "user" }),
      ev("queue.removed", { queueId: "q1", reason: "sent" }),
      ev("message.user", { text: "next thing", attachments: [], lang: "en", source: "queue" }),
    ]);
    expect(t.cards).toHaveLength(1);
    expect((t.rows.find((r): r is ProofRow => r.kind === "proof")!.card.verdict)).toBe("done");
    expect(t.rows.find((r) => r.kind === "assistant")).toMatchObject({ learning: true, text: "I fixed the sign." });
    expect(t.queue).toEqual([]);
    expect(t.rows.at(-1)).toMatchObject({ kind: "user", source: "queue" });
  });

  it("comments are counted until the next turn; a revert moves the Changes tab's file seq", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("comment.added", { commentId: "c", path: "a.ts", line: 3, side: "new", excerpt: "x", text: "why?" }, { turnId: null })]);
    expect(t.pendingComments).toBe(1);
    t.apply(ev("file.reverted", { path: "a.ts", scope: "hunk", hunk: 0, beforeHash: "a".repeat(64), afterHash: "b".repeat(64) }, { turnId: null }));
    expect(t.fileSeq).toBe(t.lastSeq);
    t.apply(ev("turn.started", { trigger: "continue" }));
    expect(t.pendingComments).toBe(0);
  });

  it("the card's words never turn missing counts or a skipped check into a pass", () => {
    expect(resultWords({ kind: "test", result: "not_run" })).toBe("Not run");
    expect(resultWords({ kind: "test", result: "stopped" })).toBe("Stopped before it finished");
    expect(resultWords({ kind: "test", result: { ok: true, passed: 0, failed: 0, skipped: 0 }, countsFound: false })).toBe("Passed · counts not reported");
    expect(resultWords({ kind: "typecheck", result: { ok: false, passed: 0, failed: 2, skipped: 0 }, unit: "errors", countsFound: true })).toBe("Failed · 2 errors");
    expect(resultWords({ kind: "test", result: { ok: true, passed: 3, failed: 0, skipped: 1 }, unit: "tests", countsFound: true })).toBe("3 passed · 0 failed · 1 skipped");
    expect(doneWords(["lint"], "user")).toBe("Done when lint passes (your choice).");
  });
});

describe("time remaining (principle 6)", () => {
  it("stands on finished tasks and turns only, and says so; without history it says nothing", () => {
    const now = 100_000;
    expect(timeRemaining({ tasks: [{ id: "a", text: "a", state: "pending" }], turns: [], queued: 0, now })).toBeUndefined();
    const r = timeRemaining({
      tasks: [
        { id: "a", text: "a", state: "completed", startedAt: 0, endedAt: 10_000 },
        { id: "b", text: "b", state: "in_progress", startedAt: 96_000 },
        { id: "c", text: "c", state: "pending" },
      ],
      turns: [{ steps: 2, durationMs: 60_000, cost: 0, tokensOut: 10 }],
      queued: 1,
      now,
    })!;
    // 2 tasks × 10 s − 4 s spent + 1 queued × 60 s.
    expect(r.ms).toBe(76_000);
    expect(r.basis).toBe("Estimate: 2 tasks left at this session's pace, 1 queued message at this session's turn length");
  });
});
