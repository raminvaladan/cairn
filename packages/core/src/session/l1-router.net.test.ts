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

async function setup(withConnectivity = true): Promise<Kit> {
  const conn = new Connectivity({ log, backoff: { firstMs: 100, maxMs: 300, refusedMaxMs: 300 }, busyBackoff: { firstMs: 150, maxMs: 400 }, internet: async () => true });
  kit = await makeKit(fake, withConnectivity ? { connectivity: conn } : {});
  new SettingsService(kit.opened.db).set("learning.mode", false);
  return kit;
}
const load = (...turns: Turn[]) => fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "fake-model" }], turns });
const start = (k: Kit, text: string, events: StoredEvent[]) =>
  k.agent.run({ action: "start", title: "Router", model: { accountId: k.accountId, modelKey: "fake-model" }, folders: [folder], mode: "accept_edits", text }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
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

  it("a stream cut in-band by the router (200, then an error chunk): the half reply is discarded and the request sent again", async () => {
    const k = await setup();
    load({ reply: { kind: "stream_error", text: "This half must not be kept as words.", error: "provider_unavailable" } }, { reply: { kind: "stream_error", text: "Again cut.", error: "provider_unavailable" } }, say("Whole answer."));
    const events: StoredEvent[] = [];
    const r = await start(k, "Hi", events);
    expect(r.outcome.status).toBe("done");
    const completed = of(events, "message.model.completed").map((e) => JSON.stringify(e.payload.content));
    expect(completed.some((c) => c.includes("This half"))).toBe(false);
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

  it("the model no longer in the provider's list: the first wait reads the list once and stops in four parts, saying it was withdrawn", async () => {
    const k = await setup();
    fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "another-model" }], turns: [busy, busy, busy, busy, say("never sent")] });
    const events: StoredEvent[] = [];
    const r = await start(k, "Say hello", events);
    expect(r.outcome.status).toBe("failed");
    expect(of(events, "connection.waiting")).toEqual([]);
    const err = of(events, "error").at(-1)!.payload;
    expect(err).toMatchObject({ where: "provider", code: "model_withdrawn", retryable: false });
    expect(err.notice).toMatchObject({ what: "Fake no longer offers fake-model (fake-model).", why: expect.stringContaining("no longer has this model: it was withdrawn"), doing: expect.stringContaining("stopped this task"), can: expect.stringContaining("Switch to another model") });
    expect(listings()).toBe(1);
    // The runner's bounded retries only (2 attempts in the kit): no wait, no request sent again after the list.
    expect(chats()).toBe(2);
  }, 60_000);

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
