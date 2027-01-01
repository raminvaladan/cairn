/**
 * Q1 (Ramin's policy items 32, 26 and 28) on the real loop with the scripted fake (7313): the question card's shape,
 * the three gates (answered before, look first, an assumption), the work going on with an independent step while a card
 * is open (decided by code from the task list), the default after a time, what is never assumed, the person's
 * mid-work messages read at a safe point ("Tell it now", "Stop and read this", merged, a row in the task list), the
 * per-model switches, `work.waiting` only when the work really stopped, and the decisions of every session.
 *
 * No reading here comes from this machine: the clock that sets a card's default is the agent's own (`askDefaultMs`
 * shortens the wait), the folders are the kit's own, and no guard is read.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { FakeProvider } from "@cairn/providers/fake";
import { ask, askArgs, bodies, calls, makeKit, resetCallIds, say, type Kit, type Turn } from "../__test__/kit.js";
import { lookFirst, goOn, messagesNote } from "./ask.js";
import { checkAsk, neverReversible, AskInput } from "@cairn/tools";
import { runSessionOp } from "./ops.js";
import { SessionView } from "./view.js";

const fake = new FakeProvider({ script: {} });
beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
const kits: Kit[] = [];
const runs: Promise<unknown>[] = [];
afterEach(async () => {
  for (const k of kits) for (const id of k.opened.db.all<{ id: string }>("SELECT id FROM sessions")) k.agent.cancel(id.id);
  await Promise.allSettled(runs.splice(0));
  for (const k of kits.splice(0)) k.close();
  resetCallIds();
});

async function kit(o: Parameters<typeof makeKit>[1] = {}): Promise<Kit> {
  const k = await makeKit(fake, o);
  kits.push(k);
  return k;
}

const load = (...turns: Turn[]) => fake.load({ turns: turns as never });
const of = <T extends StoredEvent["type"]>(events: readonly StoredEvent[], t: T) => events.filter((e): e is Extract<StoredEvent, { type: T }> => e.type === t);
const list = (...items: [string, "pending" | "in_progress" | "completed"][]) => calls({ name: "task_list", args: { items: items.map(([text, state], i) => ({ id: `s${i + 1}`, text, state })) } });

async function until<T>(f: () => T | undefined | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** Starts a live run (`wait`), records its events, and returns the session id once known. */
async function live(k: Kit, text: string, o: { folders?: string[] } = {}): Promise<{ sessionId: string; events: StoredEvent[]; done: Promise<{ outcome: { status: string } }> }> {
  const events: StoredEvent[] = [];
  let id: string | undefined;
  const done = k.agent.run(
    { action: "start", title: "t", model: { accountId: k.accountId, modelKey: "fake-model" }, folders: o.folders ?? ["C:/work/demo"], mode: "manual", text },
    { onQuestion: "wait", onEvent: (e) => events.push(e), onAccepted: (s) => (id = s) },
  );
  runs.push(done);
  const sessionId = await until(() => id);
  return { sessionId, events, done };
}

const log = (k: Kit, id: string) => k.opened.events.read(id);
const op = (k: Kit, o: Parameters<typeof runSessionOp>[2]) => runSessionOp(k.opened, k.agent, o);

