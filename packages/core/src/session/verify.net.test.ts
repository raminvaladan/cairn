/**
 * P8 — the verify loop, the proof card, the Changes tab's reverts and line comments, learning mode and the queue, on
 * the real loop, tools, backup store and checks (real `node --test` processes), with the scripted fake provider.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EventPayload, StoredEvent } from "@cairn/protocol";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { KEY, allValid, bodies, calls, contract, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";
import { nodeScript, type Sample } from "../__test__/samples.js";
import { runSessionOp } from "./ops.js";

const fake = new FakeProvider({ script: {} });
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
let sample: Sample;
let kit: Kit;
let pending: ReturnType<Kit["agent"]["run"]> | undefined;
let activeId: string | undefined;

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(async () => {
  resetCallIds();
  sample = nodeScript();
  kit = await makeKit(fake, { realTools: true, shell: detectShell() });
});
afterEach(async () => {
  // A timed-out test can still have a check running with the sample as its cwd.
  if (activeId) kit.agent.cancel(activeId);
  await pending?.catch(() => undefined);
  pending = undefined;
  activeId = undefined;
  kit.close();
  sample.remove();
}, 60_000);

const op = (o: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, o);
/** How the log names a file: relative to the session's folder, with the platform's separator (P6's display form). */
const stored = (p: string): string => p.split("/").join(sep);
/** A path as it appears inside a JSON request body (backslashes escaped). */
const inJson = (p: string): string => JSON.stringify(p).slice(1, -1);
const load = (...turns: Parameters<typeof say>[0][] | ReturnType<typeof say>[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: turns as never });
const edit = (from: string, to: string) => calls({ name: "edit_file", args: { path: sample.file, old: from, new: to } });

function confirm(): void {
  const found = op({ op: "checks", folder: sample.dir });
  if (found.op !== "checks") throw new Error("wrong op");
  expect(found.checks.confirmed).toBeNull();
  expect(found.checks.detected.map((c) => ({ kind: c.kind, command: c.command }))).toEqual(sample.expected);
  const done = op({ op: "checks.confirm", folder: sample.dir, checks: found.checks.detected });
  if (done.op !== "checks.confirm") throw new Error("wrong op");
  expect(done.checks.confirmed).toHaveLength(sample.expected.length);
}

async function start(text: string, events: StoredEvent[]) {
  pending = kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode: "bypass", text }, {
    onQuestion: "stop", onAccepted: id => { activeId = id; }, onEvent: e => events.push(e),
  });
  return pending;
}

const card = (events: StoredEvent[]): EventPayload<"proof.card"> => events.filter((e) => e.type === "proof.card").at(-1)!.payload as EventPayload<"proof.card">;
const results = (events: StoredEvent[]) => events.filter((e): e is Extract<StoredEvent, { type: "check.result" }> => e.type === "check.result");

/** The test command run by hand on the final project: its real exit code. */
function realTestExit(): number {
  return spawnSync("npm run test", { cwd: sample.dir, shell: true, windowsHide: true, env: { ...process.env, CI: "1", NO_COLOR: "1" } }).status ?? -1;
}

