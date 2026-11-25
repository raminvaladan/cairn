/**
 * SP2 — proof as contract (Ramin's policy items 15, 22.1, 22.2, 22.4) on the real loop, tools and checks (real
 * `node --test` processes), with the scripted fake provider. Each proof here fails without its change: the gate, the
 * check of a proposed list, the named tests read by name, the yellow criterion, the wait rule, the person's edits, the
 * said-and-seen of the final report, and the sample beside every number on the card.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseStoredEvent, type EventPayload, type StoredEvent } from "@cairn/protocol";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { KEY, bodies, calls, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";
import { discountSample, tsLibrary, type DiscountSample } from "../__test__/samples.js";
import { MachineGuard } from "../checks/machine.js";
import { runSessionOp } from "./ops.js";

const fake = new FakeProvider({ script: {} });
let sample: DiscountSample;
let kit: Kit;
/** On mains and quiet, every reading from a stand-in (free memory too), never from the machine running the proof. */
const mains = () => new MachineGuard({ battery: () => Promise.resolve(2), cpu: () => Promise.resolve(12), mem: () => ({ free: 8_000 * 1048576, total: 16_000 * 1048576 }) });

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(async () => {
  resetCallIds();
  sample = discountSample();
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), machine: mains() });
});
afterEach(() => {
  kit.close();
  sample.remove();
});

const op = (o: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, o);
const load = (...turns: ReturnType<typeof say>[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: turns as never });
const write = (path: string, content: string) => calls({ name: "write_file", args: { path, content } });
const criteria = (list: unknown[], extra: Record<string, unknown> = {}) => calls({ name: "criteria", args: { criteria: list, ...extra } });
const named = (i: 0 | 1 | 2) => ({ text: ["A 10% code on a 200 cart gives 180", "An expired code shows an error", "A code is not applied twice"][i], test: { file: sample.testFile, name: sample.names[i] } });
const read = (rel: string) => readFileSync(join(sample.dir, rel), "utf8");
const cards = (events: StoredEvent[]) => events.filter((e) => e.type === "proof.card").map((e) => e.payload as EventPayload<"proof.card">);
const results = (events: StoredEvent[]) => events.filter((e): e is Extract<StoredEvent, { type: "tool.result" }> => e.type === "tool.result");

function confirm(): void {
  const found = op({ op: "checks", folder: sample.dir });
  if (found.op !== "checks") throw new Error("wrong op");
  op({ op: "checks.confirm", folder: sample.dir, checks: found.checks.detected });
  op({ op: "prefs.set", learning: false });
}

async function start(text: string, mode: "bypass" | "manual" = "bypass") {
  const events: StoredEvent[] = [];
  const run = await kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode, text }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
  return { run, events };
}