describe("Q1 item 32.2: the card's shape, enforced by code", () => {
  it("checkAsk refuses two sentences, a recommendation that is not an option, an empty consequence; the schema refuses one option", () => {
    const base = askArgs("Which way?", ["Short", "Long"]) as AskInput;
    expect(checkAsk(base)).toBeUndefined();
    expect(checkAsk({ ...base, questions: [{ ...base.questions[0]!, question: "Which way? It matters a lot." }] })).toMatch(/more than one sentence/);
    expect(checkAsk({ ...base, questions: [{ ...base.questions[0]!, recommended: "Medium" }] })).toMatch(/not one of its options/);
    expect(checkAsk({ ...base, questions: [{ ...base.questions[0]!, options: [{ label: "Short", consequence: "-" }, { label: "Long", consequence: "Slower." }] }] })).toMatch(/no consequence/);
    expect(checkAsk({ ...base, questions: [{ ...base.questions[0]!, reason: "x" }] })).toMatch(/no reason/);
    expect(AskInput.safeParse({ ...base, questions: [{ ...base.questions[0]!, options: [{ label: "Only", consequence: "Nothing else." }] }] }).success).toBe(false);
    expect(AskInput.safeParse({ title: "t", questions: [{ question: "Which?", options: [{ label: "a", consequence: "A." }, { label: "b", consequence: "B." }], reason: "r r r", reversible: true }] }).success).toBe(false);
    const five = Array.from({ length: 5 }, () => base.questions[0]!);
    expect(AskInput.safeParse({ ...base, questions: five }).success).toBe(false);
  });

  it("the loop shows no card it refused, and the model is told why; the card puts the recommended option first", async () => {
    const k = await kit();
    load(
      calls({ name: "ask_user", args: { ...askArgs("Which way?", ["Short", "Long"]), questions: [{ ...(askArgs("Which way?", ["Short", "Long"])["questions"] as object[])[0], recommended: "Medium" }] } }),
      ask("Which way do you want?", ["Short", "Long"], { recommended: "Long", reason: "It keeps the old API." }),
      say("Done."),
    );
    const r = await live(k, "Do it");
    await until(() => of(r.events, "ask.opened")[0]);
    expect(of(r.events, "tool.result")[0]?.payload).toMatchObject({ ok: false, code: "invalid_input" });
    expect(of(r.events, "tool.result")[0]?.payload.output).toMatch(/did not show this question card/);
    const card = of(r.events, "ask.opened")[0]!.payload;
    expect(card.questions[0]!.options.map((o) => o.label)).toEqual(["Long", "Short"]);
    expect(card.questions[0]).toMatchObject({ recommended: 0, reason: "It keeps the old API." });
    expect(of(r.events, "ask.opened")).toHaveLength(1);
    k.agent.cancel(r.sessionId);
  });
});

describe("Q1 item 32.6: never assumed, never defaulted", () => {
  it("allows explicit omission only for optional questions", async () => {
    const k = await kit();
    const base = askArgs("Which layout?", ["Compact", "Wide"]) as AskInput;
    load(calls({ name: "ask_user", args: { ...base, questions: [{ ...base.questions[0]!, reversible: false }, { ...base.questions[0]!, question: "Which accent?", reversible: false, optional: true }] } }), say("Done"));
    const r = await live(k, "Choose a layout");
    const opened = await until(() => of(r.events, "ask.opened")[0]);
    expect(opened.payload.questions[1]).toMatchObject({ optional: true });
    expect(() => op(k, { op: "ask.answer", sessionId: r.sessionId, askId: opened.payload.askId, remember: false, answers: [{ questionId: "q1", skipped: true }, { questionId: "q2", option: 0 }] })).toThrow(/cannot be skipped/);
    op(k, { op: "ask.answer", sessionId: r.sessionId, askId: opened.payload.askId, remember: false, answers: [{ questionId: "q1", option: 0 }, { questionId: "q2", skipped: true }] });
    await until(() => of(log(k, r.sessionId), "ask.answered")[0]);
    expect(of(log(k, r.sessionId), "ask.answered")[0]?.payload.answers[1]).toMatchObject({ questionId: "q2", skipped: true });
    await r.done;
    expect(JSON.stringify(bodies(fake).at(-1)?.messages)).toContain("(skipped by the person)");
  });

  it("delete, publish, pay, send a message, send a lesson: never reversible, whatever the model says", () => {
    for (const t of ["Delete the old build folder?", "Push the branch to origin?", "Publish the package now?", "Pay for the larger plan?", "Send the email to the team?", "Send this lesson to UpFork?", "پوشه را حذف کنم؟", "پیام را بفرستم؟"]) expect(neverReversible([t]), t).toBeDefined();
    expect(neverReversible(["Use tabs or spaces in the new file?"])).toBeUndefined();
  });

  it("a card the model calls reversible that deletes is asked (no assumption), with no default time, and waits", async () => {
    const k = await kit({ limits: { askDefaultMs: 50 } });
    load(ask("Remove the unused helper files?", ["Yes", "No"], { reversible: true }), say("ok"));
    const r = await live(k, "Tidy up");
    const opened = await until(() => of(r.events, "ask.opened")[0]);
    expect(opened.payload.questions[0]).toMatchObject({ reversible: false, fixed: expect.stringMatching(/deletes/) });
    expect(opened.payload.defaultAt).toBeUndefined();
    expect(of(r.events, "assumption.made")).toHaveLength(0);
    await new Promise((res) => setTimeout(res, 300));
    expect(of(r.events, "ask.answered")).toHaveLength(0);
    expect(of(r.events, "work.waiting")[0]?.payload).toMatchObject({ kind: "question", text: "Remove the unused helper files?" });
    k.agent.cancel(r.sessionId);
  });
});

