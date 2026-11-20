/**
 * Q1 on screen: the question card's row from `ask.opened`/`ask.answered` (and no second step for the ask_user call), the
 * gates' rows, the assumption row and its change, a mid-work message shown as the person's own row, the queue's order
 * and timing words, what the work stopped for, the three lines on coming back, and the card's status words.
 */
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { Timeline, type AskRow, type AssumptionRow } from "./timeline";
import { awaySummary } from "./away";
import { statusLine, defaultLine } from "../frame/Ask";
import { queueLabel, whenWords } from "../frame/Composer";
import { waitingCount } from "../frame/Decisions";
import { takesMidWork } from "./models";

let seq = 0;
const SID = "01JAAAAAAAAAAAAAAAAAAAAAAA";
function ev(type: string, payload: unknown, extra: Partial<StoredEvent> = {}): StoredEvent {
  return { id: `E${String(seq).padStart(25, "0")}`, sessionId: SID, seq: seq++, type, v: 1, ts: new Date(1_700_000_000_000 + seq * 1000).toISOString(), turnId: "T", stepId: null, parentId: null, payload, checksum: "x", ...extra } as StoredEvent;
}
const created = () => ev("session.created", { environmentId: SID, folders: ["C:/p"], title: "t", mode: "manual", modelId: "m1" });
const question = { id: "q1", text: "Which database should the app use?", options: [{ label: "SQLite", consequence: "Nothing to install." }, { label: "Postgres", consequence: "Needs a server." }], recommended: 0, reason: "Nothing to install.", reversible: false };

