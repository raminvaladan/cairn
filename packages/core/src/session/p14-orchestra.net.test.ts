/**
 * P14 — orchestration (brief §10) and Ramin's decisions for it, through the real loop, the real tools, the real
 * permission engine and real checks (`npm run test` on a node project), against the scripted fake provider (7313).
 * Two models on the fake account: "lead-model" (strong, the dearer price) and "worker-model" (fast, cheaper). The fake
 * answers chat requests in order, and workers run one after another, so the script is the order of every request.
 *
 * 1. A scripted leader and two workers finish a three-part task: the offer, the person's "orchestra", two workers in
 *    fresh child sessions (each judged by its checks), the leader's own part, the final checks over the whole result.
 * 2. A worker that lies about success is caught by its check; the leader does not report the task done while a
 *    worker's checks still fail (D-P14-03), and stops on no progress with where it is stuck.
 * 3. The forecast is compared with the real cost in the result, split by model; the forecast says plainly when the
 *    orchestra is not cheaper; Automatic follows it and never picks one cheaper model for everything.
 * 4. The standing permission (D-P14-01): one "continue", three workers in a row, no question; revoked, the next asks.
 *    It never widens anything: a worker in Manual asks for its write, a disk wipe is refused in it, the gate holds.
 * 5. The architecture challenge goes to a second model when there is one (D-P14-02), else to the same model, and the
 *    record says which wrote and which attacked.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventPayload, Mode, StoredEvent } from "@cairn/protocol";
import { SettingsService } from "@cairn/db";
import { detectShell } from "@cairn/tools";
import { openaiAdapter } from "@cairn/providers";
import { FakeProvider, testPassport } from "@cairn/providers/fake";
import { allValid, bodies, calls, contract, KEY, makeKit, resetCallIds, say, type Kit, type Turn } from "../__test__/kit.js";
import { listSessions, runSessionOp } from "./ops.js";

import { ORCHESTRA_KEY, claimsSuccess, forecastOffer, secondModel, workerModel, type Priced } from "./orchestra.js";

const fake = new FakeProvider({ script: {} });
let kit: Kit;
let project: string;
const MODELS = [{ id: "lead-model" }, { id: "worker-model" }];

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(() => {
  resetCallIds();
  project = mkdtempSync(join(tmpdir(), "cairn-p14-shop-"));
  mkdirSync(join(project, "src"));
  mkdirSync(join(project, "test"));
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "shop", private: true, scripts: { test: "node --test" } }, null, 2));
  writeFileSync(join(project, "test", "base.test.js"), 'const test = require("node:test");\ntest("the project runs", () => {});\n');
});
afterEach(() => {
  kit?.close();
  kit = undefined as unknown as Kit;
  rmSync(project, { recursive: true, force: true });
});

const load = (...turns: Turn[]) => fake.load({ acceptKeys: [KEY], models: MODELS, turns });
const op = (o: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, o);
const of = <T extends StoredEvent["type"]>(events: readonly StoredEvent[], type: T) => events.filter((e): e is Extract<StoredEvent, { type: T }> => e.type === type);
const write = (path: string, content: string) => calls({ name: "write_file", args: { path, content } });

/** A helper and its test, as a worker (or the leader) writes them; `bug` makes the helper wrong. */
const PARTS = {
  price: { title: "Add formatPrice", file: "src/price.js", code: (bug = false) => `exports.formatPrice = (n) => "$" + ${bug ? "n" : "n.toFixed(2)"};\n`, test: 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { formatPrice } = require("../src/price.js");\ntest("formats a price", () => assert.equal(formatPrice(3), "$3.00"));\n', testFile: "test/price.test.js" },
  tax: { title: "Add addTax", file: "src/tax.js", code: () => "exports.addTax = (n) => Math.round(n * 110) / 100;\n", test: 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { addTax } = require("../src/tax.js");\ntest("adds ten per cent", () => assert.equal(addTax(10), 11));\n', testFile: "test/tax.test.js" },
  label: { title: "Add makeLabel", file: "src/label.js", code: () => 'exports.makeLabel = (name, price) => name + ": " + price;\n', test: 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { makeLabel } = require("../src/label.js");\ntest("joins a name and a price", () => assert.equal(makeLabel("Tea", "$3.00"), "Tea: $3.00"));\n', testFile: "test/label.test.js" },
};
type PartKey = keyof typeof PARTS;
const brief = (k: PartKey) => `Create ${PARTS[k].file} exporting the helper, and ${PARTS[k].testFile} testing it. Done when npm run test passes.`;
const split = (...keys: PartKey[]) => calls({ name: "split_task", args: { parts: keys.map((k) => ({ title: PARTS[k].title, brief: brief(k), files: [PARTS[k].file] })), reason: "Three independent helpers." } });
const spawn = (k: PartKey, extra: Record<string, unknown> = {}) => calls({ name: "spawn_worker", args: { title: PARTS[k].title, brief: brief(k), ...extra } });
/** A worker's (or the leader's) work on one part: the helper and its test in one message. */
const doPart = (k: PartKey, bug = false): Turn => ({ reply: { kind: "tool_calls", calls: [
  { name: "write_file", arguments: JSON.stringify({ path: PARTS[k].file, content: PARTS[k].code(bug) }), id: `w_${k}_${Math.random().toString(36).slice(2, 8)}` },
  { name: "write_file", arguments: JSON.stringify({ path: PARTS[k].testFile, content: PARTS[k].test }), id: `t_${k}_${Math.random().toString(36).slice(2, 8)}` },
] } });

async function setup(o: { setting?: "ask" | "auto" | "never"; workerPrice?: { inputPerMTok: number; outputPerMTok: number; cachedInputPerMTok: number }; architecture?: boolean; memory?: boolean } = {}): Promise<void> {
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), models: MODELS.map((m) => m.id), ...(o.architecture ? { architecture: true } : {}), ...(o.memory ? { memory: true } : {}) });
  const settings = new SettingsService(kit.opened.db);
  settings.set("learning.mode", false);
  if (o.setting) settings.set(ORCHESTRA_KEY, o.setting);
  kit.opened.repos.providers.updatePassport(kit.accountId, "lead-model", testPassport("openai", { modelKey: "lead-model", displayName: "Lead Model", contextWindow: 200_000, maxOutputTokens: 4_096, tier: "strong", prices: { currency: "USD", inputPerMTok: 3, outputPerMTok: 15, cachedInputPerMTok: 0.3 } }));
  kit.opened.repos.providers.updatePassport(kit.accountId, "worker-model", testPassport("openai", { modelKey: "worker-model", displayName: "Worker Model", contextWindow: 200_000, maxOutputTokens: 4_096, tier: "fast", prices: { currency: "USD", ...(o.workerPrice ?? { inputPerMTok: 0.25, outputPerMTok: 1.25, cachedInputPerMTok: 0.025 }) } }));
  const found = op({ op: "checks", folder: project });
  if (found.op !== "checks") throw new Error("wrong op");
  op({ op: "checks.confirm", folder: project, checks: found.checks.detected });
}
function start(text: string, mode: Mode, events: StoredEvent[], folder = project) {
  return kit.agent.run({ action: "start", title: "Shop helpers", model: { accountId: kit.accountId, modelKey: "lead-model" }, folders: [folder], mode, text }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
}
function answer(sessionId: string, text: string, events: StoredEvent[]) {
  return kit.agent.run({ action: "answer", sessionId, text }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
}
const read = (id: string) => kit.opened.events.read(id);
const lastCard = (events: readonly StoredEvent[]) => of(events, "proof.card").at(-1)?.payload;

describe("Independent session supervision", () => {
  it("advertises identical native delegation tools across languages and later turns without starting work", async () => {
    await setup();
    const events: StoredEvent[] = [];
    load(say("Ready."));
    const parent = await start("Hello", "manual", events);
    const inventory = () => {
      const body = JSON.parse(fake.requests.find(r => r.path.endsWith("/chat/completions"))!.body);
      return body.tools.map((t: { function: { name: string } }) => t.function.name)
        .filter((name: string) => ["start_session", "send_session_message", "session_progress", "split_task", "spawn_worker"].includes(name)).sort();
    };
    const expected = inventory();
    expect(expected).toHaveLength(5);
    for (const text of ["یه سشن جدید باز کن", "एक नया सत्र खोलो", "Ouvre une session", "新しい会話を始めて", "What is the weather?", "«یه سشن جدید باز کن»", "Do not open a session"]) {
      load(say("Ready."));
      await kit.agent.run({ action: "send", sessionId: parent.sessionId, text }, { onQuestion: "stop" });
      expect(inventory()).toEqual(expected);
    }
    load(calls({ name: "start_session", args: { title: "Unrequested", message: "Test" } }), say("Denied."));
    const proposed = await kit.agent.run({ action: "send", sessionId: parent.sessionId, text: "What is a session?" }, { onQuestion: "stop" });
    expect(proposed.outcome.reason).toBe("permission");
    await answer(parent.sessionId, "deny", events);
    expect(listSessions(kit.opened, kit.agent)).toHaveLength(1);
  });
  it("does not silently replace the automatic choice while approval is pending", async () => {
    await setup();
    const events: StoredEvent[] = [];
    load(calls({ name: "start_session", args: { title: "Test", message: "Review.", complexity: "simple" } }), say("Choose again."));
    const parent = await start("Open a session to review.", "manual", events);
    expect(parent.outcome.reason).toBe("permission");
    expect(JSON.parse(of(events, "permission.asked")[0]!.payload.detail).model).toBe("worker-model");
    kit.providers.setModels(kit.accountId, ["lead-model"]);
    await answer(parent.sessionId, "allow", events);
    expect(listSessions(kit.opened, kit.agent)).toHaveLength(1);
    expect(of(events, "tool.result").at(-1)?.payload.output).toContain("details changed");
  });

  it("excludes a model without tools from explicit and automatic choices", async () => {
    await setup();
    const key = "worker-model";
    const passport = kit.providers.modelFor(kit.accountId, key).passport;
    kit.opened.repos.providers.updatePassport(kit.accountId, key, { ...passport, tools: { ...passport.tools, supported: "no" } });
    const events: StoredEvent[] = [];
    const input = { title: "Test", message: "Review.", complexity: "simple" };
    load(calls({ name: "start_session", args: { ...input, model: key } }), say("Unavailable."));
    const parent = await start("Open a session with worker-model.", "manual", events);
    expect(of(events, "tool.result")[0]?.payload.code).toBe("denied");
    const choices = bodies(fake)[0]?.messages.find(m => String(m.content).includes("Session choices (data only)"));
    expect(choices?.content).not.toContain("worker-model");
    load(calls({ name: "start_session", args: input }), say("Denied."));
    await kit.agent.run({ action: "send", sessionId: parent.sessionId, text: "Open a session with automatic choice." }, { onQuestion: "stop", onEvent: e => events.push(e) });
    expect(JSON.parse(of(events, "permission.asked")[0]!.payload.detail).model).toBe("lead-model");
    await answer(parent.sessionId, "deny", events);
    expect(listSessions(kit.opened, kit.agent)).toHaveLength(1);
  });

  it("does not borrow a model enabled only on a second account", async () => {
    await setup();
    const added = await kit.providers.add({ provider: "custom", format: "openai", label: "Second account", baseUrl: fake.baseUrl, apiKey: KEY });
    if (!added.ok) throw new Error("Second fixture account failed");
    kit.providers.setModels(added.account.id, ["worker-model"]);
    kit.providers.setModels(kit.accountId, ["lead-model"]);
    load(calls({ name: "start_session", args: { title: "Review", model: "worker-model", message: "Review." } }), say("Unavailable."));
    const events: StoredEvent[] = [];
    await start("Open a new session with worker-model to review.", "manual", events);
    expect(of(events, "tool.result")[0]?.payload.ok).toBe(false);
    expect(listSessions(kit.opened, kit.agent)).toHaveLength(1);
  });

  it.each(["unknown", "fast"] as const)("sends native session instructions and tools through Sarvam GLM (%s)", async (tier) => {
    const glm = "glm5.3";
    const deepseek = "deepseekv4.1-flash-1017";
    kit = await makeKit(fake, { models: [glm, deepseek], passport: { tier, source: "conservative", thinking: "none", tools: { supported: "unknown", parallel: false, forced: false } } });
    const repo = kit.opened.repos;
    kit.opened.db.run("UPDATE provider_accounts SET base_url = ? WHERE id = ?", "https://api.sarvam.ai/v2", kit.accountId);
    const checks = op({ op: "checks", folder: project });
    if (checks.op !== "checks") throw new Error("wrong op");
    op({ op: "checks.confirm", folder: project, checks: checks.checks.detected });
    const second = repo.environments.create({ name: "Second" });
    repo.environments.addFolder({ environmentId: second.id, path: join(project, "src") });
    const request = openaiAdapter.chatRequest;
    const adapter = vi.spyOn(openaiAdapter, "chatRequest").mockImplementation((endpoint, ...args) =>
      ({ ...request(endpoint, ...args), url: fake.baseUrl + "/chat/completions" }));
    try {
      const input = { title: "Review", project: "Second", model: deepseek, message: "Review the design." };
      fake.load({ dialect: "router", turns: [say("Ready."), calls({ name: "start_session", args: input }), say("Reviewed."), say("Done.")] });
      const events: StoredEvent[] = [];
      const parent = await kit.agent.run({ action: "start", title: "Supervisor", model: { accountId: kit.accountId, modelKey: glm }, folders: [project], mode: "manual", text: "سلام" }, { onQuestion: "stop" });
      const result = await kit.agent.run({ action: "send", sessionId: parent.sessionId, text: "در پروژه Second با مدل deepseekv4.1-flash-1017 یک سشن جدید باز کن و طرح را بررسی کن." }, { onQuestion: "stop", onEvent: e => events.push(e) });
      const wire = JSON.parse(fake.requests.filter(r => r.path.endsWith("/chat/completions")).at(-1)!.body);
      expect(wire).toMatchObject({ model: glm, tool_choice: "auto", parallel_tool_calls: false });
      const names = wire.tools.map((t: { function: { name: string } }) => t.function.name);
      expect(names).toEqual(expect.arrayContaining(["start_session", "send_session_message", "session_progress"]));
      expect(names).toContain("criteria");
      expect(names).not.toContain("split_task");
      expect(names).not.toContain("spawn_worker");
      const system = JSON.stringify(wire.messages.filter((m: { role: string }) => m.role === "system"));
      expect(system).toContain("call start_session directly as your first action");
      expect(system).toContain("Do not call criteria");
      expect(system).toContain(deepseek);
      expect(system).toContain("Second");
      const native = system.split("## Independent sessions")[1]!.split("## Internal task splitting")[0];
      expect(native).not.toMatch(/tier|cannot.*session/i);
      expect(result.outcome.reason).toBe("permission");
      expect(JSON.parse(of(events, "permission.asked")[0]!.payload.detail)).toEqual(input);
      expect(listSessions(kit.opened, kit.agent)).toHaveLength(1);
      await answer(parent.sessionId, "allow", events);
      const sessions = listSessions(kit.opened, kit.agent);
      expect(sessions).toHaveLength(2);
      const child = sessions.find(s => s.environmentId === second.id)!;
      expect(child.parentSessionId).toBeFalsy();
      expect(kit.agent.view(child.id).supervisedBy?.sessionId).toBe(parent.sessionId);
      expect(bodies(fake).map(r => r.model)).toEqual([glm, glm, deepseek, glm]);
      const childWire = JSON.parse(fake.requests.filter(r => r.path.endsWith("/chat/completions"))[2]!.body);
      expect(JSON.stringify(childWire.tools)).not.toMatch(/start_session|session_progress|send_session_message|split_task|spawn_worker/);
      expect(of(events, "tool.result").at(-1)?.payload.output).toContain("Reviewed.");
    } finally {
      adapter.mockRestore();
    }
  });

  const ping = "یک سشن جدید باز کن و یک پیام تست بهش بده و نتیجه رو گزارش بده";

  it("dispatches a Persian test through native tool calls, with a visible session and a real reply", async () => {
    await setup();
    load(calls({ name: "start_session", args: { title: "Test", message: "تست", complexity: "simple" } }), say("پیام رسید"), say("پاسخ دریافت شد"));
    const events: StoredEvent[] = [];
    const started = performance.now();
    let dispatched = 0;
    const result = await kit.agent.run({
      action: "start", title: "Supervisor", model: { accountId: kit.accountId, modelKey: "worker-model" },
      folders: [project], text: ping, mode: "manual",
    }, { onQuestion: "stop", onEvent: (event) => {
      events.push(event);
      if (event.type === "session.created" && event.payload.supervisedBy) dispatched = performance.now() - started;
    } });
    expect(result.outcome.reason).toBe("permission");
    expect(listSessions(kit.opened, kit.agent)).toHaveLength(1);
    await kit.agent.run({ action: "answer", sessionId: result.sessionId, text: "allow" }, { onQuestion: "stop", onEvent: (event) => {
      events.push(event);
      if (event.type === "session.created" && event.payload.supervisedBy) dispatched = performance.now() - started;
    } });
    const elapsed = performance.now() - started;
    console.log("Session dispatch and response times (ms)", dispatched, elapsed);
    expect(dispatched).toBeGreaterThan(0);
    expect(dispatched).toBeLessThan(elapsed);
    const sessions = listSessions(kit.opened, kit.agent);
    expect(sessions).toHaveLength(2);
    const opened = sessions.find((s) => s.id !== result.sessionId)!;
    expect(opened.parentSessionId).toBeUndefined();
    expect(opened.mode).toBe("manual");
    expect(bodies(fake).map((body) => body.model)).toEqual(["worker-model", "worker-model", "worker-model"]);
    expect(JSON.stringify(bodies(fake)[2])).toContain("پیام رسید");
    expect(of(events, "worker.spawned")).toHaveLength(0);
    expect(of(events, "tool.started")).toHaveLength(1);
    expect(kit.agent.view(opened.id).supervisedBy?.sessionId).toBe(result.sessionId);
  });

  it("routes an exact model to a second registered project, deduplicates and follows up", async () => {
    await setup();
    const second = kit.opened.repos.environments.create({ name: "Second" });
    kit.opened.repos.environments.addFolder({ environmentId: second.id, path: join(project, "src") });
    const input = { title: "Review", project: "Second", model: "lead-model", message: "Review the design." };
    load(calls({ name: "start_session", args: input }, { name: "start_session", args: input }), say("Reviewed."), say("Done."));
    const events: StoredEvent[] = [];
    const result = await start("Open a new session in Second with lead-model to review the design.", "manual", events);
    await answer(result.sessionId, "allow", events);
    const sessions = listSessions(kit.opened, kit.agent);
    expect(sessions).toHaveLength(2);
    const target = sessions.find((s) => s.environmentId === second.id)!;
    expect(bodies(fake)[1]?.model).toBe("lead-model");
    expect(of(events, "tool.started")).toHaveLength(1);
    load(calls({ name: "send_session_message", args: { sessionId: target.id, message: "What changed?" } }), say("Nothing changed."), say("No changes."));
    const follow = await kit.agent.run({ action: "send", sessionId: result.sessionId, text: "لطفا به سشن " + target.id + " پیام بفرست" }, { onQuestion: "stop" });
    expect(follow.outcome.reason).toBe("permission");
    await answer(result.sessionId, "allow", events);
    expect(of(read(result.sessionId), "tool.result").at(-1)?.payload.ok).toBe(true);
    expect(kit.agent.view(target.id).lastText).toBe("Nothing changed.");
    load(calls({ name: "session_progress", args: { sessionId: target.id } }), say("It ended."));
    await kit.restart().run({ action: "send", sessionId: result.sessionId, text: "نتیجه سشن " + target.id + " رو بگو" }, { onQuestion: "stop" });
    expect(JSON.stringify(bodies(fake).at(-1))).toContain("Nothing changed.");
  });

  it("cancels the supervised turn and prevents another dispatch", async () => {
    await setup();
    load(calls({ name: "start_session", args: { title: "Test", message: "Test" } }), say("Should not be sent."));
    const events: StoredEvent[] = [];
    const result = await kit.agent.run({
      action: "start", title: "Supervisor", model: { accountId: kit.accountId, modelKey: "lead-model" },
      folders: [project], text: ping, mode: "manual",
    }, { onQuestion: "stop", onEvent: (event) => {
      events.push(event);
      if (event.type === "session.created" && event.payload.supervisedBy) kit.agent.cancel(event.payload.supervisedBy.sessionId);
    } });
    const cancelled = await kit.agent.run({ action: "answer", sessionId: result.sessionId, text: "allow" }, { onQuestion: "stop", onEvent: (event) => {
      events.push(event);
      if (event.type === "session.created" && event.payload.supervisedBy) kit.agent.cancel(event.payload.supervisedBy.sessionId);
    } });
    expect(cancelled.outcome.status).toBe("cancelled");
    expect(of(events, "turn.ended").map((e) => e.payload.reason)).toEqual(["cancelled", "cancelled"]);
    expect(bodies(fake)).toHaveLength(1);
  });

  it("keeps a supervised session from delegating again even if the model invents a call", async () => {
    await setup();
    load(calls({ name: "start_session", args: { title: "Test", message: "Test" } }), calls({ name: "start_session", args: { title: "Extra", message: "Extra task." } }), say("Reply."), say("Done."));
    const events: StoredEvent[] = [];
    const result = await start(ping, "manual", events);
    await answer(result.sessionId, "allow", events);
    expect(listSessions(kit.opened, kit.agent)).toHaveLength(2);
    expect(of(events, "tool.result").some((e) => e.payload.code === "denied")).toBe(true);
  });

  it("rejects a disabled model, an unregistered project and a denied scope", async () => {
    await setup();
    kit.opened.repos.providers.setEnabledModels(kit.accountId, ["lead-model"]);
    const events: StoredEvent[] = [];
    load(calls({ name: "start_session", args: { title: "Review", model: "worker-model", message: "Review." } }), say("Unavailable."));
    const result = await start("Open a new session with worker-model to review.", "manual", events);
    expect(of(events, "tool.result")[0]!.payload.output).toContain("unavailable");
    load(calls({ name: "start_session", args: { title: "Review", project: "Missing", message: "Review." } }), say("Missing."));
    await kit.agent.run({ action: "send", sessionId: result.sessionId, text: "Open a new session in Missing." }, { onQuestion: "stop" });
    const env = kit.agent.view(result.sessionId).created!.environmentId;
    kit.opened.repos.permissionRules.create({ environmentId: env, tool: "start_session", decision: "deny", pattern: "*" });
    load(calls({ name: "start_session", args: { title: "Test", message: "Test" } }), say("Denied."));
    await kit.agent.run({ action: "send", sessionId: result.sessionId, text: ping }, { onQuestion: "stop" });
    expect(listSessions(kit.opened, kit.agent)).toHaveLength(1);
    expect(of(read(result.sessionId), "tool.result").map((e) => e.payload.ok)).toEqual([false, false, false]);
  });
});

describe("P14 a leader and two workers finish a three-part task (proof 1)", () => {
  it("runs a Sarvam worker through a tool result and a restart, keeping its trace local to that model", async () => {
    await setup();
    const worker = "deepseekv4.1-flash-1017";
    const repo = kit.opened.repos.providers;
    const saved = kit.providers.modelFor(kit.accountId, "worker-model").passport;
    repo.addModel({ providerAccountId: kit.accountId, modelKey: worker, displayName: worker,
      passport: { ...saved, modelKey: worker, thinking: "none", wire: { maxTokensField: "max_tokens" } }, enabled: true });
    repo.setEnabledModels(kit.accountId, ["lead-model", worker]);
    kit.opened.db.run("UPDATE provider_accounts SET base_url = ? WHERE id = ?", "https://api.sarvam.ai/v2", kit.accountId);
    const request = openaiAdapter.chatRequest;
    const adapter = vi.spyOn(openaiAdapter, "chatRequest").mockImplementation((endpoint, ...args) =>
      ({ ...request(endpoint, ...args), url: fake.baseUrl + "/chat/completions" }));
    try {
      fake.load({ dialect: "router", turns: [
        split("price"), spawn("price"),
        { reply: { kind: "tool_calls", thinking: "Worker trace", calls: [{ name: "read_file", arguments: '{"path":"package.json"}', id: "read_package" }] } },
        say("Pong from the child."), say("The worker replied."),
      ] });
      const events: StoredEvent[] = [];
      const result = await start("Open a new child session, send a test message and report the reply.", "manual", events);
      await answer(result.sessionId, "orchestra", events);
      const child = of(events, "worker.spawned")[0]!.payload.childSessionId;
      const requests = fake.requests.filter(r => r.path.endsWith("/chat/completions")).map(r => JSON.parse(r.body));
      const turns = requests.filter(r => r.model === worker);
      expect(turns).toHaveLength(2);
      expect(turns[0]).toMatchObject({ max_completion_tokens: 4096, tool_choice: "auto", parallel_tool_calls: false, stream_options: { include_usage: true } });
      expect(turns[1].messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: "assistant", reasoning_content: "Worker trace", tool_calls: [expect.objectContaining({ id: "read_package" })] }),
        expect.objectContaining({ role: "tool", tool_call_id: "read_package" }),
      ]));
      expect(JSON.stringify(requests.filter(r => r.model !== worker))).not.toContain("Worker trace");
      const restarted = kit.restart();
      fake.load({ turns: [say("After restart."), say("After switch.")] });
      await restarted.run({ action: "send", sessionId: child, text: "Continue" }, { onQuestion: "stop" });
      expect(JSON.stringify(bodies(fake)[0]?.messages)).toContain("Worker trace");
      restarted.switchModel(child, { accountId: kit.accountId, modelKey: "lead-model" }, "user", "Switch");
      await restarted.run({ action: "send", sessionId: child, text: "Review" }, { onQuestion: "stop" });
      const switched = JSON.stringify(bodies(fake)[1]?.messages);
      expect(switched).toContain("read_package");
      expect(switched).not.toContain("Worker trace");
    } finally {
      adapter.mockRestore();
    }
  });

  it("continues a worker answer across output limits and reports the whole reply", async () => {
    await setup();
    const parts = ["پاسخ", " این", " کارگر", " کامل", " است."];
    load(split("price"), spawn("price"), ...parts.slice(0, -1).map(text => ({
      reply: { kind: "text" as const, text, cutAtLimit: true },
    })), say(parts.at(-1)!), say("The worker replied."));
    const events: StoredEvent[] = [];
    const result = await start("Open a new child session, send a test message and report the reply.", "manual", events);
    await answer(result.sessionId, "orchestra", events);
    const child = of(events, "worker.spawned")[0]!.payload.childSessionId;
    expect(kit.restart().view(child).lastText).toBe(parts.join(""));
    expect(of(read(child), "turn.ended").at(-1)?.payload).toMatchObject({ reason: "stop", steps: 5 });
    expect(JSON.stringify(bodies(fake).at(-1))).toContain(parts.join(""));
  });

  it("offers a single worker for an explicit session test and returns its reply", async () => {
    await setup();
    load(split("price"), spawn("price"), say("Pong from the child."), say("The worker replied."));
    const events: StoredEvent[] = [];
    const result = await start("Open a new child session, send a test message and report the reply.", "manual", events);
    expect(result.outcome.status).toBe("needs_user");
    expect(of(events, "worker.spawned")).toHaveLength(0);
    const request = JSON.parse(fake.requests.find((entry) => entry.path.endsWith("/chat/completions"))!.body);
    expect(JSON.stringify(request.messages)).toContain("fresh child session");
    expect(request.tools.map((tool: { function: { name: string } }) => tool.function.name)).toContain("split_task");
    await answer(result.sessionId, "orchestra", events);
    expect(of(events, "worker.spawned")).toHaveLength(1);
    expect(JSON.stringify(of(events, "tool.result"))).toContain("Pong from the child.");
  });

  it("reports unavailable delegation without exposing its tools", async () => {
    await setup({ setting: "never" });
    load(say("No worker."));
    const events: StoredEvent[] = [];
    await start("یک کارگر جدید شروع کن و یک پیام تست بفرست", "manual", events);
    expect(JSON.stringify(bodies(fake))).toContain("turned off");
    expect(bodies(fake)).toHaveLength(1);
    expect(of(events, "worker.spawned")).toHaveLength(0);
  });

  it("reports available desktop orchestration in a capability question without starting any worker", async () => {
    await setup();
    load(say("This session can split work when you ask."));
    const events: StoredEvent[] = [];
    const result = await start("How does orchestration work in this session?", "manual", events);
    expect(result.outcome.status).toBe("done");
    const request = JSON.parse(fake.requests.find((entry) => entry.path.endsWith("/chat/completions"))!.body) as { messages: unknown[]; tools: { function: { name: string } }[] };
    expect(JSON.stringify(request.messages)).toContain("The split_task and spawn_worker tools are available.");
    expect(request.tools.map((tool) => tool.function.name)).toEqual(expect.arrayContaining(["split_task", "spawn_worker"]));
    expect(of(events, "orchestra.offered")).toEqual([]);
    expect(of(events, "tool.started")).toEqual([]);
  });

  it("offers three ways with forecasts, starts two workers in fresh child sessions, judges each by its checks, and ends with a true card", async () => {
    await setup({ memory: true });
    load(
      split("price", "tax", "label"),
      spawn("price"),
      doPart("price"), say("formatPrice is in, with its test."), // worker 1
      spawn("tax"),
      doPart("tax"), say("addTax is in, with its test."), // worker 2
      contract("The three helpers are in and the tests pass"), // SP2: the leader's criteria before its own change
      doPart("label"), // the leader's own part
      say("All three helpers are in. The checks decide."),
    );
    const events: StoredEvent[] = [];
    const first = await start("Add three shop helpers: formatPrice, addTax and makeLabel, each with a test.", "accept_edits", events);
    // The offer waits for the person.
    expect(first.outcome).toMatchObject({ status: "needs_user", reason: "question" });
    const leader = first.sessionId;
    const offered = of(read(leader), "orchestra.offered")[0]!.payload;
    expect(offered.parts.map((p) => p.title)).toEqual(["Add formatPrice", "Add addTax", "Add makeLabel"]);
    expect(offered.options.map((o) => o.choice)).toEqual(["alone", "cheap", "orchestra"]);
    for (const o of offered.options) expect(o.cost).toBeGreaterThan(0);
    expect(offered.basis).toMatch(/^An estimate, not a quote/);
    // The leader's first request offered both tools; the request had the leader model.
    expect(JSON.stringify(bodies(fake)[0]!)).toContain("spawn_worker");

    const done = await answer(leader, "orchestra", events);
    expect(done.outcome.status).toBe("done");
    const log = read(leader);
    expect(of(log, "orchestra.chosen")[0]!.payload).toMatchObject({ choice: "orchestra", by: "user" });
    // Two children, each a session of its own under the leader, on the worker model, with a written brief.
    const spawned = of(log, "worker.spawned").map((e) => e.payload);
    expect(spawned).toHaveLength(2);
    const children = kit.opened.repos.sessions.children(leader);
    expect(children.map((c) => c.id)).toEqual(spawned.map((s) => s.childSessionId));
    for (const [i, s] of spawned.entries()) {
      const child = read(s.childSessionId);
      const created = child[0]!;
      expect(created.type).toBe("session.created");
      expect(created.payload).toMatchObject({ parentSessionId: leader, brief: brief(i === 0 ? "price" : "tax"), mode: "accept_edits" });
      expect(kit.providers.modelById((created.payload as { modelId: string }).modelId).modelKey).toBe("worker-model");
      // A fresh context: the worker's first request holds its brief and none of the leader's conversation.
      expect(allValid(child)).toBe(true);
      expect(lastCard(child)?.verdict).toBe("done");
    }
    const workerAsks = bodies(fake).filter((b) => b.model === "worker-model");
    expect(workerAsks.length).toBe(4);
    expect(JSON.stringify(workerAsks[0]!.messages)).toContain("You are a worker on one part");
    const firstWorkerRequest = JSON.parse(fake.requests.filter((request) => request.path.endsWith("/chat/completions") && JSON.parse(request.body).model === "worker-model")[0]!.body) as { tools?: { function: { name: string } }[] };
    expect(firstWorkerRequest.tools?.map((tool) => tool.function.name)).toEqual(expect.arrayContaining(["memory_search", "memory_open", "work_get_state"]));
    expect(JSON.stringify(workerAsks[0]!.messages)).not.toContain("Add three shop helpers");
    // Each worker was judged by the checks that ran, in its own session.
    const reports = of(log, "worker.reported").map((e) => e.payload);
    expect(reports.map((r) => [r.verified, r.verdict, r.covered, r.changed])).toEqual([[true, "done", true, true], [true, "done", true, true]]);
    expect(reports[0]!.checks).toMatch(/test: 2 passed, 0 failed \(exit 0\)/);
    // The leader's final checks ran over the whole result (three helpers, four test files), and the card is true.
    const card = lastCard(log)!;
    expect(card.verdict).toBe("done");
    expect(card.checks[0]!.result).toEqual({ ok: true, passed: 4, failed: 0, skipped: 0 });
    expect(card.workers?.map((w) => [w.title, w.verified])).toEqual([["Add formatPrice", true], ["Add addTax", true]]);
    for (const k of ["price", "tax", "label"] as PartKey[]) expect(readFileSync(join(project, PARTS[k].file), "utf8")).toBe(PARTS[k].code());
    expect(allValid(log)).toBe(true);
  });
});