describe("SP2 items 15 + 22.1: the contract before the first line of code", () => {
  it("holds a project command before criteria even in Bypass and leaves read-only commands available", async () => {
    confirm();
    const command = (value: string) => calls({ name: "run_command", args: { command: value } });
    load(
      command("echo p18-read-only"),
      command("node --test"),
      criteria([{ text: "The project's tests pass", check: "test" }]),
      command("node --test"),
      say("Checked the project."),
    );
    const { events } = await start("Check the discount project");
    const [readOnly, held, defined, ran] = results(events);
    expect(readOnly?.payload).toMatchObject({ ok: true, output: expect.stringContaining("p18-read-only") });
    expect(held?.payload).toMatchObject({ ok: false, code: "denied", output: expect.stringContaining("no acceptance criteria") });
    expect(events.some((e) => e.type === "tool.started" && e.payload.callId === held?.payload.callId)).toBe(false);
    expect(defined?.payload.ok).toBe(true);
    expect(ran?.payload.ok).toBe(true);
  });

  it("a change to the code before the criteria is refused, the test written first is allowed, and the task then runs until exactly the criteria are green", async () => {
    confirm();
    load(
      write(sample.code, sample.fixed), // refused: no criteria yet
      write(sample.testFile, sample.tests), // a test, written first: allowed
      criteria([named(0), named(1), named(2)]),
      write(sample.code, sample.half),
      say("Done."),
      write(sample.code, sample.fixed),
      say("Fixed. All 4 tests pass and applyCode is 2x faster now."),
    );
    const { run, events } = await start("Add expiry and single use to discount codes");
    expect(run.outcome.status).toBe("done");
    const [refused, testWrite, set] = results(events);
    expect(refused!.payload.ok).toBe(false);
    expect(refused!.payload.code).toBe("denied");
    expect(refused!.payload.output).toContain("this task has no acceptance criteria yet");
    expect(testWrite!.payload.ok).toBe(true);
    expect(set!.payload.output).toContain("Criteria set. This task is done when:");
    // The refused write changed nothing until the criteria existed.
    const firstChange = events.find((e) => e.type === "file.changed" && (e.payload as { path: string }).path.endsWith("discount.js"))!;
    const defined = events.find((e) => e.type === "criteria.defined")!;
    expect(defined.seq).toBeLessThan(firstChange.seq);
    expect(read(sample.code)).toBe(sample.fixed);
    // Round 1: the project's test check failed (the code was half done), fed back; round 2 passed, then the criteria ran.
    const criteriaRun = events.find((e): e is Extract<StoredEvent, { type: "check.started" }> => e.type === "check.started" && e.payload.scope === "criteria")!;
    expect(criteriaRun.payload.criteria).toEqual(["c1", "c2", "c3"]);
    // node:test's TAP names every test: the criteria were read from this round's whole run, and nothing ran twice.
    const lastTest = events.filter((e): e is Extract<StoredEvent, { type: "check.started" }> => e.type === "check.started" && e.payload.scope !== "criteria").at(-1)!;
    expect(criteriaRun.payload.readFrom).toBe(lastTest.payload.checkId);
    expect(events.filter((e) => e.type === "check.started")).toHaveLength(3);
    const card = cards(events).at(-1)!;
    expect(card.verdict).toBe("done");
    expect(card.rounds).toBe(2);
    expect(card.contract!.setBeforeChange).toBe(true);
    expect(card.contract!.waited).toBe(false);
    expect(card.contract!.criteria.map((c) => [c.id, c.state])).toEqual([
      ["c1", "proved"],
      ["c2", "proved"],
      ["c3", "proved"],
    ]);
    const ev = card.contract!.criteria[2]!.evidence!;
    expect(ev).toMatchObject({ command: "npm run test", exitCode: 0, test: sample.names[2], runs: 1, conditions: "on mains, CPU 12 %, 7.8 GiB free" });
    expect(ev.passed).toBe(4);
    // Item 22.2: the card's check line names how many runs and under what conditions.
    const line = card.checks.find((c) => c.kind === "test")!;
    expect(line.runs).toBe(2);
    expect(line.conditions).toBe("on mains, CPU 12 %, 7.8 GiB free");
    // Item 22.4: said apart from seen. The test claim matches Cairn's run; "2x faster" names no sample.
    expect(card.said).toEqual([
      expect.objectContaining({ kind: "tests", supported: true, seen: "Cairn's run: 4 passed, 0 failed (exit 0)" }),
      expect.objectContaining({ kind: "number", supported: false, why: expect.stringContaining("no sample") }),
    ]);
    // The model was told the rule by the criteria tool's own description, in its tool list from the first request.
    const first = JSON.stringify(bodies(fake)[0]!);
    expect(first).toContain('"name":"criteria"');
    expect(first).toContain("Cairn refuses the change until then");
  }, 180_000);

  it("the list is checked by code: a test that is not written yet, a title not in the file, a check the project has not confirmed, are each refused", async () => {
    confirm();
    load(
      criteria([named(0)]), // the file does not exist yet
      write(sample.testFile, sample.tests),
      criteria([{ text: "It works", test: { file: sample.testFile, name: "a title nobody wrote" } }]),
      criteria([{ text: "It builds", check: "build" }]),
      criteria([{ text: "It is not a test", test: { file: sample.code, name: "applyCode" } }]),
      say("Stopping."),
    );
    const { events } = await start("Add expiry to discount codes");
    const out = results(events).map((r) => r.payload.output);
    expect(out[0]).toContain("does not exist yet: write the test first");
    expect(out[2]).toContain('has no test titled "a title nobody wrote"');
    expect(out[3]).toContain("there is no confirmed build check for this project (the confirmed ones: test)");
    expect(out[4]).toContain("is not a test file");
    expect(events.some((e) => e.type === "criteria.defined")).toBe(false);
  }, 120_000);

  it("a criterion's test that is skipped proves nothing: the checks pass, the criterion is not seen, and the model is sent back until it is green", async () => {
    confirm();
    const skipped = sample.tests.replace(`test("${sample.names[2]}"`, `test.skip("${sample.names[2]}"`);
    load(
      write(sample.testFile, sample.tests),
      criteria([named(0), named(1), named(2)]),
      write(sample.code, sample.half),
      write(sample.testFile, skipped), // the whole suite now passes, with the criterion's test skipped
      say("Done."),
      write(sample.testFile, sample.tests),
      write(sample.code, sample.fixed),
      say("Done, for real."),
    );
    const { run, events } = await start("Add expiry and single use to discount codes");
    expect(run.outcome.status).toBe("done");
    const fed = events.filter((e) => e.type === "message.user" && e.payload.source === "checks").map((e) => (e.payload as { text: string }).text);
    expect(fed).toHaveLength(1);
    expect(fed[0]).toContain("The project's checks passed, but these criteria are not proved yet");
    expect(fed[0]).toContain(`c3: "A code is not applied twice": Its test "${sample.names[2]}" was skipped, so it proves nothing.`);
    const verify = events.filter((e) => e.type === "verify.ended").map((e) => (e.payload as { outcome: string }).outcome);
    expect(verify).toEqual(["fed_back", "passed"]);
    const card = cards(events).at(-1)!;
    expect(card.verdict).toBe("done");
    expect(card.contract!.criteria.every((c) => c.state === "proved")).toBe(true);
    expect(card.contract!.criteria[0]!.evidence!.runs).toBe(2);
  }, 180_000);

  it("a criterion with no check is yellow: every check passed, and the card is not 'done' because of it", async () => {
    confirm();
    load(
      write(sample.testFile, sample.tests),
      criteria([named(0), { text: "The checkout page says which code was used" }]),
      write(sample.code, sample.fixed),
      say("Done. All 5 tests pass."),
    );
    const { events } = await start("Add expiry and single use to discount codes");
    const card = cards(events).at(-1)!;
    expect(card.checks.find((c) => c.kind === "test")!.result).toMatchObject({ ok: true, passed: 4, failed: 0 });
    expect(card.contract!.criteria.map((c) => c.state)).toEqual(["proved", "no_check"]);
    expect(card.verdict).toBe("not_verified");
    // "All 5 tests pass" is said; Cairn saw 4: kept apart, and marked as not matching.
    expect(card.said).toEqual([expect.objectContaining({ kind: "tests", supported: false, seen: "Cairn's run: 4 passed, 0 failed (exit 0)" })]);
  }, 120_000);

  it("with no checks confirmed the contract does not apply: no criteria tool costs the requests, and a change is never refused for it", async () => {
    op({ op: "prefs.set", learning: false });
    load(write(sample.code, sample.fixed), say("Done."));
    const { events } = await start("Add expiry to discount codes");
    expect(results(events)[0]!.payload.ok).toBe(true);
    expect(cards(events).at(-1)!.contract).toBeUndefined();
    expect(bodies(fake).every((b) => !JSON.stringify(b).includes('"name":"criteria"'))).toBe(true);
  }, 60_000);
});

