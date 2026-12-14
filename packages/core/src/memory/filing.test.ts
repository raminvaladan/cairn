/** M1: the filing step's signals, by code from events (pure: no database, no model). */
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { fileWindow, personSignals } from "./filing.js";
import { overlap, pathsIn, terms } from "./text.js";
import { GENERAL_RULES, NEW_REQUESTS, SOFT_CORRECTIONS, STANDING_IN_REQUEST, TASK_CORRECTIONS, TASK_INSTRUCTIONS } from "../__test__/memory-samples.js";

let seq = 0;
const ev = (type: string, payload: unknown, turnId: string | null = "T1"): StoredEvent => ({ id: `E${String(++seq).padStart(25, "0")}`, sessionId: "S", seq, type, v: 1, ts: "2026-11-14T10:00:00.000Z", turnId, stepId: null, parentId: null, payload, checksum: "" }) as unknown as StoredEvent;

describe("M1 filing signals", () => {
  it("reads a correction in English and in Persian only after a model reply; a task's correction is the project's, a general rule the person's", () => {
    expect(personSignals("No, not like that: use single quotes.", { afterModel: true, eventId: "e" })[0]).toMatchObject({ type: "correction", layer: "project", origin: "person", strength: 2 });
    expect(personSignals("نه، این‌طوری نه. همیشه از تب استفاده کن.", { afterModel: true, eventId: "e" })[0]).toMatchObject({ type: "correction", layer: "person", strength: 3 });
    expect(personSignals("No, src/app.ts must always keep the old export.", { afterModel: true, eventId: "e" })[0]).toMatchObject({ type: "correction", layer: "project" });
    // The first message of a session is a task, not a correction.
    expect(personSignals("No tests yet; add a parser.", { afterModel: false, eventId: "e" }).map((c) => c.type)).not.toContain("correction");
  });

  it(`a task's correction (${TASK_CORRECTIONS.length} sentences) is filed in the project at strength 2, never the person`, () => {
    for (const t of TASK_CORRECTIONS) expect(personSignals(t, { afterModel: true, eventId: "e" }), t).toEqual([expect.objectContaining({ type: "correction", layer: "project", strength: 2 })]);
  });

  it(`a correction worded as a general rule (${GENERAL_RULES.length} sentences) is filed in the person layer at strength 3`, () => {
    for (const t of GENERAL_RULES) expect(personSignals(t, { afterModel: true, eventId: "e" }), t).toEqual([expect.objectContaining({ type: "correction", layer: "person", strength: 3, how: expect.stringContaining("general rule") })]);
  });

  it(`"Actually," and "Instead," open a new request (${NEW_REQUESTS.length} sentences): no correction; with a negation or the model's work (${SOFT_CORRECTIONS.length}) they are one`, () => {
    for (const t of NEW_REQUESTS) expect(personSignals(t, { afterModel: true, eventId: "e" }).filter((c) => c.type === "correction"), t).toEqual([]);
    for (const t of SOFT_CORRECTIONS) expect(personSignals(t, { afterModel: true, eventId: "e" })[0]?.type, t).toBe("correction");
  });

  it("finds a decision with its reason, a forbidden thing, a preference and a location", () => {
    const d = personSignals("We'll use Postgres because the team runs it.", { afterModel: false, eventId: "e" });
    expect(d[0]).toMatchObject({ type: "decision", layer: "project", detail: "Reason: because the team runs it." });
    expect(personSignals("Don't touch the lockfile.", { afterModel: false, eventId: "e" })[0]).toMatchObject({ type: "forbidden", layer: "project" });
    expect(personSignals("I prefer short commit messages.", { afterModel: false, eventId: "e" })[0]).toMatchObject({ type: "preference", layer: "person" });
    expect(personSignals("The routes are in src/routes/index.ts.", { afterModel: false, eventId: "e" })[0]).toMatchObject({ type: "location", links: [{ kind: "file", value: "src/routes/index.ts" }] });
    expect(personSignals("همیشه پیام کامیت را کوتاه بنویس.", { afterModel: false, eventId: "e" })[0]).toMatchObject({ type: "preference" });
  });

  it("a command that failed then a related one that worked; a lesson rated; a refusal with words; a revert and a comment", () => {
    seq = 0;
    const events = [
      ev("session.created", { environmentId: "X", folders: [], title: "t", mode: "manual", modelId: "m" }, null),
      ev("message.user", { text: "Run the tests.", attachments: [], lang: "en" }),
      ev("turn.started", { trigger: "user" }),
      ev("tool.call.requested", { callId: "c1", tool: "run_command", input: { command: "npm test" }, modelId: "m" }),
      ev("tool.result", { callId: "c1", ok: false, exitCode: 1, output: "npm ERR! Missing script: test\n", durationMs: 1 }),
      ev("tool.call.requested", { callId: "c2", tool: "run_command", input: { command: "pnpm test" }, modelId: "m" }),
      ev("tool.result", { callId: "c2", ok: true, exitCode: 0, output: "ok", durationMs: 1 }),
      ev("lesson.applied", { lessonNumber: "L-AB12", trigger: "error", stepId: null, title: "Use pnpm", rule: "If npm says missing script, use pnpm." }),
      ev("proof.card", { files: [], checks: [{ kind: "tests", result: { ok: true, passed: 4, failed: 0, skipped: 0 }, command: "pnpm test", exitCode: 0 }], build: { ok: true }, verdict: "done" }),
      ev("lesson.rated", { lessonNumber: "L-AB12", helped: true }),
      ev("tool.call.requested", { callId: "c3", tool: "run_command", input: { command: "rm -rf dist" }, modelId: "m" }),
      ev("permission.answered", { callId: "c3", decision: "deny", by: "user", remember: false, words: "Never delete dist, the deploy reads it." }),
      ev("file.reverted", { path: "src/a.ts", scope: "file", beforeHash: null, afterHash: null }, null),
      ev("comment.added", { commentId: "k", path: "src/b.ts", line: 3, side: "new", excerpt: "let x = 1", text: "Use const here.", }, null),
      ev("turn.ended", { reason: "stop", steps: 3 }),
    ];
    const r = fileWindow({ events, afterSeq: -1 });
    const byType = (t: string) => r.candidates.filter((c) => c.type === t);
    expect(byType("command")[0]).toMatchObject({ layer: "project", origin: "tool", fact: "`pnpm test` works here; `npm test` failed.", detail: expect.stringContaining("Missing script") });
    expect(byType("lesson")[0]).toMatchObject({ origin: "mcp", fact: expect.stringContaining("Validated UpFork lesson L-AB12"), detail: expect.stringContaining("pnpm test, exit 0, 4 passed, 0 failed"), sourceEventId: expect.any(String) });
    expect(byType("forbidden")[0]).toMatchObject({ origin: "person", layer: "project", fact: "Never delete dist, the deploy reads it." });
    expect(r.candidates.filter((c) => c.type === "correction").map((c) => c.how)).toEqual(["a change you reverted", "a comment you made on a line of a change"]);
    expect(byType("task")[0]).toMatchObject({ layer: "history", fact: "Task: Run the tests." });
    expect(r.corrected).toBe(true);
    // Nothing from a tool's output enters the person layer.
    expect(r.candidates.filter((c) => c.layer === "person")).toEqual([]);
  });

  it("refuses to retain a helpful lesson rating without applied-source and green proof evidence", () => {
    seq = 0;
    const events = [
      ev("message.user", { text: "Fix the parser test.", attachments: [], lang: "en" }),
      ev("lesson.applied", { lessonNumber: "L-AB12", trigger: "error", stepId: null, title: "Use pnpm", rule: "Use pnpm for tests." }),
      ev("proof.card", { files: [], checks: [{ kind: "tests", result: { ok: false, passed: 0, failed: 1, skipped: 0 }, command: "pnpm test", exitCode: 1 }], build: "not_run", verdict: "failed" }),
      ev("lesson.rated", { lessonNumber: "L-AB12", helped: true }),
    ];
    expect(fileWindow({ events, afterSeq: -1 }).candidates.filter((candidate) => candidate.type === "lesson")).toEqual([]);
  });

  it("does not borrow a later unrelated green turn to validate an earlier lesson", () => {
    seq = 0;
    const events = [
      ev("message.user", { text: "Fix the parser test.", attachments: [], lang: "en" }, "T1"),
      ev("lesson.applied", { lessonNumber: "L-AB12", trigger: "error", stepId: null, title: "Use pnpm", rule: "Use pnpm for tests." }, "T1"),
      ev("proof.card", { files: [], checks: [{ kind: "tests", result: { ok: false, passed: 0, failed: 1, skipped: 0 }, command: "pnpm test", exitCode: 1 }], build: "not_run", verdict: "failed" }, "T1"),
      ev("message.user", { text: "Unrelated task.", attachments: [], lang: "en" }, "T2"),
      ev("proof.card", { files: [], checks: [{ kind: "tests", result: { ok: true, passed: 9, failed: 0, skipped: 0 }, command: "pnpm test", exitCode: 0 }], build: { ok: true }, verdict: "done" }, "T2"),
      ev("lesson.rated", { lessonNumber: "L-AB12", applicationTurnId: "T1", helped: true }, "T1"),
    ];
    expect(fileWindow({ events, afterSeq: -1 }).candidates.filter((candidate) => candidate.type === "lesson")).toEqual([]);
  });

  it("keeps provenance from the exact applied lesson turn when the same lesson number appears again", () => {
    seq = 0;
    const events = [
      ev("message.user", { text: "Fix the generated module check.", attachments: [], lang: "en" }, "T1"),
      ev("lesson.applied", { lessonNumber: "L-AB12", trigger: "error", stepId: null, title: "Create the missing module", rule: "Generate src/generated.ts before checking.", page: "https://upfork.dev/lessons/L-AB12", trust: "confirmed" }, "T1"),
      ev("proof.card", { files: [], checks: [{ kind: "tests", result: { ok: true, passed: 1, failed: 0, skipped: 0 }, command: "pnpm test", exitCode: 0 }], build: { ok: true }, verdict: "done" }, "T1"),
      ev("lesson.applied", { lessonNumber: "L-AB12", trigger: "preflight", stepId: null, title: "Different later title", rule: "Use a different approach.", page: "https://upfork.dev/lessons/other", trust: "doubtful" }, "T2"),
      ev("lesson.rated", { lessonNumber: "L-AB12", applicationTurnId: "T1", helped: true }, "T1"),
    ];
    const lesson = fileWindow({ events, afterSeq: -1 }).candidates.find((candidate) => candidate.type === "lesson");
    expect(lesson?.fact).toContain("Generate src/generated.ts before checking.");
    expect(lesson?.fact).not.toContain("Use a different approach");
    expect(lesson?.detail).toContain("Create the missing module");
    expect(lesson?.detail).toContain("https://upfork.dev/lessons/L-AB12, trust confirmed");
    expect(lesson?.detail).not.toContain("Different later title");
    expect(lesson?.detail).not.toContain("trust doubtful");
    expect(lesson?.sourceEventId).toBe(events[1]!.id);
  });

  it("normalises words the same way for filing and search", () => {
    expect(terms("Migrations ran")).toEqual(expect.arrayContaining(["migration"]));
    expect(terms("كتاب")).toEqual(terms("کتاب"));
    expect(overlap("Always use npm for installs", "Always use pnpm for installs, not npm")).toBeGreaterThanOrEqual(0.4);
    expect(pathsIn("see src/x.ts and 1.2.3 and e.g. foo")).toEqual(["src/x.ts"]);
    // B1: a name with more than one dot is whole (before, "test/stats.test.js" was read as "test/stats.test", so the
    // task's record named a file that does not exist and went stale at once: found by the B1 loop proof).
    expect(pathsIn("the tests in test/stats.test.js pass, and vite.config.mts.")).toEqual(["test/stats.test.js", "vite.config.mts"]);
  });
});