describe("P8 verify loop and proof card (node script sample, real checks)", () => {
  it("detects the checks, defines done before work starts, catches the broken test, feeds it back, the fix passes, and the card is true", async () => {
    confirm();
    load(contract(), edit(sample.good, sample.broken), say("Done: simplified sum."), edit(sample.broken, sample.fixed), say("Fixed the sign."));
    const events: StoredEvent[] = [];
    const run = await start("Refactor sum", events);
    expect(run.outcome.status).toBe("done");
    expect(allValid(events)).toBe(true);
    // "Done" was defined by a check before the first model call.
    const defined = events.find((e) => e.type === "done.defined")!;
    const firstCall = events.find((e) => e.type === "message.model.completed")!;
    expect(defined.seq).toBeLessThan(firstCall.seq);
    expect(defined.payload).toEqual({ checks: [{ kind: "test", command: "npm run test" }], by: "cairn" });
    // Round 1 failed and was fed back; round 2 passed.
    const r = results(events);
    expect(r.map((x) => [x.payload.ok, x.payload.exitCode !== 0])).toEqual([[false, true], [true, false]]);
    expect(r[0]!.payload.counts).toEqual({ passed: sample.tests - sample.breaks, failed: sample.breaks, skipped: 0 });
    expect(r[1]!.payload.counts).toEqual({ passed: sample.tests, failed: 0, skipped: 0 });
    const feedback = events.find((e) => e.type === "message.user" && e.payload.source === "checks")!;
    expect((feedback.payload as { text: string }).text).toContain("npm run test");
    expect((feedback.payload as { text: string }).text).toMatch(/2 failed and 1 passed/);
    // The model's next request carried the failure.
    expect(bodies(fake).some((b) => JSON.stringify(b.messages).includes("(round 1)"))).toBe(true);
    // The card: every line matches what ran.
    const c = card(events);
    expect(c.verdict).toBe("done");
    expect(c.files).toEqual([stored(sample.file)]);
    // Broken then fixed: the file ends as it began, so the task's real diff is empty.
    expect(c.fileStats).toEqual([{ path: stored(sample.file), added: 0, removed: 0 }]);
    expect(c.rounds).toBe(2);
    expect(c.checks).toHaveLength(1);
    const line = c.checks[0]!;
    expect(line.kind).toBe("test");
    expect(line.command).toBe("npm run test");
    expect(line.result).toEqual({ ok: true, passed: 3, failed: 0, skipped: 0 });
    expect(line.exitCode).toBe(0);
    expect(line.seq).toBe(r[1]!.seq);
    expect(realTestExit()).toBe(line.exitCode);
    expect(c.build).toBe("not_run");
  });

  // P13 (D-P13-05): no ceiling any more; the same failure three rounds in a row is "no progress", and the card says failed.
  it("when the fix never comes, the loop stops on no progress, names where it is stuck, and the card says failed, not done", async () => {
    confirm();
    // Each round the model "fixes" something else: a comment. The test keeps failing.
    load(contract(), edit(sample.good, sample.broken), say("Done."), edit("module.exports", "// tidy\nmodule.exports"), say("Fixed."), edit("// tidy", "// tidied"), say("Fixed now."));
    const events: StoredEvent[] = [];
    const run = await start("Refactor sum", events);
    expect(run.outcome.status).toBe("failed");
    expect(run.outcome.reason).toBe("checks_failed");
    const r = results(events);
    expect(r).toHaveLength(3);
    expect(r.every((x) => !x.payload.ok)).toBe(true);
    const ends = events.filter((e) => e.type === "verify.ended").map((e) => (e.payload as { outcome: string }).outcome);
    expect(ends).toEqual(["fed_back", "fed_back", "no_progress"]);
    const sigs = events.filter((e) => e.type === "verify.ended").map((e) => (e.payload as { signature?: string; repeats?: number }));
    expect(new Set(sigs.map((x) => x.signature)).size).toBe(1);
    expect(sigs.map((x) => x.repeats)).toEqual([1, 2, 3]);
    expect(run.outcome.detail).toMatch(/^Stuck: the checks failed the same way 3 rounds in a row/);
    expect(run.outcome.detail).toContain("npm run test");
    expect(run.outcome.detail).toContain("Next step:");
    const c = card(events);
    expect(c.verdict).toBe("failed");
    expect(c.rounds).toBe(3);
    expect(c.ceiling).toBeUndefined();
    expect(c.stopped).toBe("no_progress");
    expect(c.stuck).toBe(run.outcome.detail);
    expect(c.checks[0]!.result).toEqual({ ok: false, passed: 1, failed: 2, skipped: 0 });
    expect(c.checks[0]!.exitCode).toBe(realTestExit());
    expect(events.filter((e) => e.type === "proof.card")).toHaveLength(1);
    const list = op({ op: "list" });
    if (list.op !== "list") throw new Error("wrong op");
    expect(list.sessions[0]!.state).toBe("failed");
    expect(list.sessions[0]!.verdict).toBe("failed");
  }, 120_000); // Three real check rounds plus an independent npm run, as in samples.net.test.ts.

  it("a confirmed check that does not define done is on the card as not run, never as passed", async () => {
    const found = op({ op: "checks", folder: sample.dir });
    if (found.op !== "checks") throw new Error("wrong op");
    // The person adds a build check of their own when confirming.
    op({ op: "checks.confirm", folder: sample.dir, checks: [...found.checks.detected, { kind: "build", command: "node -e \"process.exit(0)\"", source: "added by you" }] });
    load(say("Looking."));
    const first: StoredEvent[] = [];
    const run = await start("Look around", first);
    // No file changed: no checks, no card.
    expect(results(first)).toHaveLength(0);
    expect(first.some((e) => e.type === "proof.card")).toBe(false);
    // The person narrows "done" to the test check only; then a task changes a file.
    op({ op: "done", sessionId: run.sessionId, kinds: ["test"] });
    load(contract(), edit("return a + b;", "return b + a;"), say("Done."));
    const events: StoredEvent[] = [];
    await kit.agent.run({ action: "send", sessionId: run.sessionId, text: "Swap the operands" }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
    const c = card(events);
    expect(c.verdict).toBe("done");
    expect(c.checks.map((l) => [l.kind, l.result === "not_run" ? "not_run" : "ran"])).toEqual([["test", "ran"], ["build", "not_run"]]);
    expect(c.build).toBe("not_run");
    expect(results(events)).toHaveLength(1);
  });

  it("a task with changes and no confirmed checks gets a card that says not verified, with nothing claimed", async () => {
    load(edit("return a + b;", "return b + a;"), say("Done, and all tests pass."));
    const events: StoredEvent[] = [];
    await start("Swap", events);
    const c = card(events);
    expect(c.verdict).toBe("not_verified");
    expect(c.checks).toEqual([]);
    expect(c.build).toBe("not_run");
    expect(results(events)).toHaveLength(0);
  });

  it("revert per hunk and per file restore the exact bytes (SHA-256), write their own events, and the model is told", async () => {
    const path = join(sample.dir, sample.file);
    // Twenty lines between the two edits, so they are two hunks.
    writeFileSync(path, readFileSync(path, "utf8") + Array.from({ length: 20 }, (_, i) => `// note ${i}\n`).join(""));
    const before = readFileSync(path);
    load(edit("function sum(a, b) {", "// Adds.\nfunction sum(a, b) {"), edit("// note 19", "// note 19, the last"), say("Done."));
    const run = await start("Two edits", []);
    const after = readFileSync(path);
    const ch = op({ op: "changes", sessionId: run.sessionId });
    if (ch.op !== "changes") throw new Error("wrong op");
    expect(ch.files).toHaveLength(1);
    const f = ch.files[0]!;
    expect([f.status, f.added, f.removed, f.steps, f.hunks.length]).toEqual(["modified", 2, 1, 2, 2]);
    expect(f.currentHash).toBe(sha(after));
    // Revert the second hunk only: the first edit stays, the second goes.
    const r1 = op({ op: "revert", sessionId: run.sessionId, path: f.path, hunk: 1, expectHash: f.currentHash });
    if (r1.op !== "revert") throw new Error("wrong op");
    expect(r1.events.map((e) => e.type)).toEqual(["file.backup.taken", "file.changed", "file.reverted"]);
    const expectedHalf = Buffer.from(before.toString("utf8").replace("function sum(a, b) {", "// Adds.\nfunction sum(a, b) {"), "utf8");
    expect(sha(readFileSync(path))).toBe(sha(expectedHalf));
    // A stale view is refused.
    expect(() => op({ op: "revert", sessionId: run.sessionId, path: f.path, expectHash: f.currentHash })).toThrow(/changed since/);
    // Revert the whole file: the bytes from before the session.
    const now = op({ op: "changes", sessionId: run.sessionId });
    if (now.op !== "changes") throw new Error("wrong op");
    op({ op: "revert", sessionId: run.sessionId, path: f.path, expectHash: now.files[0]!.currentHash });
    expect(sha(readFileSync(path))).toBe(sha(before));
    const last = op({ op: "changes", sessionId: run.sessionId });
    if (last.op !== "changes") throw new Error("wrong op");
    expect(last.files[0]!.status).toBe("unchanged");
    // The model is told in its next request.
    load(say("ok"));
    await kit.agent.run({ action: "send", sessionId: run.sessionId, text: "next" }, { onQuestion: "stop" });
    expect(fake.requests.at(-1)!.body).toContain(`reverted all of ${inJson(f.path)}`);
    // Rewind still works across a revert: back to just after the edits gives the edited bytes.
    const events = op({ op: "read", sessionId: run.sessionId });
    if (events.op !== "read") throw new Error("wrong op");
    const lastEdit = events.events.filter((e) => e.type === "file.changed" && e.turnId !== null).at(-1)!;
    op({ op: "rewind", sessionId: run.sessionId, toSeq: lastEdit.seq });
    expect(sha(readFileSync(path))).toBe(sha(after));
  });

  it("a comment on a line reaches the model's next request with the file and the line", async () => {
    load(edit("return a + b;", "return a + b; // fast path"), say("Done."));
    const run = await start("Note it", []);
    const ch = op({ op: "changes", sessionId: run.sessionId });
    if (ch.op !== "changes") throw new Error("wrong op");
    const added = ch.files[0]!.hunks[0]!.lines.find((l) => l.kind === "+")!;
    expect(added.newLine).toBe(2);
    const path = ch.files[0]!.path;
    op({ op: "comment", sessionId: run.sessionId, path, line: 2, side: "new", text: "Drop this comment, it says nothing." });
    expect(() => op({ op: "comment", sessionId: run.sessionId, path, line: 40, side: "new", text: "x" })).toThrow(/not part/);
    load(say("Removed it."));
    await kit.agent.run({ action: "continue", sessionId: run.sessionId }, { onQuestion: "stop" });
    const body = fake.requests.at(-1)!.body;
    expect(body).toContain(`commented on ${inJson(path)}, line 2`);
    expect(body).toContain("return a + b; // fast path");
    expect(body).toContain("Drop this comment, it says nothing.");
    expect(body).toContain("Please address my comments on your changes.");
  });

  it("learning mode asks for an explanation after the card; the queue sends the next message when the turn ends", async () => {
    confirm();
    op({ op: "prefs.set", learning: true });
    load(contract(), edit("return a + b;", "return b + a;"), say("Done."), say("I swapped the operands of sum in src/sum.js; the test check passed."), say("Second task done."));
    const events: StoredEvent[] = [];
    const sessionIds: string[] = [];
    const running = kit.agent.run(
      { action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode: "bypass", text: "Swap" },
      { onQuestion: "stop", onEvent: (e) => events.push(e), onAccepted: (id) => sessionIds.push(id) },
    );
    // Queued while the first task runs.
    await new Promise((r) => setTimeout(r, 5));
    op({ op: "queue.add", sessionId: sessionIds[0]!, text: "Now say hello." });
    const run = await running;
    expect(run.outcome.status).toBe("done");
    const learning = events.findIndex((e) => e.type === "message.user" && e.payload.source === "learning");
    const cardAt = events.findIndex((e) => e.type === "proof.card");
    expect(cardAt).toBeGreaterThan(0);
    expect(learning).toBeGreaterThan(cardAt);
    const queued = events.find((e) => e.type === "message.user" && e.payload.source === "queue")!;
    expect((queued.payload as { text: string }).text).toBe("Now say hello.");
    expect(events.some((e) => e.type === "queue.removed")).toBe(true);
    expect(bodies(fake).at(-1)!.messages.some((m) => JSON.stringify(m.content).includes("Now say hello."))).toBe(true);
  });

  // Q1 (the supervisor's gate on 870e40b, p8.spec.ts:205): the message is queued while the checks run, as in the app.
  // The app's page then showed neither the explanation nor the message; the core's log had both (the transcript had
  // stopped following its end, fixed in ui/transcript.tsx). This holds the core's half: never lost, in this order.
  it("a message queued while the checks run: the card, then learning mode's explanation, then the message, sent once", async () => {
    confirm();
    op({ op: "prefs.set", learning: true });
    load(contract(), edit("return a + b;", "return b + a;"), say("Done."), say("I swapped the operands of sum in src/sum.js; the test check passed."), say("You are welcome."));
    const events: StoredEvent[] = [];
    let sessionId = "";
    let queued: Promise<void> | undefined;
    const result = await kit.agent.run(
      { action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode: "bypass", text: "Swap" },
      {
        onQuestion: "stop",
        onAccepted: (id) => (sessionId = id),
        onEvent: (e) => {
          events.push(e);
          // From outside the loop, as the app's queue button does, while `npm run test` runs.
          if (e.type === "check.started" && !queued) queued = new Promise((r) => setTimeout(r, 50)).then(() => void op({ op: "queue.add", sessionId, text: "Thanks, that is all." }));
        },
      },
    );
    await queued;
    expect(result.outcome.status).toBe("done");
    const at = (pred: (e: StoredEvent) => boolean) => events.findIndex(pred);
    const added = at((e) => e.type === "queue.added");
    const checkEnd = at((e) => e.type === "check.result");
    expect(added).toBeGreaterThan(at((e) => e.type === "check.started"));
    expect(added).toBeLessThan(checkEnd);
    const cardAt = at((e) => e.type === "proof.card");
    const learning = at((e) => e.type === "message.user" && e.payload.source === "learning");
    const sent = events.filter((e) => e.type === "message.user" && e.payload.source === "queue");
    expect(cardAt).toBeGreaterThan(checkEnd);
    expect(learning).toBeGreaterThan(cardAt);
    expect(sent).toHaveLength(1);
    expect((sent[0]!.payload as { text: string }).text).toBe("Thanks, that is all.");
    expect(events.indexOf(sent[0]!)).toBeGreaterThan(learning);
    expect(events.filter((e) => e.type === "queue.removed")).toHaveLength(1);
    expect(kit.agent.view(sessionId).queue).toEqual([]);
  });
});

describe("defect c: a refused read in the Context tab", () => {
  it("a .env read the person refused is a refused item, with no file content in context", async () => {
    writeFileSync(join(sample.dir, ".env"), "API_KEY=PLACEHOLDER-not-a-real-key\n");
    load(calls({ name: "read_file", args: { path: ".env" } }), say("Understood, I will not read it."));
    const run = await kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode: "manual", text: "Read the env" }, { onQuestion: "stop" });
    expect(run.outcome.status).toBe("needs_user");
    await kit.agent.run({ action: "answer", sessionId: run.sessionId, text: "deny" }, { onQuestion: "stop" });
    const ctx = op({ op: "context", sessionId: run.sessionId });
    if (ctx.op !== "context") throw new Error("wrong op");
    const item = ctx.items.find((i) => i.tool === "read_file")!;
    expect(item.status).toBe("refused");
    expect(fake.requests.at(-1)!.body).not.toContain("PLACEHOLDER-not-a-real-key");
  });
});

describe("P8 the project's checks", () => {
  it("are confirmed once per environment and stored: a second session in the folder sees them confirmed", async () => {
    confirm();
    const again = op({ op: "checks", folder: sample.dir });
    if (again.op !== "checks") throw new Error("wrong op");
    expect(again.checks.confirmed?.map((c) => c.command)).toEqual(["npm run test"]);
    expect(again.checks.environmentId).not.toBeNull();
    // The home page reads them, the branch (none here), and the latest result once a check ran.
    writeFileSync(join(sample.dir, ".git"), "");
    const home = op({ op: "home", environmentId: again.checks.environmentId! });
    if (home.op !== "home") throw new Error("wrong op");
    expect(home.home.checks.confirmed).toHaveLength(1);
    expect(home.home.lastResults).toEqual([]);
  });
});
