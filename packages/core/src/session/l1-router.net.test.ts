/**
 * L1: Cairn on an OpenRouter-style router (numes.ai's shapes), through the real loop and the real transport, against
 * the scripted fake in its `router` dialect (7313). By P14b's rule: "nothing to serve this request with now" (503
 * provider_unavailable, 429, overload) is a closed path: the session waits, visibly, and sends the same request again by
 * itself; 402 insufficient_credits is a negative answer: it stops at once, in four parts. A free call is recorded as a
 * cost of 0 USD, not as "unpriced". Reasoning is shown as thinking and not sent back as words.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { SettingsService } from "@cairn/db";
import { createLogger } from "@cairn/logging";
import { FakeProvider } from "@cairn/providers/fake";
import { bodies, KEY, makeKit, resetCallIds, say, calls, type Kit, type Turn } from "../__test__/kit.js";
import { Connectivity } from "../connectivity.js";

const fake = new FakeProvider({ script: {} });
let kit: Kit | undefined;
let folder: string;
beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(() => {
  resetCallIds();
  folder = mkdtempSync(join(tmpdir(), "cairn-l1-"));
});
afterEach(() => {
  kit?.close();
  kit = undefined;
  rmSync(folder, { recursive: true, force: true });
});

const log = createLogger({ name: "core", src: "core", echo: () => {} });
const of = <T extends StoredEvent["type"]>(events: readonly StoredEvent[], type: T) => events.filter((e): e is Extract<StoredEvent, { type: T }> => e.type === type);

async function setup(withConnectivity = true, models?: string[]): Promise<Kit> {
  const conn = new Connectivity({ log, backoff: { firstMs: 100, maxMs: 300, refusedMaxMs: 300 }, busyBackoff: { firstMs: 150, maxMs: 400 }, internet: async () => true });
  kit = await makeKit(fake, { ...(withConnectivity ? { connectivity: conn } : {}), ...(models ? { models, passport: { prices: { currency: "USD", inputPerMTok: 0, outputPerMTok: 0, cachedInputPerMTok: 0 } } } : {}) });
  new SettingsService(kit.opened.db).set("learning.mode", false);
  return kit;
}
const load = (...turns: Turn[]) => fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "fake-model" }], turns });
const start = (k: Kit, text: string, events: StoredEvent[], autoModel = false) =>
  k.agent.run({ action: "start", title: "Router", autoModel, model: { accountId: k.accountId, modelKey: "fake-model" }, folders: [folder], mode: "accept_edits", text }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
const chats = () => fake.requests.filter((r) => r.method === "POST").length;

describe("L1 the router's failures through the loop", () => {
  it("503 provider_unavailable twice, then an answer: the session waits for the provider, resends the same request, and is done", async () => {
    const k = await setup();
    // The runner's own bounded retries (2 attempts in the kit) come first; each round of the wait is one more request.
    const busy: Turn = { reply: { kind: "error", error: "provider_unavailable" } };
    load(busy, busy, busy, busy, say("Hello from the router."));
    const events: StoredEvent[] = [];
    const r = await start(k, "Say hello", events);
    expect(r.outcome.status).toBe("done");
    const waits = of(events, "connection.waiting");
    expect(waits.length).toBe(2);
    expect(waits[0]!.payload).toMatchObject({ reason: "provider_busy", provider: "Fake", failure: { kind: "provider", status: 503, code: "provider_unavailable" } });
    const n = waits[0]!.payload.notice;
    expect(n.what).toBe("Fake has no model server available for this request right now (503 provider_unavailable).");
    expect(n.doing).toMatch(/^Cairn is waiting \d+ s and then sends the same request again by itself/);
    expect(n.can).toContain("press Stop");
    expect(waits[1]!.payload.notice.what).toContain("2 times in a row");
    expect(of(events, "connection.resumed").map((e) => e.payload.reason)).toEqual(["provider_busy", "provider_busy"]);
    // The same request each time: the conversation sent was identical (nothing added, nothing lost).
    const sent = bodies(fake).map((b) => JSON.stringify(b.messages));
    expect(new Set(sent).size).toBe(1);
    expect(chats()).toBe(5);
    // A failed request costs nothing recorded; the answer's 0 is recorded as 0 USD, not as unpriced.
    const usage = of(events, "usage.recorded").map((e) => e.payload);
    expect(usage.at(-1)).toMatchObject({ cost: 0, currency: "USD", estimated: false });
  }, 60_000);

  it("429 with Retry-After: the wait is never shorter than what the provider asked for", async () => {
    const k = await setup();
    load({ reply: { kind: "error", error: "rate_limited", retryAfterSeconds: 1 } }, { reply: { kind: "error", error: "rate_limited", retryAfterSeconds: 1 } }, say("ok"));
    const events: StoredEvent[] = [];
    const r = await start(k, "Hi", events);
    expect(r.outcome.status).toBe("done");
    const resumed = of(events, "connection.resumed");
    expect(resumed[0]!.payload.reason).toBe("provider_busy");
    expect(resumed[0]!.payload.waitedMs).toBeGreaterThanOrEqual(950);
  }, 60_000);

  it("a stream cut in-band by the router (200, then an error chunk): the visible text is preserved and the request continues", async () => {
    const k = await setup();
    load({ reply: { kind: "stream_error", text: "This half is kept as words.", error: "provider_unavailable" } }, { reply: { kind: "stream_error", text: "Again cut.", error: "provider_unavailable" } }, say("Whole answer."));
    const events: StoredEvent[] = [];
    const r = await start(k, "Hi", events);
    expect(r.outcome.status).toBe("done");
    const completed = of(events, "message.model.completed").map((e) => JSON.stringify(e.payload.content));
    expect(completed[0]).toContain("This half");
    expect(JSON.stringify(bodies(fake)[1]?.messages)).toContain("This half");
    expect(r.outcome.lastText).toBe("This half is kept as words.Again cut.Whole answer.");
    expect(completed.at(-1)).toContain("Whole answer.");
    expect(of(events, "connection.waiting")[0]!.payload.reason).toBe("provider_busy");
  }, 60_000);

  it("402 insufficient_credits: stops at once, says what happened, what Cairn did and what the person can do; nothing retried", async () => {
    const k = await setup();
    load({ reply: { kind: "error", error: "insufficient_credits" } }, say("never"));
    const events: StoredEvent[] = [];
    const r = await start(k, "Hi", events);
    expect(r.outcome.status).toBe("failed");
    expect(chats()).toBe(1);
    expect(of(events, "connection.waiting")).toEqual([]);
    const err = of(events, "error").at(-1)!.payload;
    expect(err.notice).toMatchObject({ what: "Fake says this account's credit or quota is used up." });
    expect(err.notice!.doing).toContain("does not retry");
    expect(err.notice!.can).toMatch(/Add credit .* or switch to another model/);
  }, 60_000);

  it("reasoning is shown as thinking and the next request does not carry it as words", async () => {
    const k = await setup();
    load({ reply: { kind: "tool_calls", thinking: "I should list the folder first.", calls: [{ name: "list_dir", arguments: '{"path":"."}' }] } }, say("Listed."));
    const events: StoredEvent[] = [];
    const r = await start(k, "What is here?", events);
    expect(r.outcome.status).toBe("done");
    expect(of(events, "thinking.delta").map((e) => e.payload.text).join("")).toBe("I should list the folder first.");
    expect(JSON.stringify(bodies(fake).at(-1)?.messages)).not.toContain("I should list the folder first.");
  }, 60_000);

  it("without connectivity (the CLI's old path) a 503 still stops with its words, as before", async () => {
    const k = await setup(false);
    load({ reply: { kind: "error", error: "provider_unavailable" } });
    const events: StoredEvent[] = [];
    const r = await start(k, "Hi", events);
    expect(r.outcome.status).toBe("failed");
    void calls;
  }, 60_000);
});

describe("B1 a 503 that may mean the model was withdrawn (L1's open question 3)", () => {
  const busy: Turn = { reply: { kind: "error", error: "provider_unavailable" } };
  const listings = () => fake.requests.filter((r) => r.method === "GET" && r.path.endsWith("/models")).length;

  it("a withdrawn model with no eligible substitute asks once at the first 503", async () => {
    const k = await setup();
    fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "another-model" }], turns: [busy, busy, busy, busy, say("never sent")] });
    const events: StoredEvent[] = [];
    const r = await start(k, "Say hello", events);
    expect(r.outcome.status).toBe("needs_user");
    expect(of(events, "connection.waiting")).toEqual([]);
    expect(of(events, "ask.opened")).toHaveLength(1);
    expect(of(events, "ask.opened")[0]!.payload.questions[0]!.text).toContain("returned 503 for fake-model");
    expect(listings()).toBe(1);
    expect(chats()).toBe(1);
  }, 60_000);

  it("switches automatically at the clean step boundary and preserves the request", async () => {
    const k = await setup(true, ["fake-model", "substitute"]);
    fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "substitute" }], turns: [busy, say("Hello on the backup.")] });
    const events: StoredEvent[] = [];
    const r = await start(k, "Say hello", events, true);
    expect(r.outcome).toMatchObject({ status: "done", lastText: "Hello on the backup." });
    expect(chats()).toBe(2);
    expect(listings()).toBe(1);
    expect(bodies(fake).map((b) => b.model)).toEqual(["fake-model", "substitute"]);
    expect(bodies(fake)[1]!.messages).toEqual(bodies(fake)[0]!.messages);
    const abandoned = of(events, "message.model.abandoned")[0]!;
    const switched = of(events, "model.switched")[0]!;
    expect(abandoned.seq).toBeLessThan(switched.seq);
    expect(switched.payload.by).toBe("fallback");
    expect(of(events, "ask.opened")).toEqual([]);
  });

  it("shows the price when switching is off and resumes the same turn after the person chooses", async () => {
    const k = await setup(true, ["fake-model", "substitute"]);
    new SettingsService(k.opened.db).set("models.autoReplace", false);
    fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "substitute" }], turns: [busy, say("Hello after choosing.")] });
    const events: StoredEvent[] = [];
    const r = await start(k, "Say hello", events, true);
    expect(r.outcome.status).toBe("needs_user");
    const card = of(events, "ask.opened")[0]!.payload;
    expect(card.questions[0]!.options[0]?.consequence).toContain("$0 per 1,000 input");
    const originalTurn = of(events, "turn.started")[0]!.turnId;
    k.agent.answerAsk(r.sessionId, card.askId, [{ questionId: "model", option: 0 }], false);
    const resumed = await k.agent.run({ action: "resume", sessionId: r.sessionId }, { onQuestion: "stop" });
    expect(resumed.outcome.status).toBe("done");
    const history = k.opened.events.read(r.sessionId);
    expect(of(history, "model.switched")[0]!.payload).toMatchObject({ by: "user", withdrawn: true });
    expect(of(history, "turn.ended")[0]!.turnId).toBe(originalTurn);
    expect(of(history, "turn.started")).toHaveLength(1);
  });

  it("a configured backup can be lower-tier and more expensive", async () => {
    const k = await setup(true, ["fake-model", "substitute"]);
    const backup = k.providers.modelFor(k.accountId, "substitute");
    k.opened.repos.providers.updatePassport(k.accountId, backup.modelKey, { ...backup.passport, tier: "fast", prices: { currency: "USD", inputPerMTok: 5, outputPerMTok: 10, cachedInputPerMTok: 2 } });
    new SettingsService(k.opened.db).set("models.backup", backup.id);
    fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "substitute" }], turns: [busy, say("Hello.")] });
    const events: StoredEvent[] = [];
    const r = await start(k, "Say hello", events, true);
    expect(r.outcome.status).toBe("done");
    expect(of(events, "model.switched")[0]!.payload).toMatchObject({ to: backup.id, by: "fallback", reason: expect.stringContaining("configured backup") });
  });

  it("keeps the manually pinned model after replay until the person opts into a replacement", async () => {
    const k = await setup(true, ["fake-model", "substitute", "z-second", "z-third"]);
    load(say("First answer."));
    const events: StoredEvent[] = [];
    const initial = await start(k, "Say hello", events, true);
    expect(initial.outcome.status).toBe("done");
    const backup = k.providers.modelFor(k.accountId, "substitute");
    new SettingsService(k.opened.db).set("models.backup", backup.id);

    // The picker can pin the same physical model that Auto chose.
    k.agent.switchModel(initial.sessionId, { accountId: k.accountId, modelKey: "fake-model" }, "user", "Pinned by the person.");
    fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "substitute" }, { id: "z-second" }, { id: "z-third" }], turns: [busy, say("Hello after opting in.")] });
    const sent = await k.agent.run({ action: "send", sessionId: initial.sessionId, text: "Hello again" }, { onQuestion: "stop" });
    expect(sent.outcome.status).toBe("needs_user");
    let history = k.opened.events.read(initial.sessionId);
    expect(of(history, "model.switched").map((e) => e.payload.by)).toEqual(["user"]);
    expect(bodies(fake).map((b) => b.model)).toEqual(["fake-model"]);
    expect(listings()).toBe(1);
    const card = of(history, "ask.opened").at(-1)!.payload;
    expect(card.questions[0]!.text).toContain("its current list omits that model");
    expect(card.questions[0]!.options.map((o) => o.label)).toContain("Check the original model again");

    k.agent.answerAsk(initial.sessionId, card.askId, [{ questionId: "model", option: 0 }], false);
    const resumed = await k.agent.run({ action: "resume", sessionId: initial.sessionId }, { onQuestion: "stop" });
    expect(resumed.outcome).toMatchObject({ status: "done", lastText: "Hello after opting in." });
    history = k.opened.events.read(initial.sessionId);
    expect(of(history, "model.switched").at(-1)!.payload).toMatchObject({ by: "user", to: backup.id });
    expect(of(history, "model.switched").at(-1)!.payload.withdrawn).toBeUndefined();
    expect(bodies(fake).map((b) => b.model)).toEqual(["fake-model", "substitute"]);
    expect(bodies(fake)[1]!.messages).toEqual(bodies(fake)[0]!.messages);
  });

  it("the model still listed: the session waits as before, and the list is read once in the run, not at every round", async () => {
    const k = await setup();
    load(busy, busy, busy, busy, busy, busy, say("Hello."));
    const events: StoredEvent[] = [];
    const r = await start(k, "Say hello", events);
    expect(r.outcome.status).toBe("done");
    expect(of(events, "connection.waiting").length).toBe(3);
    expect(listings()).toBe(1);
  }, 60_000);

  it("a list that cannot be read decides nothing: the session waits, as before", async () => {
    const k = await setup();
    fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "fake-model" }], modelsError: "server", turns: [busy, busy, say("Hello.")] });
    const events: StoredEvent[] = [];
    const r = await start(k, "Say hello", events);
    expect(r.outcome.status).toBe("done");
    expect(of(events, "connection.waiting").length).toBe(1);
  }, 60_000);
});