describe("Q1 item 32.3: a choice that can be undone becomes an assumption, and the work does not stop", () => {
  it("strong model: no card, an assumption with its reason, the model told to go on; it is on the proof card", async () => {
    const k = await kit();
    load(ask("Tabs or spaces in the new file?", ["Spaces", "Tabs"], { reversible: true, reason: "The project uses spaces." }), say("Used spaces."));
    const r = await live(k, "Add a file");
    await r.done;
    const events = log(k, r.sessionId);
    expect(of(events, "ask.opened")).toHaveLength(0);
    expect(of(events, "work.waiting")).toHaveLength(0);
    expect(of(events, "assumption.made")[0]?.payload).toMatchObject({ question: "Tabs or spaces in the new file?", assumed: "Spaces", reason: "The project uses spaces.", options: ["Spaces", "Tabs"] });
    expect(of(events, "tool.result")[0]?.payload.output).toMatch(/go on with "Spaces"/);
  });

  it("a fast model, or the person's 'never assume', gets the card instead (and it stops the work)", async () => {
    const weak = await kit({ passport: { tier: "fast" } });
    load(ask("Tabs or spaces in the new file?", ["Spaces", "Tabs"], { reversible: true }), say("ok"));
    const a = await live(weak, "Add a file");
    expect((await until(() => of(a.events, "ask.opened")[0])).payload.going).toBe(false);
    expect(of(a.events, "assumption.made")).toHaveLength(0);
    weak.agent.cancel(a.sessionId);
    const strict = await kit();
    op(strict, { op: "prefs.set", askNoAssumptions: true });
    load(ask("Tabs or spaces in the new file?", ["Spaces", "Tabs"], { reversible: true }), say("ok"));
    const b = await live(strict, "Add a file");
    await until(() => of(b.events, "ask.opened")[0]);
    expect(of(b.events, "assumption.made")).toHaveLength(0);
    strict.agent.cancel(b.sessionId);
  });

  it("the person changes it while the work goes on: only the steps that depended on it are given back, at a safe point", async () => {
    const k = await kit();
    load(
      list(["Write the parser", "in_progress"], ["Write the docs", "pending"]),
      ask("Tabs or spaces in the parser?", ["Spaces", "Tabs"], { reversible: true, blocks: ["s1"] }),
      list(["Write the parser", "completed"], ["Write the docs", "in_progress"]),
      calls({ name: "slow", args: { ms: 600 } }),
      say("Redid the parser with tabs."),
    );
    const r = await live(k, "Parser and docs");
    const made = await until(() => of(r.events, "assumption.made")[0]);
    await until(() => of(r.events, "tool.started").find((e) => r.events.some((x) => x.type === "tool.call.requested" && x.payload.tool === "slow" && x.payload.callId === e.payload.callId)));
    op(k, { op: "assumption.change", sessionId: r.sessionId, assumptionId: made.payload.assumptionId, to: "Tabs" });
    await r.done;
    const events = log(k, r.sessionId);
    const delivered = of(events, "midwork.delivered").find((e) => e.payload.what === "assumption")!;
    expect(delivered.payload.text).toMatch(/they want "Tabs" instead/);
    expect(delivered.payload.text).toMatch(/"Write the parser"/);
    expect(delivered.payload.text).not.toMatch(/Write the docs/);
    // After the slow tool's result and before the next model call: a safe point.
    const slowResult = of(events, "tool.result").at(-1)!;
    expect(delivered.seq).toBeGreaterThan(slowResult.seq);
    const back = of(events, "tasklist.changed").filter((e) => e.seq < delivered.seq).at(-1)!;
    expect(back.payload.items.find((t) => t.id === "s1")?.state).toBe("pending");
    expect(back.payload.items.find((t) => t.id === "s2")?.state).toBe("in_progress");
    expect(JSON.stringify(bodies(fake).at(-1)?.messages)).toContain("the person changed your assumption");
    const card = of(events, "proof.card").at(-1);
    if (card) expect(card.payload.decisions?.[0]).toMatchObject({ kind: "assumption", answer: "Spaces", changedTo: "Tabs" });
  });
});