describe("B1: a task's own instruction is not a standing rule", () => {
  const task = (text: string, more: StoredEvent[] = []) => {
    seq = 0;
    return fileWindow({
      events: [
        ev("session.created", { environmentId: "X", folders: [], title: "t", mode: "manual", modelId: "m" }, null),
        ev("turn.started", { trigger: "user" }),
        ev("message.user", { text, attachments: [], lang: "en" }),
        ev("message.model.completed", { text: "Done." }),
        ev("turn.ended", { reason: "stop", steps: 1 }),
        ...more,
      ],
      afterSeq: -1,
    });
  };

  it(`said inside the task's request (${TASK_INSTRUCTIONS.length} sentences, English and Persian): kept with the task's record in history, never the project or the person`, () => {
    for (const { text, said } of TASK_INSTRUCTIONS) {
      const r = task(text);
      expect(r.candidates.filter((c) => c.layer !== "history"), text).toEqual([]);
      const record = r.candidates.filter((c) => c.layer === "history");
      expect(record, text).toEqual([expect.objectContaining({ type: "task", detail: expect.stringContaining(`Said for that task only: "${said}"`) })]);
    }
  });

  it(`worded as a general rule or naming the whole project (${STANDING_IN_REQUEST.length} sentences): a standing project rule, as before`, () => {
    for (const { text, said } of STANDING_IN_REQUEST) {
      const r = task(text);
      expect(r.candidates.filter((c) => c.type === "forbidden"), text).toEqual([expect.objectContaining({ layer: "project", fact: said, origin: "person" })]);
      expect(r.candidates.find((c) => c.type === "task")!.detail, text).not.toContain("Said for that task only");
    }
  });

  it("a correction typed after a model reply keeps M1's rule; the next task's own request is again that task's", () => {
    seq = 0;
    const r = fileWindow({
      events: [
        ev("session.created", { environmentId: "X", folders: [], title: "t", mode: "manual", modelId: "m" }, null),
        ev("turn.started", { trigger: "user" }, "T1"),
        ev("message.user", { text: "Build the parser.", attachments: [], lang: "en" }, "T1"),
        ev("message.model.completed", { text: "Built." }, "T1"),
        ev("turn.ended", { reason: "stop", steps: 1 }, "T1"),
        ev("turn.started", { trigger: "user" }, "T2"),
        ev("message.user", { text: "Don't change the tests.", attachments: [], lang: "en" }, "T2"),
        ev("message.model.completed", { text: "Ok." }, "T2"),
        ev("turn.ended", { reason: "stop", steps: 1 }, "T2"),
        ev("turn.started", { trigger: "user" }, "T3"),
        ev("message.user", { text: "Add a median function. Do not edit the fixtures.", attachments: [], lang: "en" }, "T3"),
        ev("turn.ended", { reason: "stop", steps: 1 }, "T3"),
      ],
      afterSeq: -1,
    });
    // "Don't change the tests." after the model's reply is a correction of the work: the project's (D-M1-15, unchanged).
    expect(r.candidates.filter((c) => c.layer !== "history").map((c) => `${c.layer}/${c.type}/${c.fact}`)).toEqual(["project/correction/Don't change the tests."]);
    expect(r.candidates.filter((c) => c.type === "task").map((c) => c.detail?.startsWith("Said for that task only") ?? false)).toEqual([false, false, true]);
  });

  it("personSignals without `opening` is M1's rule unchanged", () => {
    expect(personSignals("Do not change the tests.", { afterModel: false, eventId: "e" })[0]).toMatchObject({ type: "forbidden", layer: "project" });
    const taskOnly: string[] = [];
    expect(personSignals("Do not change the tests.", { afterModel: false, eventId: "e", opening: true, taskOnly })).toEqual([]);
    expect(taskOnly).toEqual(["Do not change the tests."]);
  });
});