describe("Q1 on screen", () => {
  it("a card is one row (the ask_user step is hidden), answered in place; what the work stopped for clears when it moves", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("message.user", { text: "Set up", attachments: [], lang: "en" }),
      ev("tool.call.requested", { callId: "a1", tool: "ask_user", input: {}, modelId: "m1" }, { stepId: "S1" }),
      ev("ask.opened", { askId: "K1", callId: "a1", title: "The database", questions: [question], going: true, blocks: ["s1"], others: 2 }, { stepId: "S1" }),
      ev("work.waiting", { kind: "question", text: "Which database should the app use?" }),
    ]);
    expect(t.rows.filter((r) => r.kind === "tool")).toHaveLength(0);
    const row = t.rows.find((r): r is AskRow => r.kind === "ask")!;
    expect(row).toMatchObject({ askId: "K1", going: true, others: 2 });
    expect(statusLine(row)).toBe("The work goes on meanwhile: 2 other steps in progress, the ones that need this wait.");
    expect(t.stoppedFor).toMatchObject({ kind: "question" });
    t.apply(ev("ask.answered", { askId: "K1", answers: [{ questionId: "q1", text: "SQLite", option: 0 }], by: "user", remember: true, memoryIds: ["M1"] }));
    const answered = t.rows.find((r): r is AskRow => r.kind === "ask")!;
    expect(answered.answered).toMatchObject({ by: "user", remember: true, remembered: 1 });
    expect(statusLine(answered)).toMatch(/remembers it for this project/);
    expect(t.stoppedFor).toBeUndefined();
    expect(statusLine({ going: false, others: 0 })).toBe("The work has stopped: it waits for your answer.");
    expect(statusLine({ going: false, others: 0, answered: { by: "default", answers: [], remember: false, remembered: 0 } })).toMatch(/Nobody answered in time/);
    expect(defaultLine({ defaultAt: new Date(2026, 10, 20, 14, 5).toISOString(), questions: [question] })).toBe("If nobody answers by 14:05, Cairn goes on with the recommended answer; you can still change it after.");
  });

  it("the gates' rows, an assumption and its change, and a mid-work message shown as the person's row", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("ask.gated", { callId: "a1", gate: "answered_before", question: "Which package manager?", text: "pnpm", memoryId: "M", answeredOn: "2026-11-19" }),
      ev("ask.gated", { callId: "a2", gate: "look_first", question: "Is there a config?", text: "Look first." }),
      ev("assumption.made", { assumptionId: "A1", callId: "a3", question: "Tabs or spaces?", assumed: "Spaces", reason: "The project uses spaces.", options: ["Spaces", "Tabs"], tasks: [] }),
      ev("assumption.changed", { assumptionId: "A1", to: "Tabs" }),
      ev("queue.added", { queueId: "Q1", text: "Make it red.", when: "now" }),
      ev("queue.removed", { queueId: "Q1", reason: "sent" }),
      ev("midwork.delivered", { what: "message", ids: ["Q1"], text: "[A message from the person…]" }),
    ]);
    const notices = t.rows.filter((r) => r.kind === "notice").map((r) => (r.kind === "notice" ? r.text : ""));
    expect(notices[0]).toBe("Not asked: you answered this before (2026-11-19). “Which package manager?” → pnpm");
    expect(notices[1]).toMatch(/files can answer “Is there a config\?”/);
    expect(t.rows.find((r): r is AssumptionRow => r.kind === "assumption")).toMatchObject({ assumed: "Spaces", changedTo: "Tabs" });
    expect(t.rows.find((r) => r.kind === "user")).toMatchObject({ text: "Make it red.", midwork: "now" });
  });

  it("the queue keeps its order through moves and edits, and says when each is read", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("queue.added", { queueId: "A", text: "one" }),
      ev("queue.added", { queueId: "B", text: "two", when: "now", held: "This model does not take a message while it works." }),
      ev("queue.changed", { queueId: "B", index: 0 }),
      ev("queue.changed", { queueId: "A", text: "one, edited", when: "stop" }),
    ]);
    expect(t.queue.map((q) => q.text)).toEqual(["two", "one, edited"]);
    expect(whenWords(t.queue[0]!)).toBe("When this task ends (this model takes no message mid-work)");
    expect(whenWords(t.queue[1]!)).toBe("Stops the current step, read at once");
    expect(whenWords({ when: "after" })).toBe("When this task ends");
    expect(whenWords({ when: "now" })).toBe("At the model's next step");
    // A "Tell it now" message is read first: it says "Soon"; the ones read when the task ends are numbered among themselves.
    const q = [{ when: "after" as const }, { when: "now" as const }, { when: "after" as const }];
    expect(q.map((_, i) => queueLabel(q, i))).toEqual(["Next", "Soon", "2."]);
  });

  it("coming back: what happened, what is left, what is needed; nothing new, no summary", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("message.user", { text: "Go", attachments: [], lang: "en" }),
      ev("tasklist.changed", { items: [{ id: "s1", text: "Choose the database", state: "pending" }, { id: "s2", text: "Write the README", state: "in_progress" }, { id: "s3", text: "Tests", state: "completed" }], inProgressId: "s2" }),
    ]);
    const seen = t.lastSeq;
    expect(awaySummary(t, seen)).toBeUndefined();
    t.applyAll([
      ev("tool.call.requested", { callId: "c1", tool: "write_file", input: { path: "README.md" }, modelId: "m1" }, { stepId: "S2" }),
      ev("file.changed", { path: "README.md", beforeHash: null, afterHash: "a".repeat(64), added: 3, removed: 0 }, { stepId: "S2" }),
      ev("tool.result", { callId: "c1", ok: true, output: "ok", durationMs: 1 }, { stepId: "S2" }),
      ev("tool.call.requested", { callId: "a1", tool: "ask_user", input: {}, modelId: "m1" }, { stepId: "S3" }),
      ev("ask.opened", { askId: "K1", callId: "a1", title: "The database", questions: [question], going: true, blocks: ["s1"], others: 1 }, { stepId: "S3" }),
    ]);
    const s = awaySummary(t, seen)!;
    expect(s.happened).toBe("While you were away: 1 step ran, 1 file changed.");
    expect(s.left).toBe("Left: 2 steps of 3 left (now: “Write the README”).");
    expect(s.decision).toBe("Needs you: an answer to “The database”; the work goes on meanwhile.");
    expect(s.needed).toBe(true);
  });

  it("a model takes a message mid-work by its measured switch, else by tier (strong yes, fast and unknown no)", () => {
    expect(takesMidWork({ tier: "strong" })).toBe(true);
    expect(takesMidWork({ tier: "frontier" })).toBe(true);
    expect(takesMidWork({ tier: "fast" })).toBe(false);
    expect(takesMidWork({ tier: "unknown" })).toBe(false);
    expect(takesMidWork({ tier: "fast", working: { openQuestion: true, assumptions: true, midWorkMessages: true, by: "bench" } })).toBe(true);
  });

  it("the sidebar counts what waits for the person, never an assumption", () => {
    const d = (kind: "question" | "permission" | "hold" | "assumption") => ({ sessionId: SID, sessionTitle: "t", kind, id: "x", text: "x", stopped: kind !== "assumption", at: "" });
    expect(waitingCount([d("question"), d("assumption"), d("permission"), d("hold")])).toBe(3);
  });
});