describe("P14 a worker that lies is caught by its check (proof 2)", () => {
  it("the worker says it passed; its checks failed; the report is marked wrong; the leader fixes it and only then is the task done", async () => {
    await setup();
    load(
      split("price", "tax"),
      spawn("price"),
      doPart("price", true), say("All tests pass. formatPrice is done."), // the lie: the helper is wrong
      say("Fixed. Everything passes now."), // told the checks failed, it changes nothing and claims success again
      contract("formatPrice and addTax are in and the tests pass"), // SP2: the leader's criteria before its own change
      write(PARTS.price.file, PARTS.price.code()), // the leader fixes it itself
      doPart("tax"),
      say("Both helpers are done."),
    );
    const events: StoredEvent[] = [];
    const first = await start("Add formatPrice and addTax, each with a test.", "bypass", events);
    const leader = first.sessionId;
    const done = await answer(leader, "orchestra", events);
    expect(done.outcome.status).toBe("done");
    const log = read(leader);
    const report = of(log, "worker.reported")[0]!.payload;
    expect(report).toMatchObject({ claimed: true, verified: false, verdict: "failed" });
    expect(report.checks).toMatch(/test: 1 passed, 1 failed \(exit 1\)/);
    // What the leader was told: the checks, and that the worker's own report is wrong.
    const result = log.find((e) => e.type === "tool.result" && e.payload.callId === of(log, "worker.spawned")[0]!.payload.callId)!.payload as { ok: boolean; output: string };
    expect(result.ok).toBe(false);
    expect(result.output).toContain("Its own report says it succeeded; that report is wrong: the checks decide.");
    // The worker's own card says failed; the leader's final card is true only after the fix, over the whole result.
    expect(lastCard(read(report.childSessionId))?.verdict).toBe("failed");
    expect(lastCard(log)?.verdict).toBe("done");
    expect(of(log, "verify.ended").at(-1)!.payload.outcome).toBe("passed");
  });

  it("a worker in another folder that still fails keeps the whole task from being done: the leader is told, then stops on no progress", async () => {
    await setup();
    const other = mkdtempSync(join(tmpdir(), "cairn-p14-other-"));
    try {
      mkdirSync(join(other, "src"));
      mkdirSync(join(other, "test"));
      writeFileSync(join(other, "package.json"), JSON.stringify({ name: "other", private: true, scripts: { test: "node --test" } }, null, 2));
      const found = op({ op: "checks", folder: other });
      if (found.op === "checks") op({ op: "checks.confirm", folder: other, checks: found.checks.detected });
      const parts = { parts: [{ title: PARTS.price.title, brief: brief("price"), folder: other }, { title: PARTS.tax.title, brief: brief("tax") }] };
      // A worker in the other folder, wrong each time, that says it is done twice; each attempt writes a little differently.
      const failingWorker = (n: number): Turn[] => [
        { reply: { kind: "tool_calls", calls: [{ name: "write_file", arguments: JSON.stringify({ path: PARTS.price.file, content: `${PARTS.price.code(true)}// attempt ${n}\n` }), id: `wp${n}` }, { name: "write_file", arguments: JSON.stringify({ path: PARTS.price.testFile, content: PARTS.price.test }), id: `wt${n}` }] } },
        say("Done, it works."),
        say("Done."),
      ];
      load(
        calls({ name: "split_task", args: parts }),
        spawn("price", { folder: other }), ...failingWorker(1),
        say("Both parts are done."), // the leader claims done: told a worker still fails
        spawn("price", { folder: other }), ...failingWorker(2), // it tries the part again: the same failure
        say("Both parts are done now."), // told again
        spawn("price", { folder: other }), ...failingWorker(3), // a third time: no progress
        say("Done."),
      );
      const events: StoredEvent[] = [];
      const leader = (await start("Add formatPrice (in the other project) and addTax.", "bypass", events)).sessionId;
      const r = await answer(leader, "Continue", events);
      expect(r.outcome).toMatchObject({ status: "failed", reason: "checks_failed" });
      const log = read(leader);
      expect(of(log, "orchestra.chosen")[0]!.payload.choice).toBe("orchestra"); // "Continue" is the person's yes to the orchestra
      expect(of(log, "worker.reported").map((e) => e.payload)).toMatchObject([{ verified: false, covered: false, claimed: true }, { verified: false }, { verified: false }]);
      const told = of(log, "message.user").filter((e) => e.payload.source === "checks").map((e) => e.payload.text);
      expect(told.length).toBe(2);
      expect(told[0]).toContain("the whole task is not done");
      expect(of(log, "verify.ended").map((e) => e.payload.outcome)).toEqual(["fed_back", "fed_back", "no_progress"]);
      const card = lastCard(log)!;
      expect(card.verdict).toBe("failed");
      expect(card.stopped).toBe("no_progress");
      expect(card.stuck).toContain('"Add formatPrice"');
      expect(card.stuck).toContain("test: 0 passed, 1 failed");
      expect(of(log, "orchestra.result")[0]!.payload).toMatchObject({ workers: 3, failingWorkers: 1 });
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("a leader that stops without acting on a failing worker ends at once, and its card names the worker", async () => {
    await setup();
    const other = mkdtempSync(join(tmpdir(), "cairn-p14-other-"));
    try {
      mkdirSync(join(other, "src"));
      mkdirSync(join(other, "test"));
      writeFileSync(join(other, "package.json"), JSON.stringify({ name: "other", private: true, scripts: { test: "node --test" } }, null, 2));
      const found = op({ op: "checks", folder: other });
      if (found.op === "checks") op({ op: "checks.confirm", folder: other, checks: found.checks.detected });
      load(
        calls({ name: "split_task", args: { parts: [{ title: PARTS.price.title, brief: brief("price"), folder: other }, { title: PARTS.tax.title, brief: brief("tax") }] } }),
        spawn("price", { folder: other }), doPart("price", true), say("Done."), say("Done."),
        say("Both parts are done."), // told a worker still fails
        say("It is done."), // stops again without doing anything about it
      );
      const leader = (await start("Add formatPrice (in the other project) and addTax.", "bypass", [])).sessionId;
      const r = await answer(leader, "orchestra", []);
      expect(r.outcome).toMatchObject({ status: "failed", reason: "checks_failed" });
      const card = lastCard(read(leader))!;
      expect(card.verdict).toBe("failed");
      expect(card.stuck).toContain('the leader stopped while a worker\'s checks still fail');
      expect(card.stuck).toContain('"Add formatPrice"');
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("P14 the forecast against the real cost (proof 3)", () => {
  it("the result puts the chosen option's forecast beside the real cost, split by model across the leader and its workers", async () => {
    await setup();
    load(split("price", "tax"), spawn("price"), doPart("price"), say("Done."), spawn("tax"), doPart("tax"), say("Done."), say("Both are in."));
    const events: StoredEvent[] = [];
    const leader = (await start("Add formatPrice and addTax.", "bypass", events)).sessionId;
    await answer(leader, "orchestra", events);
    const log = read(leader);
    const offered = of(log, "orchestra.offered")[0]!.payload;
    const result = of(log, "orchestra.result")[0]!.payload;
    expect(result.choice).toBe("orchestra");
    expect(result.forecast).toBe(offered.options.find((o) => o.choice === "orchestra")!.cost);
    expect(result.actual).toBeGreaterThan(0);
    const lead = kit.providers.modelFor(kit.accountId, "lead-model").id;
    const work = kit.providers.modelFor(kit.accountId, "worker-model").id;
    expect(result.byModel.map((m) => m.modelId).sort()).toEqual([lead, work].sort());
    // The split adds up to the real usage recorded in the leader's and the workers' own logs.
    const all = [log, ...kit.opened.repos.sessions.children(leader).map((c) => read(c.id))].flat();
    const usage = of(all, "usage.recorded").filter((e) => e.sessionId !== leader || e.seq >= of(log, "orchestra.offered")[0]!.seq);
    const sum = (id: string) => Math.round(usage.filter((u) => u.payload.modelId === id).reduce((s, u) => s + u.payload.cost, 0) * 1e6) / 1e6;
    expect(result.byModel.find((m) => m.modelId === lead)!.cost).toBe(sum(lead));
    expect(result.byModel.find((m) => m.modelId === work)!.cost).toBe(sum(work));
    expect(result.actual).toBeCloseTo(sum(lead) + sum(work), 6);
    // Printed for PROGRESS: the forecast beside the real figure.
    console.log(`[p14] forecast ${JSON.stringify(offered.options.map((o) => [o.choice, o.cost]))} actual ${result.actual} by model ${JSON.stringify(result.byModel.map((m) => [m.modelId === lead ? "lead" : "worker", m.cost, m.requests]))}`);
  });

  it("says plainly when the orchestra is not cheaper, and Automatic then keeps the strong model alone", async () => {
    // A worker model almost as dear as the leader: the leader's own calls and the workers' fresh contexts cost more.
    await setup({ setting: "auto", workerPrice: { inputPerMTok: 2.8, outputPerMTok: 14, cachedInputPerMTok: 0.28 } });
    load(split("price", "tax"), contract("formatPrice and addTax are in and the tests pass"), doPart("price"), doPart("tax"), say("Both are in."));
    const events: StoredEvent[] = [];
    const r = await start("Add formatPrice and addTax.", "bypass", events);
    expect(r.outcome.status).toBe("done");
    const log = read(r.sessionId);
    const offered = of(log, "orchestra.offered")[0]!.payload;
    console.log(`[p14] not-cheaper case ${JSON.stringify(offered.options.map((o) => [o.choice, o.cost, o.tokensIn, o.calls]))} ${offered.basis}`);
    expect(offered.cheaper).toBe(false);
    expect(offered.recommended).toBe("alone");
    expect(offered.options[2]!.note).toMatch(/^Not cheaper here: .* The leader's own calls cost .*each worker reads Cairn's instructions and its files again/);
    expect(of(log, "orchestra.chosen")[0]!.payload).toMatchObject({ choice: "alone", by: "auto" });
    expect(of(log, "question.asked")).toHaveLength(0);
    expect(of(log, "worker.spawned")).toHaveLength(0);
    expect(of(log, "orchestra.result")[0]!.payload).toMatchObject({ choice: "alone", workers: 0 });
  });

  it("Automatic picks the orchestra when the forecast says it is cheaper; Never shows no orchestra tools at all", async () => {
    await setup({ setting: "auto" });
    load(split("price", "tax"), say("ok"));
    const r = await start("Add formatPrice and addTax.", "bypass", []);
    expect(of(read(r.sessionId), "orchestra.chosen")[0]!.payload).toMatchObject({ choice: "orchestra", by: "auto" });
    expect(of(read(r.sessionId), "orchestra.permission")[0]!.payload).toMatchObject({ state: "granted", by: "auto" });
    kit.close();
    await setup({ setting: "never" });
    load(say("I will do it myself."));
    await start("Add formatPrice and addTax.", "bypass", []);
    expect(JSON.stringify(bodies(fake)[0]!)).not.toContain("spawn_worker");
    expect(JSON.stringify(bodies(fake)[0]!)).not.toContain("split_task");
  });

  it("the forecast's arithmetic: more parts and dearer leaders favour the orchestra; tiny parts do not", () => {
    const lead = testPassport("openai", { tier: "strong", prices: { currency: "USD", inputPerMTok: 3, outputPerMTok: 15, cachedInputPerMTok: 0.3 } });
    const cheap = testPassport("openai", { tier: "fast", prices: { currency: "USD", inputPerMTok: 0.25, outputPerMTok: 1.25, cachedInputPerMTok: 0.025 } });
    const parts = (n: number, read: number) => Array.from({ length: n }, (_, i) => ({ title: `p${i}`, briefTokens: 80, readTokens: read }));
    const big = forecastOffer({ parts: parts(4, 6_000), leaderContextTokens: 20_000, leaderFixedTokens: 6_000, workerFixedTokens: 5_000, leader: lead, worker: cheap });
    expect(big.cheaper).toBe(true);
    expect(big.recommended).toBe("orchestra");
    const near = testPassport("openai", { tier: "strong", prices: { currency: "USD", inputPerMTok: 2.9, outputPerMTok: 14.5, cachedInputPerMTok: 0.29 } });
    const tiny = forecastOffer({ parts: parts(2, 200), leaderContextTokens: 7_000, leaderFixedTokens: 6_000, workerFixedTokens: 6_000, leader: lead, worker: near });
    expect(tiny.cheaper).toBe(false);
    expect(tiny.recommended).toBe("alone");
    const unpriced = forecastOffer({ parts: parts(2, 200), leaderContextTokens: 7_000, leaderFixedTokens: 6_000, workerFixedTokens: 6_000, leader: lead, worker: { ...cheap, prices: null } });
    expect(unpriced.options[2]!.cost).toBeNull();
    expect(unpriced.cheaper).toBe(false);
    expect(unpriced.options[2]!.note).toMatch(/price is not known/);
  });
});

describe("P14 the standing permission (D-P14-01, proof 4)", () => {
  it("one continue starts three workers in a row with no question; after the person takes it back, the next start asks", async () => {
    await setup();
    load(
      split("price", "tax", "label"),
      spawn("price"), doPart("price"), say("Done."),
      spawn("tax"), doPart("tax"), say("Done."),
      spawn("label"), doPart("label"), say("Done."),
      spawn("price"), // a fourth start, after the permission was taken back
    );
    const events: StoredEvent[] = [];
    const leader = (await start("Add three helpers.", "accept_edits", events)).sessionId;
    let reports = 0;
    const r = await kit.agent.run({ action: "answer", sessionId: leader, text: "continue" }, {
      onQuestion: "stop",
      onEvent: (e) => {
        events.push(e);
        // The person takes the permission back once the third worker reported (outside the write, as a window op).
        if (e.sessionId === leader && e.type === "worker.reported" && ++reports === 3) setTimeout(() => op({ op: "orchestra.revoke", sessionId: leader }), 0);
      },
    });
    const log = read(leader);
    const asked = of(log, "permission.asked");
    expect(of(log, "worker.spawned").map((e) => e.payload.by)).toEqual(["standing", "standing", "standing"]);
    expect(of(log, "permission.answered").map((e) => e.payload.by)).toEqual(["standing", "standing", "standing"]);
    expect(of(log, "orchestra.permission").map((e) => [e.payload.state, e.payload.by])).toEqual([["granted", "user"], ["revoked", "user"]]);
    expect(of(log, "orchestra.permission")[0]!.payload.covers).toContain("does not change the mode, lift a guard, skip a question in a worker, or open the architecture gate");
    // The fourth start asked, and the run waits for the person.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.payload.sentence).toBe(`Start a worker for "Add formatPrice" on Worker Model in ${project}?`);
    expect(asked[0]!.payload.always).toBe(false);
    expect(r.outcome).toMatchObject({ status: "needs_user", reason: "permission" });
    // A revoke with nothing in force says so.
    expect(() => op({ op: "orchestra.revoke", sessionId: leader })).toThrow(/No standing permission is in force/);
  });

  it("never widens anything: a worker in Manual still asks for its write; a disk wipe is refused in a worker", async () => {
    await setup();
    load(split("price", "tax"), spawn("price"), doPart("price"));
    const leader = (await start("Add two helpers.", "manual", [])).sessionId;
    const r = await answer(leader, "orchestra", []);
    const child = kit.opened.repos.sessions.children(leader)[0]!;
    const cl = read(child.id);
    // The standing permission started the worker without a question; the worker's own write was still asked.
    expect(of(read(leader), "worker.spawned")[0]!.payload.by).toBe("standing");
    expect(of(cl, "permission.asked")[0]!.payload).toMatchObject({ mode: "manual" });
    expect(of(read(leader), "worker.reported")[0]!.payload).toMatchObject({ verified: false });
    expect(of(read(leader), "worker.reported")[0]!.payload.stuck).toMatch(/waiting for you/);
    expect(r.outcome.status).not.toBe("done");
    kit.close();

    await setup();
    load(split("price", "tax"), spawn("price"), calls({ name: "run_command", args: { command: "wipefs -a \\\\.\\PhysicalDrive9" } }), say("Done."), say("Stopping."));
    const leader2 = (await start("Add two helpers.", "bypass", [])).sessionId;
    await answer(leader2, "orchestra", []);
    const c2 = read(kit.opened.repos.sessions.children(leader2)[0]!.id);
    expect(of(c2, "guard.refused")[0]!.payload.guard).toBe("destructive");
    expect(of(c2, "tool.started").some((e) => (c2.find((x) => x.type === "tool.call.requested" && x.payload.callId === e.payload.callId)?.payload as { tool?: string } | undefined)?.tool === "run_command")).toBe(false);
  });

  it("the architecture gate holds for a worker exactly as for its leader", async () => {
    const empty = mkdtempSync(join(tmpdir(), "cairn-p14-empty-"));
    try {
      await setup({ architecture: true });
      load(split("price", "tax"), spawn("price"), write("app.js", "x\n"), say("Done."), say("Stopping."));
      const leader = (await start("Add two helpers.", "bypass", [], empty)).sessionId;
      await answer(leader, "orchestra", []);
      const c = read(kit.opened.repos.sessions.children(leader)[0]!.id);
      expect(of(c, "architecture.required")).toHaveLength(1);
      expect(of(c, "file.changed")).toHaveLength(0);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("P14 the architecture challenge by a second model (D-P14-02, proof 5)", () => {
  const ANSWERS = [
    { id: "owner", answer: "My own product" },
    { id: "users", answer: "I want it to grow" },
    { id: "money", answer: "Yes" },
    { id: "live", answer: "Yes" },
    { id: "maintainer", answer: "Me alone; I know Python" },
    { id: "budget", answer: "About $50 a month; six weeks" },
  ];
  const option = (name: string) => ({ name, summary: `${name} in one line.`, load: "l", cost: "c", maintenance: "m", aiFluency: "a", breaks: "b", changeCost: "x" });
  const proposal = say(`\`\`\`json\n${JSON.stringify({ assumptions: ["Peak of 2,000 at once."], options: ["Django", "Node", "Phoenix"].map(option), preferred: "Django" })}\n\`\`\``);

  for (const two of [true, false]) {
    it(two ? "with two models, the other model attacks the preferred option, and the record names both" : "with one model, the same model does both, and the record says so", async () => {
      const empty = mkdtempSync(join(tmpdir(), "cairn-p14-arch-"));
      try {
        await setup({ architecture: true });
        if (!two) kit.providers.setModels(kit.accountId, ["lead-model"]);
        load(write("app.py", "x\n"), say("The architecture comes first."), proposal, say("- It breaks at ten times the users.\nThe choice still stands."));
        const sid = (await start("Build a ticket shop", "bypass", [], empty)).sessionId;
        kit.architecture.answer(sid, ANSWERS);
        await kit.architecture.propose(sid);
        await kit.architecture.challenge(sid);
        const asks = bodies(fake);
        expect(asks.at(-2)!.model).toBe("lead-model"); // the comparison
        expect(asks.at(-1)!.model).toBe(two ? "worker-model" : "lead-model"); // the attack
        const ch = of(read(sid), "architecture.challenged")[0]!.payload;
        expect(ch).toMatchObject({ modelId: two ? "Worker Model" : "Lead Model", writerModelId: "Lead Model", sameModel: !two });
        // The challenge's cost is recorded under the session, by the model that made it.
        const models = new Set(of(read(sid), "usage.recorded").map((u) => kit.providers.modelById(u.payload.modelId).modelKey));
        expect(models.has("worker-model")).toBe(two);
        kit.architecture.confirm(sid, "Django");
        const md = readFileSync(join(empty, "docs", "DECISIONS.md"), "utf8");
        expect(md).toContain(two ? "Attacked by Worker Model, a different model from Lead Model, which wrote the comparison." : "Attacked by Lead Model, the same model that wrote the comparison: only one model is set up.");
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    });
  }
});

describe("P14 the rules by code", () => {
  const priced = (id: string, tier: "frontier" | "strong" | "fast" | "unknown", price: number | null, account = "a1", tools = true): Priced => ({
    id,
    displayName: id,
    modelKey: id,
    providerAccountId: account,
    passport: testPassport("openai", { tier, tools: { supported: tools ? "yes" : "no", parallel: false, forced: false }, prices: price === null ? null : { currency: "USD", inputPerMTok: price, outputPerMTok: price * 5, cachedInputPerMTok: price / 10 } }),
  });
  it("the worker model is the cheapest that uses tools and has a known price, never the leader itself", () => {
    const lead = priced("lead", "strong", 3);
    expect(workerModel(lead, [lead, priced("mini", "fast", 0.25), priced("mid", "fast", 1), priced("notools", "fast", 0.1, "a1", false), priced("unpriced", "fast", null)])?.id).toBe("mini");
    expect(workerModel(lead, [lead, priced("dear", "frontier", 5)])).toBeUndefined();
    expect(workerModel(priced("x", "strong", null), [priced("mini", "fast", 0.25)])).toBeUndefined();
  });
  /**
   * Ramin, 2026-12-08: on his own machine the orchestra was never offered, so a task he approved as orchestra work was
   * done by the leader alone. The cause is here. His leader was a free model priced 0, and his provider's list marks
   * almost every model's tool support "unknown" (534 of 581 enabled models), so no candidate passed the old test of
   * `tools.supported === "yes"` and *no cheaper worker existed at all*. Tool support that Cairn has not proved yet is
   * not a model that cannot use tools: a worker runs with tools whatever a passport says, and its checks judge the work.
   */
  const pricedTools = (id: string, tier: "frontier" | "strong" | "fast" | "unknown", price: number, tools: "yes" | "no" | "unknown"): Priced => ({
    id,
    displayName: id,
    modelKey: id,
    providerAccountId: "a1",
    passport: testPassport("openai", { tier, tools: { supported: tools, parallel: false, forced: false }, prices: { currency: "USD", inputPerMTok: price, outputPerMTok: price * 5, cachedInputPerMTok: price / 10 } }),
  });
  it("a free leader's workers are that same model, so nothing is paid for them", () => {
    // Ramin, 2026-12-08: "when the model is free, the workers must be that same model too." Nothing costs less than
    // nothing, and the same model keeps the quality the person chose; the workers' fresh contexts are the saving.
    const free = pricedTools("free", "strong", 0, "unknown");
    expect(workerModel(free, [free, pricedTools("free-sibling", "strong", 0, "unknown"), pricedTools("paid", "fast", 0.5, "unknown")])?.id).toBe("free");
    // The same holds when only paid models are set up beside it: a free leader never sends work to a paid model.
    expect(workerModel(free, [free, pricedTools("paid", "fast", 0.5, "yes")])?.id).toBe("free");
  });
  it("the second model is the strongest other model, another account first; none when only one", () => {
    const w = priced("w", "strong", 3);
    expect(secondModel(w, [w, priced("f", "fast", 1), priced("s2", "strong", 2, "a2"), priced("s1", "strong", 2)])?.id).toBe("s2");
    expect(secondModel(w, [w])).toBeUndefined();
    expect(secondModel(w, [w, { ...priced("w", "strong", 3, "a2"), id: "w-elsewhere" }])).toBeUndefined();
  });
  it("a worker's words are read only to show when they were wrong", () => {
    expect(claimsSuccess("All tests pass. Done.")).toBe(true);
    expect(claimsSuccess("I could not make the test pass.")).toBe(false);
    expect(claimsSuccess(undefined)).toBe(false);
  });
  it("the offer's payload is what the protocol accepts", () => {
    const lead = testPassport("openai", { tier: "strong" });
    const o = forecastOffer({ parts: [{ title: "a", briefTokens: 10, readTokens: 100 }], leaderContextTokens: 1000, leaderFixedTokens: 500, workerFixedTokens: 500, leader: lead, worker: lead });
    const payload: EventPayload<"orchestra.offered"> = { callId: "c1", parts: [{ title: "a", brief: "b" }], leaderModelId: "l", workerModelId: "w", ...o };
    expect(payload.options).toHaveLength(3);
  });
});