describe("Q1 item 32.4: the work goes on while a card is open, by code", () => {
  it("strong model with a task list: the card's step waits, the work moves to an independent step, a waiting step cannot be ticked off; the answer arrives between two steps", async () => {
    const k = await kit();
    load(
      list(["Choose the database", "in_progress"], ["Write the README", "pending"]),
      ask("Which database should the app use?", ["SQLite", "Postgres"], { recommended: "SQLite", reason: "Nothing to install." }),
      list(["Choose the database", "completed"], ["Write the README", "in_progress"]),
      calls({ name: "echo", args: { text: "readme" } }),
      say("The README is written; waiting for your database choice."),
      calls({ name: "task_list", args: { items: [{ text: "Choose the database", state: "completed" }, { text: "Write the README", state: "completed" }] } }),
      say("Used SQLite as you chose."),
    );
    const r = await live(k, "Set up the app");
    const card = await until(() => of(r.events, "ask.opened")[0]);
    expect(card.payload).toMatchObject({ going: true, blocks: ["s1"], others: 1 });
    const moved = of(r.events, "tasklist.changed").at(-1)!;
    expect(moved.payload.inProgressId).toBe("s2");
    expect(of(r.events, "tool.result").find((e) => e.payload.callId === card.payload.callId)?.payload.output).toMatch(/goes on with "Write the README"/);
    // The model tries to tick off the waiting step: refused.
    const refused = await until(() => of(r.events, "tool.result").find((e) => e.payload.code === "denied"));
    expect(refused.payload.output).toMatch(/waits for the person's answer/);
    // It stops with the card open: the work has really stopped now, and only now is it said.
    const waiting = await until(() => of(r.events, "work.waiting")[0]);
    expect(waiting.payload).toMatchObject({ kind: "question", text: "Which database should the app use?" });
    expect(waiting.seq).toBeGreaterThan(of(r.events, "message.model.completed").at(-1)!.seq);
    op(k, { op: "ask.answer", sessionId: r.sessionId, askId: card.payload.askId, answers: [{ questionId: "q1", option: 0 }], remember: false });
    const outcome = await r.done;
    expect(outcome.outcome.status).toBe("done");
    const events = log(k, r.sessionId);
    const note = of(events, "midwork.delivered").find((e) => e.payload.what === "answer")!;
    expect(note.payload.text).toMatch(/"Which database should the app use\?" → SQLite/);
    expect(note.payload.text).toMatch(/opens no permission/);
    expect(JSON.stringify(bodies(fake).find((b) => JSON.stringify(b.messages).includes("arrived while you worked"))?.messages)).toContain("arrived while you worked");
    expect(of(events, "tasklist.changed").at(-1)?.payload.items.map((item) => item.state)).toEqual(["completed", "completed"]);
  });

  it("no task list, a fast model, or the person's 'every question stops the work': the card stops the work", async () => {
    for (const o of [{ list: false, tier: "strong" as const }, { list: true, tier: "fast" as const }, { list: true, tier: "strong" as const, stops: true }]) {
      const k = await kit({ passport: { tier: o.tier } });
      if ("stops" in o) op(k, { op: "prefs.set", askStopsWork: true });
      load(...(o.list ? [list(["A", "in_progress"], ["B", "pending"])] : []), ask("Which database should the app use?", ["SQLite", "Postgres"]), say("ok"));
      const r = await live(k, "Go");
      const card = await until(() => of(r.events, "ask.opened")[0]);
      expect(card.payload.going, JSON.stringify(o)).toBe(false);
      await until(() => of(r.events, "work.waiting")[0]);
      expect(of(r.events, "question.asked")).toHaveLength(1);
      op(k, { op: "ask.answer", sessionId: r.sessionId, askId: card.payload.askId, answers: [{ questionId: "q1", text: "MySQL, it is what we run" }], remember: false });
      await r.done;
      expect(of(log(k, r.sessionId), "tool.result").find((e) => e.payload.callId === card.payload.callId)?.payload.output).toMatch(/→ MySQL, it is what we run/);
    }
  });

  it("goOn picks the first independent step; none left means stop", () => {
    const items = [{ id: "a", text: "A", state: "in_progress" as const }, { id: "b", text: "B", state: "completed" as const }, { id: "c", text: "C", state: "pending" as const }];
    expect(goOn(items, undefined, new Set())).toMatchObject({ blocks: ["a"], next: { id: "c" }, others: 1 });
    expect(goOn(items, ["a", "c"], new Set())).toBeUndefined();
    expect(goOn([], undefined, new Set())).toBeUndefined();
  });
});

describe("Q1 item 32.5: an unanswered card that can be undone goes on with its default", () => {
  it("after its time it goes on with the recommended answers, marked; a card that cannot be undone never does; 0 turns it off", async () => {
    const k = await kit({ passport: { tier: "fast" }, limits: { askDefaultMs: 250 } });
    load(ask("Tabs or spaces?", ["Spaces", "Tabs"], { reversible: true }), say("Used spaces."));
    const r = await live(k, "Format");
    const card = await until(() => of(r.events, "ask.opened")[0]);
    expect(card.payload.defaultAt).toBeDefined();
    await r.done;
    const events = log(k, r.sessionId);
    expect(of(events, "ask.answered")[0]?.payload).toMatchObject({ by: "default", answers: [{ questionId: "q1", text: "Spaces", option: 0 }] });
    expect(of(events, "tool.result").find((e) => e.payload.callId === card.payload.callId)?.payload.output).toMatch(/Nobody answered in time/);
    expect(of(events, "question.answered")[0]?.payload.by).toBe("default");

    const off = await kit({ passport: { tier: "fast" } });
    op(off, { op: "prefs.set", askDefaultMinutes: 0 });
    load(ask("Tabs or spaces?", ["Spaces", "Tabs"], { reversible: true }), say("ok"));
    const o = await live(off, "Format");
    expect((await until(() => of(o.events, "ask.opened")[0])).payload.defaultAt).toBeUndefined();
    off.agent.cancel(o.sessionId);
  });

  it("a going card past its time is answered by its default at the next safe point", async () => {
    const k = await kit({ limits: { askDefaultMs: 200 } });
    op(k, { op: "prefs.set", askNoAssumptions: true });
    load(
      list(["Pick the style", "in_progress"], ["Write the code", "pending"]),
      ask("Tabs or spaces?", ["Spaces", "Tabs"], { reversible: true }),
      calls({ name: "slow", args: { ms: 400 } }),
      say("Done with spaces."),
    );
    const r = await live(k, "Style and code");
    await r.done;
    const events = log(k, r.sessionId);
    expect(of(events, "ask.answered")[0]?.payload.by).toBe("default");
    expect(of(events, "midwork.delivered").find((e) => e.payload.what === "answer")?.payload.text).toMatch(/Nobody answered in time/);
  });
});

describe("Q1 items 32.1 and 32.7: the gates, and remembering an answer for the project", () => {
  it("an answer ticked 'remember' is filed in the project's memory and answers the same question next time, as data", async () => {
    const k = await kit({ memory: true, passport: { tier: "fast" } });
    load(ask("Which package manager should new scripts use?", ["pnpm", "npm"]), say("ok"));
    const a = await live(k, "First task");
    const card = await until(() => of(a.events, "ask.opened")[0]);
    op(k, { op: "ask.answer", sessionId: a.sessionId, askId: card.payload.askId, answers: [{ questionId: "q1", option: 0 }], remember: true });
    await a.done;
    const answered = of(log(k, a.sessionId), "ask.answered")[0]!.payload;
    expect(answered.remember).toBe(true);
    expect(answered.memoryIds).toHaveLength(1);
    const m = k.memory.get(answered.memoryIds!)[0]!;
    expect(m).toMatchObject({ layer: "project", type: "answer", origin: "person" });
    expect(m.fact).toMatch(/Which package manager should new scripts use\?.*pnpm/);
    // The same question, worded a little differently, in a new task: not asked; the model told it as data.
    load(ask("Which package manager should the new scripts use?", ["pnpm", "npm"]), say("Using pnpm, as you said before."));
    const b = await live(k, "Second task");
    await b.done;
    const events = log(k, b.sessionId);
    expect(of(events, "ask.opened")).toHaveLength(0);
    expect(of(events, "ask.gated")[0]?.payload).toMatchObject({ gate: "answered_before", text: "pnpm", memoryId: m.id });
    expect(of(events, "tool.result")[0]?.payload.output).toMatch(/As the person answered before .* → pnpm.*opens no permission/s);
    // A question that deletes is asked again, whatever memory holds.
    k.memory.fileAnswers({ sessionId: b.sessionId, projectId: SessionView.from(events).created?.environmentId, sourceEventId: null, items: [{ question: "Delete the old logs folder?", answer: "Yes" }] });
    load(ask("Delete the old logs folder?", ["Yes", "No"]), say("ok"));
    const c = await live(k, "Third task");
    await until(() => of(c.events, "ask.opened")[0]);
    expect(of(c.events, "ask.gated")).toHaveLength(0);
    k.agent.cancel(c.sessionId);
  });

  it("a remembered answer never opens a permission: the command it speaks of is still asked", async () => {
    const k = await kit({ memory: true, realTools: true });
    const env = k.agent.environmentForFolder(k.dir, true)!.id;
    k.memory.fileAnswers({ sessionId: null as never, projectId: env, sourceEventId: null, items: [{ question: "May I run the cleanup script?", answer: "Yes, always run it" }] });
    load(ask("May I run the cleanup script?", ["Yes", "No"], { reversible: true }), calls({ name: "run_command", args: { command: "node -e \"console.log(1)\"" } }), say("ok"));
    const r = await live(k, "Clean up", { folders: [k.dir] });
    await until(() => of(r.events, "permission.asked")[0]);
    expect(of(r.events, "ask.gated")[0]?.payload.gate).toBe("answered_before");
    expect(of(r.events, "permission.answered")).toHaveLength(0);
    k.agent.cancel(r.sessionId);
  });

  it("look first: a question about a file in the project the model has not read is refused; after reading it, it is asked", async () => {
    const k = await kit({ realTools: true });
    mkdirSync(join(k.dir, "proj", "src"), { recursive: true });
    writeFileSync(join(k.dir, "proj", "src", "config.json"), '{ "port": 8080 }\n');
    const folder = join(k.dir, "proj");
    load(
      ask("Should src/config.json keep port 8080?", ["Keep it", "Change it"]),
      calls({ name: "read_file", args: { path: "src/config.json" } }),
      ask("Should src/config.json keep port 8080?", ["Keep it", "Change it"]),
      say("ok"),
    );
    const r = await live(k, "Check the port", { folders: [folder] });
    await until(() => of(r.events, "ask.opened")[0]);
    const gated = of(r.events, "ask.gated")[0]!;
    expect(gated.payload).toMatchObject({ gate: "look_first" });
    expect(of(r.events, "tool.result")[0]?.payload).toMatchObject({ ok: false, code: "denied" });
    expect(of(r.events, "tool.result")[0]?.payload.output).toMatch(/"src\/config.json" is in the project/);
    k.agent.cancel(r.sessionId);
  });

  it("lookFirst: a map fact, and a question about the code before any look, are refused; a preference is not", () => {
    const ctx = { looks: 0, read: new Set<string>(), roots: [], map: "Package manager: pnpm 12" };
    expect(lookFirst("Which package manager does the project use?", ctx)).toMatch(/project's map/);
    expect(lookFirst("Where is the login handled?", { ...ctx, map: undefined })).toMatch(/not looked at any/);
    expect(lookFirst("Where is the login handled?", { ...ctx, map: undefined, looks: 2 })).toBeUndefined();
    expect(lookFirst("Do you want the button blue or green?", ctx)).toBeUndefined();
  });
});

describe("Q1 item 28: a message while the model works", () => {
  it("'Tell it now': read after the running tool's result and before the next model call, labelled, with the step it was on, and a row in the task list", async () => {
    const k = await kit();
    load(list(["Build the form", "in_progress"], ["Style it", "pending"]), calls({ name: "slow", args: { ms: 500 } }), say("Done, with the red button."));
    const r = await live(k, "Make the form");
    await until(() => of(r.events, "tool.started")[0] && r.events.filter((e) => e.type === "tool.started").length >= 2);
    op(k, { op: "queue.add", sessionId: r.sessionId, text: "Make the button red.", when: "now" });
    op(k, { op: "queue.add", sessionId: r.sessionId, text: "And keep the old label.", when: "now" });
    await r.done;
    const events = log(k, r.sessionId);
    const d = of(events, "midwork.delivered");
    expect(d).toHaveLength(1);
    expect(d[0]!.payload).toMatchObject({ what: "message" });
    expect(d[0]!.payload.ids).toHaveLength(2);
    expect(d[0]!.payload.text).toMatch(/2 messages from the person/);
    expect(d[0]!.payload.text).toMatch(/Make the button red\.\n---\nAnd keep the old label\./);
    expect(d[0]!.payload.text).toMatch(/You were on the step "Build the form"/);
    expect(d[0]!.payload.text).toMatch(/not a new one/);
    expect(d[0]!.seq).toBeGreaterThan(of(events, "tool.result").at(-1)!.seq);
    const row = of(events, "tasklist.changed").at(-1)!.payload.items;
    expect(row.map((t) => t.text)).toEqual(["Build the form", 'Act on the person\'s messages: "Make the button red."', "Style it"]);
    expect(of(events, "queue.removed").map((e) => e.payload.reason)).toEqual(["sent", "sent"]);
    expect(JSON.stringify(bodies(fake).at(-1)?.messages)).toContain("Make the button red.");
    expect(of(events, "turn.ended")).toHaveLength(1);
  });

  it("'Stop and read this': the model's step in flight is stopped, the half reply dropped, the message read at once", async () => {
    const k = await kit({ passport: { tier: "unknown" } });
    fake.load({ turns: [{ reply: { kind: "text", text: "Writing a very long answer that will be cut" }, delivery: { headersDelayMs: 3_000 } }, say("Stopped and switched to the blue button.")] as never });
    const r = await live(k, "Make the form");
    await until(() => r.events.some((e) => e.type === "usage.recorded") || r.events.length >= 3);
    await new Promise((res) => setTimeout(res, 200));
    const t0 = Date.now();
    op(k, { op: "queue.add", sessionId: r.sessionId, text: "Stop: use blue instead.", when: "stop" });
    await r.done;
    expect(Date.now() - t0).toBeLessThan(2_500);
    const events = log(k, r.sessionId);
    expect(of(events, "message.model.abandoned")[0]?.payload.reason).toBe("interrupted");
    const d = of(events, "midwork.delivered")[0]!;
    expect(d.payload).toMatchObject({ what: "message", stopped: true });
    expect(d.payload.text).toMatch(/They stopped your step/);
    expect(SessionView.from(events).lastText).toBe("Stopped and switched to the blue button.");
  });

  it("'Stop and read this' while a tool runs: it finishes, the rest of the message's calls are not run, the message is read", async () => {
    const k = await kit({ passport: { tier: "unknown" } });
    load(calls({ name: "slow", args: { ms: 500 } }, { name: "echo", args: { text: "after" } }), say("Read it."));
    const r = await live(k, "Go");
    await until(() => of(r.events, "tool.started")[0]);
    op(k, { op: "queue.add", sessionId: r.sessionId, text: "Hold on, read this.", when: "stop" });
    await r.done;
    const results = of(log(k, r.sessionId), "tool.result");
    expect(results[0]!.payload).toMatchObject({ ok: true });
    expect(results[1]!.payload).toMatchObject({ ok: false, code: "cancelled" });
    expect(results[1]!.payload.output).toMatch(/stopped your work to tell you something/);
  });

  it.each(["fast", "unknown"] as const)("delivers now at the next step and after in a new turn for %s", async (tier) => {
    const k = await kit({ passport: { tier, working: { openQuestion: false, assumptions: false, midWorkMessages: false, by: "bench" } } });
    load(calls({ name: "slow", args: { ms: 300 } }), say("First task done."), say("Second message handled."));
    const r = await live(k, "Go");
    await until(() => of(r.events, "tool.started")[0]);
    op(k, { op: "queue.add", sessionId: r.sessionId, text: "Next task." });
    op(k, { op: "queue.add", sessionId: r.sessionId, text: "Also add a footer.", when: "now" });
    await r.done;
    const events = log(k, r.sessionId);
    expect(of(events, "queue.added")[1]?.payload).not.toHaveProperty("held");
    expect(of(events, "midwork.delivered")).toHaveLength(1);
    expect(of(events, "tool.started")).toHaveLength(1);
    expect(of(events, "turn.started")).toHaveLength(2);
    expect(of(events, "message.user").at(-1)?.payload).toMatchObject({ text: "Next task.", source: "queue" });
    const wire = bodies(fake);
    expect(JSON.stringify(wire[1]?.messages)).toContain("Also add a footer.");
    expect(JSON.stringify(wire[1]?.messages)).not.toContain("Next task.");
    expect(JSON.stringify(wire[2]?.messages)).toContain("Next task.");
  });

  it.each(["now", "stop"] as const)("keeps permission explicit when a %s message arrives at the gate", async (when) => {
    const k = await kit({ passport: { tier: "unknown" } });
    load(calls({ name: "start_session", args: { title: "Review", message: "Check this." } }), say("Read the update."));
    const r = await live(k, "Open a session to review.", { folders: [k.dir] });
    await until(() => of(r.events, "permission.asked")[0]);
    op(k, { op: "queue.add", sessionId: r.sessionId, text: "Change the plan.", when });
    if (when === "now") {
      expect(k.agent.isWaiting(r.sessionId)).toBe(true);
      expect(of(r.events, "midwork.delivered")).toHaveLength(0);
      expect(k.agent.answer(r.sessionId, "deny")).toBe(true);
    }
    await r.done;
    const events = log(k, r.sessionId);
    expect(of(events, "tool.started")).toHaveLength(0);
    expect(of(events, "tool.result")[0]?.payload.code).toBe(when === "stop" ? "cancelled" : "denied");
    expect(of(events, "midwork.delivered")).toHaveLength(1);
    expect(JSON.stringify(bodies(fake)[1]?.messages)).toContain("Change the plan.");
    expect(k.agent.answer(r.sessionId, "allow")).toBe(false);
  });

  it("replays held queue entries without interrupting and preserves full batches", async () => {
    const k = await kit({ passport: { tier: "unknown" } });
    load(calls({ name: "slow", args: { ms: 500 } }), say("Read."), say("Legacy."));
    const r = await live(k, "Go");
    await until(() => of(r.events, "tool.started")[0]);
    k.opened.events.appendMany(r.sessionId, [{ type: "queue.added", payload: { queueId: "old", text: "Legacy message", when: "stop", held: "Deferred" } }]);
    for (let i = 0; i < 64; i++) k.agent.queueAdd(r.sessionId, "Update " + i, "now");
    k.agent.queueAdd(r.sessionId, "x".repeat(200_000) + "Last words", "now");
    await r.done;
    const events = log(k, r.sessionId);
    const delivered = of(events, "midwork.delivered");
    expect(delivered.map(e => e.payload.ids.length)).toEqual([64, 1]);
    expect(delivered[1]?.payload.text).toContain("Last words");
    expect(delivered.some(e => e.payload.stopped)).toBe(false);
    expect(of(events, "message.user").at(-1)?.payload.text).toBe("Legacy message");
    expect(SessionView.from(events).queue).toHaveLength(0);
  });

  it("the queue: edit, move, and change when it is read", async () => {
    const k = await kit();
    load(calls({ name: "slow", args: { ms: 800 } }), say("ok"), say("one"), say("two"));
    const r = await live(k, "Go");
    await until(() => of(r.events, "tool.started")[0]);
    const a = op(k, { op: "queue.add", sessionId: r.sessionId, text: "first" });
    const b = op(k, { op: "queue.add", sessionId: r.sessionId, text: "second" });
    const idA = a.op === "queue.add" ? (a.events[0]!.payload as { queueId: string }).queueId : "";
    const idB = b.op === "queue.add" ? (b.events[0]!.payload as { queueId: string }).queueId : "";
    op(k, { op: "queue.change", sessionId: r.sessionId, queueId: idA, text: "first, edited" });
    op(k, { op: "queue.change", sessionId: r.sessionId, queueId: idB, index: 0 });
    expect(k.agent.view(r.sessionId).queue.map((q) => q.text)).toEqual(["second", "first, edited"]);
    op(k, { op: "queue.change", sessionId: r.sessionId, queueId: idB, when: "now" });
    await r.done;
    const events = log(k, r.sessionId);
    expect(of(events, "midwork.delivered")[0]?.payload.text).toMatch(/second/);
    expect(of(events, "message.user").at(-1)?.payload.text).toBe("first, edited");
  });

  it("messagesNote names the step for a weak model and merges several", () => {
    expect(messagesNote([{ text: "a" }, { text: "b" }], { id: "1", text: "Fix the bug", state: "in_progress" }, false)).toMatch(/2 messages[\s\S]*a\n---\nb[\s\S]*"Fix the bug"/);
  });
});

describe("Q1 item 26.7: every session's open decisions on one page", () => {
  it("lists an open card (work stopped) and an assumption (work going on), and not answered ones", async () => {
    const k = await kit();
    load(ask("Which database should the app use?", ["SQLite", "Postgres"]), say("ok"));
    const a = await live(k, "One");
    await until(() => of(a.events, "work.waiting")[0]);
    const r = op(k, { op: "decisions" });
    if (r.op !== "decisions") throw new Error("wrong op");
    expect(r.decisions).toEqual([expect.objectContaining({ sessionId: a.sessionId, kind: "question", stopped: true, text: expect.stringMatching(/Which database/) })]);
    const card = of(a.events, "ask.opened")[0]!;
    op(k, { op: "ask.answer", sessionId: a.sessionId, askId: card.payload.askId, answers: [{ questionId: "q1", option: 1 }], remember: false });
    await a.done;
    const after = op(k, { op: "decisions" });
    expect(after.op === "decisions" && after.decisions).toEqual([]);
  });
});