describe("SP2 (D-SP2-03): on Vitest the criteria's own files run once more, with the verbose reporter, each test read by name", () => {
  it("a TypeScript library: the criteria run names only the criteria's test file and the reporter, and the card ticks the named test", async () => {
    const lib = tsLibrary();
    try {
      const found = op({ op: "checks", folder: lib.dir });
      if (found.op !== "checks") throw new Error("wrong op");
      op({ op: "checks.confirm", folder: lib.dir, checks: found.checks.detected });
      op({ op: "prefs.set", learning: false });
      load(
        criteria([{ text: "Punctuation is dropped from a slug", test: { file: "src/slug.test.ts", name: "drops punctuation" } }, { text: "The library still type-checks", check: "typecheck" }]),
        calls({ name: "edit_file", args: { path: lib.file, old: lib.good, new: lib.good.replace('"-"', '"-" /* joiner */') } }),
        say("Done."),
      );
      const events: StoredEvent[] = [];
      const run = await kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [lib.dir], mode: "bypass", text: "Note the joiner in slug" }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
      expect(run.outcome.status).toBe("done");
      const crit = events.find((e): e is Extract<StoredEvent, { type: "check.started" }> => e.type === "check.started" && e.payload.scope === "criteria")!;
      expect(crit.payload.readFrom).toBeUndefined();
      expect(crit.payload.ran).toBe('npm run test -- "src/slug.test.ts" --reporter=verbose');
      const res = events.find((e): e is Extract<StoredEvent, { type: "check.result" }> => e.type === "check.result" && e.payload.checkId === crit.payload.checkId)!;
      expect(res.payload.tests).toContainEqual({ name: "src/slug.test.ts > drops punctuation", state: "passed" });
      const card = cards(events).at(-1)!;
      expect(card.contract!.criteria.map((c) => c.state)).toEqual(["proved", "proved"]);
      expect(card.verdict).toBe("done");
    } finally {
      lib.remove();
    }
  }, 180_000);
});

