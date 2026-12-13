/**
 * P13 — the architecture gate (proof 4, D-P13-02), through the real loop, the real tools and the real permission
 * engine, against the scripted fake provider (7313):
 *
 * - in an empty project a write is not possible before the decision: the call is turned away with a plain reason, as an
 *   event (`architecture.required`), in every mode;
 * - one option alone is not accepted; after the form, three options, the challenge pass and the person's confirmation,
 *   docs/DECISIONS.md is in the project with the answers, the choice and the rejected options, and writes work;
 * - "Skip" opens the tools at once and is recorded; an existing project is never gated;
 * - a seventh question added by editing only the data file is in the questionnaire (and must be answered).
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Mode, StoredEvent } from "@cairn/protocol";
import { SettingsService } from "@cairn/db";
import { classifyCommand, detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { allValid, bodies, calls, KEY, makeKit, resetCallIds, say, type Kit, type Turn } from "../__test__/kit.js";
import { bundledSkillsDir } from "../skills/service.js";
import { checkProposal, firstJsonObject } from "./service.js";
import { projectKind } from "./detect.js";

const fake = new FakeProvider({ script: {} });
let kit: Kit;
let work: string;

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(() => {
  resetCallIds();
  work = mkdtempSync(join(tmpdir(), "cairn-p13-gate-"));
});
afterEach(() => {
  kit?.close();
  kit = undefined as unknown as Kit;
  rmSync(work, { recursive: true, force: true });
});

const load = (...turns: Turn[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns });
async function gateKit(extra: Parameters<typeof makeKit>[1] = {}): Promise<void> {
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), architecture: true, ...extra });
  new SettingsService(kit.opened.db).set("learning.mode", false);
}
function run(text: string, mode: Mode, events: StoredEvent[], folder = work) {
  return kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [folder], mode, text }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
}
const write = (path: string, content: string) => calls({ name: "write_file", args: { path, content } });
const option = (name: string) => ({ name, summary: `${name} in one line.`, load: `${name} under load.`, cost: `${name} costs.`, maintenance: `${name} upkeep.`, aiFluency: `${name} for AI.`, breaks: `${name} breaks at X.`, changeCost: `${name} change cost.` });
const proposal = (names: string[], preferred = names[0]) => say(`Here is the comparison.\n\`\`\`json\n${JSON.stringify({ assumptions: ["Peak of 2,000 at once."], options: names.map(option), preferred, spikes: "Measure two tiny spikes for live updates." })}\n\`\`\``);
const ANSWERS = [
  { id: "owner", answer: "My own product" },
  { id: "users", answer: "I want it to grow" },
  { id: "money", answer: "Yes" },
  { id: "live", answer: "Yes" },
  { id: "maintainer", answer: "Me alone; I know Python" },
  { id: "budget", answer: "About $50 a month; six weeks" },
];

describe("P13 the architecture gate", () => {
  it("answers an orchestration question in a new project without a questionnaire or CLI dependency", async () => {
    await gateKit({ passport: { tier: "fast" } });
    load(
      calls({ name: "run_command", args: { command: process.platform === "win32" ? "Get-Command cairn*" : "which cairn" } }),
      calls({ name: "run_command", args: { command: "npm init -y" } }),
      say("This model cannot lead an orchestra."),
    );
    const events: StoredEvent[] = [];
    const result = await run("How does Cairn orchestration work in this session?", "auto", events);
    expect(result.outcome.status).toBe("done");
    expect(classifyCommand("Get-Command cairn*").readOnly).toBe(true);
    expect(classifyCommand("npm init -y").readOnly).toBe(false);
    expect(events.filter((event) => event.type === "tool.started")).toHaveLength(1);
    expect(events.find((event) => event.type === "tool.result" && event.payload.code === "denied")?.payload).toMatchObject({ output: expect.stringContaining("Answer the question using read-only information.") });
    expect(events.some((event) => event.type === "architecture.required")).toBe(false);
    expect(existsSync(join(work, "package.json"))).toBe(false);
    const request = bodies(fake)[0]!;
    const system = JSON.stringify(request.messages.filter(({ role }) => role === "system"));
    expect(system).toContain("Cairn live orchestration access");
    expect(system).toContain("The active model's tier cannot lead an orchestra.");
    expect(system).toContain("For an informational question, answer from this status");
    expect(JSON.stringify(request)).not.toContain('"name":"spawn_worker"');
  });

  it("detects new and existing projects conservatively", () => {
    expect(projectKind(work).isNew).toBe(true);
    writeFileSync(join(work, "README.md"), "# Idea\n");
    writeFileSync(join(work, ".gitignore"), "node_modules\n");
    expect(projectKind(work).isNew).toBe(true);
    writeFileSync(join(work, "package.json"), "{}\n");
    expect(projectKind(work)).toEqual({ isNew: false, why: "It already holds package.json." });
    rmSync(join(work, "package.json"));
    writeFileSync(join(work, "main.py"), "print(1)\n");
    expect(projectKind(work).isNew).toBe(false);
  });

  for (const mode of ["manual", "accept_edits", "bypass", "auto"] as Mode[]) {
    it(`in ${mode}: a write in an empty project is turned away with a plain reason, as an event`, async () => {
      await gateKit();
      load(write("app.py", "print('hello')\n"), calls({ name: "run_command", args: { command: "npm init -y" } }), calls({ name: "list_dir", args: { path: "." } }), say("The architecture decision comes first."));
      const events: StoredEvent[] = [];
      const r = await run("Build me a ticket shop", mode, events);
      expect(r.outcome.status).toBe("done");
      const required = events.filter((e) => e.type === "architecture.required");
      expect(required.map((e) => (e.payload as { tool: string }).tool)).toEqual(["write_file", "run_command"]);
      const results = events.filter((e): e is Extract<StoredEvent, { type: "tool.result" }> => e.type === "tool.result");
      expect(results[0]!.payload).toMatchObject({ ok: false, code: "denied" });
      expect(results[0]!.payload.output).toMatch(/^Writing is closed in this new, empty project until its architecture is decided/);
      expect(results[2]!.payload.ok).toBe(true); // reading is never held back
      expect(events.some((e) => e.type === "permission.asked")).toBe(false);
      expect(existsSync(join(work, "app.py"))).toBe(false);
      expect(kit.architecture.state(r.sessionId)).toMatchObject({ isNew: true, gated: true, record: null, step: "questions" });
    });
  }

  it("the whole method: one option alone is turned away; three options, the challenge and the confirmation write docs/DECISIONS.md; then writes work", async () => {
    await gateKit({ memory: true });
    load(
      write("app.py", "print('hello')\n"), say("The architecture decision comes first."),
      proposal(["Only Option"]), // one answer alone: turned away
      proposal(["Postgres + Django", "Node + Postgres", "Elixir Phoenix"], "Postgres + Django"),
      say("- At ten times the users the synchronous workers queue up during the live draw.\n- Money moving twice: needs an idempotency key.\nThe choice still stands with a task queue."),
      write("app.py", "print('hello')\n"), say("Wrote the first file."),
    );
    const events: StoredEvent[] = [];
    const r = await run("Build me a ticket shop", "bypass", events);
    const sid = r.sessionId;
    expect(() => kit.architecture.confirm(sid, "Postgres + Django")).toThrow(/Answer the questions and compare the options first/);
    kit.architecture.answer(sid, ANSWERS);
    expect(kit.architecture.state(sid).step).toBe("options");
    const p = await kit.architecture.propose(sid);
    expect(p.accepted).toBe(true);
    const proposed = kit.opened.events.read(sid).filter((e) => e.type === "architecture.proposed");
    expect(proposed.map((e) => (e.payload as { accepted: boolean }).accepted)).toEqual([false, true]);
    expect((proposed[0]!.payload as { reason: string }).reason).toMatch(/one answer alone is not accepted/);
    // The comparison request carried the method, the answers and the "own product" assumption.
    const asks = bodies(fake).slice(-2);
    expect(JSON.stringify(asks[0])).toContain("Compare at least three candidate stacks");
    expect(JSON.stringify(asks[0])).toContain("design for growth, not for a prototype");
    expect(JSON.stringify(asks[1])).toContain("Your last answer was not accepted");
    expect(() => kit.architecture.confirm(sid, "Postgres + Django")).toThrow(/Run the challenge pass/);
    await kit.architecture.challenge(sid);
    const challengeAsk = JSON.stringify(bodies(fake).at(-1));
    expect(challengeAsk).toContain("only job is to attack one proposed technology choice");
    expect(challengeAsk).toContain("Where does this break at ten times the users?");
    expect(() => kit.architecture.confirm(sid, "Something else")).toThrow(/is not one of the options/);
    kit.architecture.confirm(sid, "Postgres + Django");
    const projectId = kit.opened.repos.sessions.get(sid)!.environmentId!;
    expect(kit.memory.readDecision(projectId, projectId)).toMatchObject({ label: "memory_data", value: { state: "confirmed", text: "Postgres + Django" } });
    expect(await kit.memory.classifyNext(async (source) => {
      expect(source.label).toBe("memory_data");
      return [{ text: "Consider a task queue", state: "suggestion", topics: ["architecture", "operations"] }];
    })).toBe(true);
    expect(kit.opened.db.get("SELECT state FROM continuity_revisions WHERE kind = 'proposal'")?.["state"]).toBe("suggestion");
    const doc = readFileSync(join(work, "docs", "DECISIONS.md"), "utf8");
    expect(doc).toContain("## Architecture: Postgres + Django");
    expect(doc).toContain("Is this your own product or a client's order? **My own product**");
    expect(doc).toContain("It is the person's own product: design for growth, not for a prototype.");
    expect(doc).toContain("Peak of 2,000 at once.");
    expect(doc).toMatch(/- \*\*Node \+ Postgres\*\*: not chosen\./);
    expect(doc).toMatch(/- \*\*Elixir Phoenix\*\*: not chosen\./);
    expect(doc).toContain("idempotency key");
    expect(doc).toContain("Measure two tiny spikes for live updates.");
    expect(kit.architecture.state(sid)).toMatchObject({ gated: false, record: { outcome: "decided", chosen: "Postgres + Django", path: "docs/DECISIONS.md" }, step: "done" });
    // Writes now work.
    const again = await kit.agent.run({ action: "send", sessionId: sid, text: "Go on" }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
    expect(again.outcome.status).toBe("done");
    expect(readFileSync(join(work, "app.py"), "utf8")).toBe("print('hello')\n");
    const decided = kit.opened.events.read(sid).filter((e) => e.type === "architecture.decided");
    expect(decided.map((e) => e.payload)).toEqual([{ outcome: "decided", chosen: "Postgres + Django", path: "docs/DECISIONS.md", hash: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(allValid(kit.opened.events.read(sid))).toBe(true);
  });

  it("one option twice: the step fails with the reason and nothing is decided", async () => {
    await gateKit();
    load(say("Hello."), proposal(["Only Option"]), proposal(["Only Option"]));
    const r = await run("Start a new project", "bypass", []);
    kit.architecture.answer(r.sessionId, ANSWERS);
    const p = await kit.architecture.propose(r.sessionId);
    expect(p).toMatchObject({ accepted: false, reason: expect.stringMatching(/one answer alone is not accepted/) });
    expect(kit.architecture.state(r.sessionId).step).toBe("options");
  });

  it("Skip opens the tools at once and is recorded", async () => {
    await gateKit();
    load(write("a.txt.js", "x\n"), say("Waiting."), write("a.js", "x\n"), say("Done."));
    const events: StoredEvent[] = [];
    const r = await run("Start", "bypass", events);
    expect(events.some((e) => e.type === "architecture.required")).toBe(true);
    kit.architecture.skip(r.sessionId);
    expect(kit.architecture.state(r.sessionId)).toMatchObject({ gated: false, record: { outcome: "skipped" } });
    await kit.agent.run({ action: "send", sessionId: r.sessionId, text: "Go on" }, { onQuestion: "stop" });
    expect(existsSync(join(work, "a.js"))).toBe(true);
    expect(kit.opened.events.read(r.sessionId).filter((e) => e.type === "architecture.decided").map((e) => e.payload)).toEqual([{ outcome: "skipped" }]);
  });

  it("an existing project is never gated", async () => {
    await gateKit();
    writeFileSync(join(work, "package.json"), '{"name":"existing"}\n');
    load(write("index.js", "console.log(1)\n"), say("Done."));
    const events: StoredEvent[] = [];
    const r = await run("Add an index file", "bypass", events);
    expect(r.outcome.status).toBe("done");
    expect(events.some((e) => e.type === "architecture.required")).toBe(false);
    expect(existsSync(join(work, "index.js"))).toBe(true);
    expect(kit.architecture.state(r.sessionId)).toMatchObject({ isNew: false, gated: false });
  });

  it("a seventh question added by editing only the data file is in the questionnaire, and must be answered", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-p13-skills-dir-"));
    try {
      cpSync(bundledSkillsDir()!, dir, { recursive: true });
      const file = join(dir, "architecture-first", "questions.json");
      const data = JSON.parse(readFileSync(file, "utf8")) as { questions: unknown[] };
      data.questions.push({ id: "region", text: "Where are most of your users?", kind: "text", placeholder: "For example: Iran" });
      writeFileSync(file, JSON.stringify(data, null, 2));
      await gateKit({ skillsDir: dir });
      expect(kit.architecture.questions().map((q) => q.id)).toEqual(["owner", "users", "money", "live", "maintainer", "budget", "region"]);
      load(say("Hello."));
      const r = await run("Start", "bypass", []);
      expect(() => kit.architecture.answer(r.sessionId, ANSWERS)).toThrow(/"Where are most of your users\?" has no answer/);
      kit.architecture.answer(r.sessionId, [...ANSWERS, { id: "region", answer: "Iran" }]);
      expect(kit.architecture.state(r.sessionId).step).toBe("options");
    } finally {
      kit?.close();
      kit = undefined as unknown as Kit;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a comparison wrapped in prose or a fence, and turns away a missing field", () => {
    expect(firstJsonObject('Sure: {"a": {"b": "}"}} and more')).toEqual({ a: { b: "}" } });
    const missing = checkProposal(JSON.stringify({ assumptions: ["x"], options: [option("A"), option("B"), { ...option("C"), breaks: "" }], preferred: "A" }));
    expect(missing).toMatchObject({ ok: false, reason: 'The option "C" leaves out: breaks.' });
    const noAssumption = checkProposal(JSON.stringify({ assumptions: [], options: [option("A"), option("B"), option("C")], preferred: "A" }));
    expect(noAssumption).toMatchObject({ ok: false, reason: expect.stringMatching(/stated no assumptions/) });
  });
});