describe("SP2 (D-SP2-01): when the contract waits for the person, and the person's own words", () => {
  const long = `${"Discount codes must handle expiry dates and must never be applied twice to the same cart; ".repeat(6)}Please add this.`;

  it("a small task is shown and goes on; a long request waits; the person edits, adds and confirms; the model may not drop their words", async () => {
    confirm();
    // A small task: no question, the work goes on.
    load(write(sample.testFile, sample.tests), criteria([named(0)]), write(sample.code, sample.fixed), say("Done."));
    const small = await start("Add expiry to discount codes");
    expect(small.events.some((e) => e.type === "question.asked")).toBe(false);

    // A long request (80 words or more): the contract waits.
    kit.close();
    kit = await makeKit(fake, { realTools: true, shell: detectShell(), machine: mains() });
    confirm();
    load(
      criteria([named(0), named(1)]),
      criteria([{ id: "c1", ...named(0) }, { id: "c2", ...named(1) }]), // rewords one of the person's and drops the other: refused
      criteria([{ id: "c1", ...named(0) }, { id: "c2", text: "An expired code says it has expired", test: named(1).test }, { id: "c3", text: "Shoppers see the price before and after the code" }]),
      say("Stopping here."),
    );
    // The test file exists before the task starts in this case (the model wrote it earlier).
    writeFileSyncRel(sample.testFile, sample.tests);
    const events: StoredEvent[] = [];
    const pending = kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode: "bypass", text: long }, { onQuestion: "wait", onEvent: (e) => events.push(e) });
    const sessionId = await until(() => events.find((e) => e.type === "question.asked")?.sessionId);
    const asked = events.find((e) => e.type === "question.asked")!.payload as { question: string; options: string[] };
    expect(asked.question).toContain("words long (80 or more)");
    expect(asked.options).toEqual(["Start work"]);
    const def = events.find((e) => e.type === "criteria.defined")!.payload as EventPayload<"criteria.defined">;
    expect(def.wait?.reason).toContain("80 or more");
    // The person rewords the second, adds a third, and confirms.
    const proposed = [{ id: "c1", text: def.criteria[0]!.text }, { id: "c2", text: "An expired code says it has expired" }, { text: "Shoppers see the price before and after the code" }];
    op({ op: "criteria", sessionId, criteria: proposed, confirm: false });
    expect(kit.agent.isWaiting(sessionId)).toBe(true);
    expect(kit.agent.view(sessionId).task?.criteriaConfirmed).toBeUndefined();
    expect(events.some((e) => e.type === "question.answered")).toBe(false);
    const saved = kit.agent.view(sessionId).task?.criteria ?? [];
    const r = op({ op: "criteria", sessionId, criteria: saved.map(({ id, text }) => ({ id, text })), confirm: true });
    expect(r.op).toBe("criteria");
    const run = await pending;
    expect(run.outcome.status).toBe("done");
    const out = results(events).map((x) => x.payload.output);
    expect(out[0]).toContain("The person changed and then confirmed the criteria.");
    expect(out[0]).toContain("[c2] An expired code says it has expired (the person's words) — no check yet");
    expect(out[0]).toContain("[c3] Shoppers see the price before and after the code (the person's words) — no check yet");
    expect(out[1]).toContain('was written by the person as "An expired code says it has expired"');
    expect(out[1]).toContain("The person's criterion c3");
    // The model may tie a test to the person's criterion, never change the words.
    const last = events.filter((e) => e.type === "criteria.defined").at(-1)!.payload as EventPayload<"criteria.defined">;
    expect(last.criteria.map((c) => [c.id, c.by, c.text])).toEqual([
      ["c1", "model", "A 10% code on a 200 cart gives 180"],
      ["c2", "user", "An expired code says it has expired"],
      ["c3", "user", "Shoppers see the price before and after the code"],
    ]);
    expect(last.criteria[1]!.proof).toEqual({ test: { file: sample.testFile, name: sample.names[1] } });
  }, 180_000);

  it("the person's own rule makes a small task wait (stricter only); a task from the queue never waits on Cairn's rule", async () => {
    confirm();
    writeFileSyncRel(sample.testFile, sample.tests);
    op({ op: "prefs.set", contractWait: true });
    expect(op({ op: "prefs" })).toMatchObject({ contractWait: true });
    load(criteria([named(0)]), say("Waiting."));
    const ask = await start("Add expiry to discount codes");
    expect(ask.run.outcome.status).toBe("needs_user");
    expect((ask.events.find((e) => e.type === "question.asked")!.payload as { question: string }).question).toContain("You asked Cairn to wait");
    op({ op: "prefs.set", contractWait: false });
    expect(op({ op: "prefs" })).toMatchObject({ contractWait: false });
  }, 120_000);
});

describe("ST2 model assistance at the contract boundary", () => {
  it("uses an estimate to add a wait, keeps it after confirmation and compares it with observed changed files", async () => {
    confirm();
    const estimate = { size: "large", reason: "It changes how discounts are validated across the checkout flow." };
    load(criteria([{ text: "The project tests pass", check: "test" }], { estimate, timingSuggestions: [{ kind: "test", reason: "The test checks a latency limit." }] }), write(sample.code, sample.fixed), say("Done."), say(JSON.stringify({ criteria: [{ id: "c1", met: true }] })));
    const first = await start("Validate discounts");
    const sessionId = first.run.sessionId;
    expect(first.run.outcome.status).toBe("needs_user");
    const def = first.events.find((e) => e.type === "criteria.defined");
    expect(def?.payload).toMatchObject({ estimate, wait: { reason: expect.stringContaining("model estimates") } });
    const checks = op({ op: "checks", folder: sample.dir });
    if (checks.op !== "checks") throw new Error("wrong op");
    const suggestion = checks.checks.timingSuggestions?.[0];
    expect(suggestion?.reason).toContain("latency limit");
    expect(checks.checks.confirmed?.[0]?.timingSensitive).toBeUndefined();
    op({ op: "checks.timing.answer", folder: sample.dir, kind: "test", command: suggestion!.command, accept: false });
    const current = kit.agent.view(sessionId).task!.criteria!;
    op({ op: "criteria", sessionId, criteria: current.map(({ id, text }) => ({ id, text })), confirm: true });
    const continued = await kit.agent.run({ action: "answer", sessionId, text: "Start work" }, { onQuestion: "stop" });
    expect(continued.outcome.status).toBe("done");
    const history = kit.opened.events.read(sessionId);
    expect(history.find((e) => e.type === "task.size.observed")?.payload).toMatchObject({ estimate, filesChanged: 1, fileThreshold: 5, observedSize: "small" });
    expect(cards(history).at(-1)?.contract?.estimate).toEqual(estimate);
    expect(history.find((e) => e.type === "checker.reported")?.payload).toMatchObject({ why: expect.stringContaining("model estimated") });
  });
});

describe("SP2 item 22.3: a checker separate from the builder", () => {
  const SECRET = "BUILDER-NOTE-7731";
  const verdicts = (met: Record<string, boolean>) => say(JSON.stringify({ criteria: Object.entries(met).map(([id, m]) => ({ id, met: m, reason: m ? "The change does it." : "The error says nothing about expiry." })) }));
  // A large task by its changed files (5): the criteria do not wait, the checker runs by Cairn's rule.
  const large = () => [
    write(sample.testFile, sample.tests),
    criteria([named(0), named(1), named(2)]),
    calls(
      { name: "write_file", args: { path: sample.code, content: sample.fixed } },
      { name: "write_file", args: { path: "docs/a.md", content: "a\n" } },
      { name: "write_file", args: { path: "docs/b.md", content: "b\n" } },
      { name: "write_file", args: { path: "docs/c.md", content: "c\n" } },
    ),
    say(`Done. ${SECRET}`),
  ];

  it("a large task is judged by a fresh session that sees the criteria, the diff and the checks, not the builder's words; a disagreement goes back; agreement ends it done", async () => {
    confirm();
    const builder = kit.providers.modelFor(kit.accountId, "fake-model");
    const reviewer = kit.opened.repos.providers.addModel({ providerAccountId: kit.accountId, modelKey: "reviewer", displayName: "Reviewer", enabled: true, passport: { ...builder.passport, modelKey: "reviewer", displayName: "Reviewer", tier: "frontier" } });
    op({ op: "prefs.set", checkerModel: reviewer.id });
    load(
      ...large(),
      verdicts({ c1: true, c2: false, c3: true }), // the checker, round 1
      calls({ name: "edit_file", args: { path: sample.code, old: 'throw new Error("This code has expired.")', new: 'throw new Error("This code has expired: it cannot be used.")' } }),
      say("Made the expiry error say why."),
      verdicts({ c1: true, c2: true, c3: true }), // the checker, round 2
    );
    const { run, events } = await start("Add expiry and single use to discount codes");
    expect(run.outcome.status).toBe("done");
    const reports = events.filter((e) => e.type === "checker.reported").map((e) => e.payload as EventPayload<"checker.reported">);
    expect(reports).toHaveLength(2);
    expect(reports[0]!.why).toBe("A large task (5 changed files): checked separately by default.");
    expect(reports[0]!.verdicts.filter((v) => !v.met).map((v) => v.id)).toEqual(["c2"]);
    // The checker is an independent child in plan mode on the configured stronger model; it reads the criteria, diff and
    // nothing the builder said.
    const child = kit.opened.repos.sessions.get(reports[0]!.childSessionId)!;
    expect(child.parentSessionId).toBe(run.sessionId);
    expect(reports.map((r) => r.modelId)).toEqual([reviewer.id, reviewer.id]);
    expect(bodies(fake).filter((b) => b.model === "reviewer")).toHaveLength(2);
    const childBody = JSON.stringify(bodies(fake).find((b) => JSON.stringify(b).includes("You are checking work you did not do"))!);
    expect(childBody).toContain("c2: An expired code shows an error");
    expect(childBody).toContain("+  if (code.expires && today > code.expires)");
    expect(childBody).not.toContain(SECRET);
    const fed = events.filter((e) => e.type === "message.user" && e.payload.source === "checks").map((e) => (e.payload as { text: string }).text);
    expect(fed).toHaveLength(1);
    expect(fed[0]).toContain('c2: "An expired code shows an error": The error says nothing about expiry.');
    const card = cards(events).at(-1)!;
    expect(card.verdict).toBe("done");
    expect(card.checker!.verdicts.every((v) => v.met)).toBe(true);
  }, 240_000);

  it("the builder keeps its change against the checker: the person decides, and the card is not done", async () => {
    confirm();
    load(...large(), verdicts({ c1: true, c2: false, c3: true }), say("The checker is wrong: the message names expiry."));
    const { run, events } = await start("Add expiry and single use to discount codes");
    expect(run.outcome.status).toBe("failed");
    const card = cards(events).at(-1)!;
    expect(card.verdict).toBe("failed");
    expect(card.stuck).toContain("the separate checker says some criteria are not met, and the model kept its change");
    expect(card.checker!.verdicts.find((v) => v.id === "c2")!.met).toBe(false);
  }, 240_000);

  it("an answer Cairn cannot read is said on the card and never counted as agreement or as a failure", async () => {
    confirm();
    load(...large(), say("Looks fine to me."));
    const { run, events } = await start("Add expiry and single use to discount codes");
    expect(run.outcome.status).toBe("done");
    // Nothing went back to the builder: one round, passed.
    expect(events.filter((e) => e.type === "message.user" && e.payload.source === "checks")).toHaveLength(0);
    expect(events.filter((e) => e.type === "verify.ended").map((e) => (e.payload as { outcome: string }).outcome)).toEqual(["passed"]);
    const card = cards(events).at(-1)!;
    expect(card.checker!.error).toContain("no verdicts Cairn could read");
    expect(card.verdict).toBe("done");
  }, 240_000);

  it("a small task is not checked separately, unless the person asked for every task (stricter only)", async () => {
    confirm();
    load(write(sample.testFile, sample.tests), criteria([named(1)]), write(sample.code, sample.fixed), say("Done."));
    const small = await start("Add expiry to discount codes");
    expect(small.events.some((e) => e.type === "checker.reported")).toBe(false);
    expect(kit.opened.repos.sessions.list().filter((x) => x.parentSessionId === small.run.sessionId)).toHaveLength(0);
    op({ op: "prefs.set", checkerAlways: true });
    load(criteria([named(1)]), calls({ name: "edit_file", args: { path: sample.code, old: "function applyCode(", new: "// Applies a code.\nfunction applyCode(" } }), say("Done."), verdicts({ c1: true }));
    const always = await start("Document applyCode");
    const report = always.events.find((e) => e.type === "checker.reported")!.payload as EventPayload<"checker.reported">;
    expect(report.why).toBe("You asked for a separate check of every task.");
  }, 240_000);
});

describe("SP2: old logs still read", () => {
  it("a P8-era proof card and check events with none of the new fields parse, and a card is built with no contract", () => {
    const env = (type: string, payload: unknown, seq: number) => ({ id: "01J0000000000000000000000" + String(seq % 10), sessionId: "01J00000000000000000000000", seq, type, v: 1, ts: "2026-11-13T05:20:00.000Z", turnId: null, stepId: null, parentId: null, payload, checksum: "0".repeat(64) });
    const card = parseStoredEvent(env("proof.card", { files: ["src/sum.js"], checks: [{ kind: "test", result: { ok: true, passed: 3, failed: 0, skipped: 0 }, command: "npm run test", exitCode: 0 }], build: "not_run", verdict: "done" }, 1));
    expect(card.type).toBe("proof.card");
    expect(parseStoredEvent(env("check.started", { checkId: "x", kind: "test", command: "npm run test", round: 1 }, 2)).type).toBe("check.started");
  });
});

function writeFileSyncRel(rel: string, text: string): void {
  // Written outside the session (the person, or an earlier task), so it is no change of this task.
  const p = join(sample.dir, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, text);
}

async function until<T>(f: () => T | undefined, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 25));
  }
}
