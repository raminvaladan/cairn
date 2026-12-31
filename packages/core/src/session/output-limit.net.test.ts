/**
 * A reply cut at the output-token limit (P19 follow-up): two orchestra workers ended their turn on a thinking-only
 * reply with `max_tokens` and left nothing written. The loop must ask again, told to be brief, and give up plainly
 * after three cuts in a row rather than end the turn as if the model had finished.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FakeProvider } from "@cairn/providers/fake";
import { classifyMemory } from "../memory/classifier.js";
import { bodies, calls, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";

const fake = new FakeProvider({ script: {} });
beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
let k: Kit | undefined;
afterEach(() => {
  k?.close();
  k = undefined;
  resetCallIds();
});

const part = (text: string) => ({ reply: { kind: "text" as const, text, cutAtLimit: true } });
const cut = { reply: { kind: "text" as const, text: "", thinking: "Planning a very long file…", cutAtLimit: true } };
const start = (kit: Kit) => kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: ["C:/work/demo"], mode: "manual", text: "Write the module." }, { onQuestion: "stop" });

describe("a reply cut at the output limit", () => {
  it.each([
    ["Persian", ["سلام", "،", "  می‌", "خواهم", " بنویسم", "؟", "\nپایان."]],
    ["English", ["Wait", "…", "  then", "\tgo", "!", "\r\nNext", "."]],
    ["Hindi", ["नम", "स्ते", "!", "  आप", " कैसे", " हैं", "?"]],
    ["Chinese", ["你好", "，", "世界", "！", "\n", "再见", "。"]],
    ["code", ["if (ok) {\n", "\treturn 1", ";", "\n", "}", "\n// done", "\n"]],
    ["emoji", ["👩", "\u200d", "💻", " ", "👍🏽", "🇮🇳", "❤️", "🎉"]],
  ] as const)("preserves every %s fragment and the original language on replay", async (_, pieces) => {
    k = await makeKit(fake, {});
    const answer = pieces.join("");
    fake.load({ turns: [...pieces.slice(0, -1).map(part), say(answer)] });
    const { sessionId, outcome } = await start(k);
    expect(outcome).toMatchObject({ status: "done", steps: pieces.length, lastText: answer });
    expect(k.restart().view(sessionId).lastText).toBe(answer);
    for (const [index, body] of bodies(fake).entries()) {
      const previous = body.messages.filter(m => m.role === "assistant").map(m => m.content).join("");
      expect(previous).toBe(pieces.slice(0, index).join(""));
      if (index) expect(JSON.stringify(body)).toContain("in its original language");
    }
  });

  it("extends the step budget when the last window contains only new symbols", async () => {
    k = await makeKit(fake, { passport: { tier: "unknown" } });
    const pieces = Array.from("!@#$%^&*()_+-=[]{}|:;<>?,./~🙂🎉");
    expect(pieces).toHaveLength(30);
    fake.load({ turns: [...pieces.map(part), say("✓")] });
    const { sessionId, outcome } = await start(k);
    const answer = pieces.join("") + "✓";
    expect(outcome).toMatchObject({ status: "done", steps: 31, lastText: answer });
    expect(k.restart().view(sessionId).lastText).toBe(answer);
  });

  it("advances across standalone symbols and emoji without rerunning a completed tool", async () => {
    k = await makeKit(fake, {});
    const act = calls({ name: "echo", args: { text: "once" } });
    const pieces = ["}", ";", "!", "…", "👩‍💻", "🎉"];
    fake.load({ turns: [act, ...pieces.map(part), act, say("Done.")] });
    const { sessionId, outcome } = await start(k);
    expect(outcome.status).toBe("done");
    const events = k.opened.events.read(sessionId);
    expect(events.filter(e => e.type === "tool.started")).toHaveLength(1);
    expect(events.filter(e => e.type === "tool.result").at(-1)?.payload).toMatchObject({ ok: false, code: "denied" });
  });

  it.each([
    ["invisible controls", [" \t", "\u200b", "\u202e", "\u0000\uFE0F"], 4],
    ["repeated brace", ["}", "}", "}", "}", "}"], 5],
    ["padded emoji", ["🎉", " 🎉", "🎉\u200b", "\t🎉", "\u2066🎉"], 5],
  ] as const)("stops on %s", async (_, pieces, steps) => {
    k = await makeKit(fake, {});
    fake.load({ turns: [...pieces.map(part), say("Unexpected.")] });
    expect((await start(k)).outcome).toMatchObject({ status: "failed", steps });
    expect(bodies(fake)).toHaveLength(steps);
  });

  it("honours an explicit step ceiling even when the output is advancing", async () => {
    k = await makeKit(fake, { limits: { stepCeiling: 2 } });
    fake.load({ turns: [part("پاسخ"), part(" ادامه دارد"), say("تمام.")] });
    const { outcome } = await start(k);
    expect(outcome).toMatchObject({ status: "stopped", reason: "step_ceiling", steps: 2, lastText: "پاسخ ادامه دارد" });
    expect(bodies(fake)).toHaveLength(2);
  });

  it("keeps Persian fragments across more than three limits, joins the answer and replays each part", async () => {
    k = await makeKit(fake, { limits: { maxOutputTokens: 1536 } });
    const pieces = ["در این گزارش", " ابتدا", " نتیجهٔ بررسی", " را توضیح می‌دهم", " و سپس", " راه‌حل را می‌نویسم."];
    fake.load({ turns: [...pieces.slice(0, -1).map(part), say(pieces.join(""))] });
    const { sessionId, outcome } = await start(k);
    expect(outcome).toMatchObject({ status: "done", steps: 6, lastText: pieces.join("") });
    const events = k.opened.events.read(sessionId);
    expect(events.some(e => e.type === "message.model.abandoned")).toBe(false);
    expect(events.filter(e => e.type === "message.user")).toHaveLength(1);
    expect(k.restart().view(sessionId).lastText).toBe(pieces.join(""));
    for (const [index, body] of bodies(fake).entries()) {
      expect(body).toMatchObject({ max_tokens: 1536 });
      expect(JSON.stringify(body)).toContain("1536 output tokens including reasoning");
      if (index) expect(body.messages.at(-1)?.content).toContain("exactly where the visible text ends");
    }
  });

  it("keeps a dropped stream and continues from its last words without replaying a tool", async () => {
    k = await makeKit(fake, {});
    fake.load({ turns: [
      calls({ name: "echo", args: { text: "once" } }),
      { reply: { kind: "text", text: "متن اولیه" }, chunkChars: 64, delivery: { endAfterEvents: 2 } },
      say(" و ادامهٔ پاسخ."),
    ] });
    const { sessionId, outcome } = await start(k);
    expect(outcome).toMatchObject({ status: "done", lastText: "متن اولیه و ادامهٔ پاسخ." });
    expect(k.agent.view(sessionId).toolHistory).toHaveLength(1);
    expect(JSON.stringify(bodies(fake)[2])).toContain("The stream was interrupted");
    expect(bodies(fake)[2]?.messages.filter(m => m.role === "tool")).toHaveLength(1);
  });

  it("rejects a whole truncated batch, including its valid-looking call and private reasoning", async () => {
    k = await makeKit(fake, {});
    fake.load({ dialect: "router", turns: [
      { reply: { kind: "tool_calls", text: "در حال بررسی", cutAtLimit: true, thinking: "private trace", calls: [
        { name: "echo", arguments: '{"text":"must not run"}', id: "first" },
        { name: "echo", arguments: '{"text":', id: "second" },
      ] } },
      calls({ name: "echo", args: { text: "safe" } }), say("Done."),
    ] });
    const { sessionId, outcome } = await start(k);
    expect(outcome.status).toBe("done");
    const events = k.opened.events.read(sessionId);
    expect(events.filter(e => e.type === "tool.call.requested")).toHaveLength(1);
    expect(k.agent.view(sessionId).toolHistory).toHaveLength(1);
    const request = JSON.stringify(bodies(fake)[1]);
    expect(request).toContain("incomplete tool batch");
    expect(request).toContain("در حال بررسی");
    expect(request).not.toMatch(/private trace|must not run|second/);
  });

  it("resets the no-progress guard on an actual tool result, then stops repeated text", async () => {
    k = await makeKit(fake, {});
    const act = calls({ name: "echo", args: { text: "done" } });
    fake.load({ turns: [cut, cut, cut, act, cut, cut, cut, say("Finished.")] });
    expect((await start(k)).outcome.status).toBe("done");
    fake.load({ turns: Array.from({ length: 8 }, () => part("همان جواب")) });
    const { outcome } = await start(k);
    expect(outcome).toMatchObject({ status: "failed", steps: 5, lastText: "همان جواب" });
  });

  it("continues past the old tier threshold and the former 90-step guard with new results", async () => {
    k = await makeKit(fake, { passport: { tier: "unknown" } });
    fake.load({ turns: [...Array.from({ length: 93 }, (_, n) => calls({ name: "echo", args: { text: `Result ${n}` } })), say("Finished.")] });
    const { sessionId, outcome } = await start(k);
    expect(outcome).toMatchObject({ status: "done", steps: 94 });
    expect(k.agent.view(sessionId).toolHistory).toHaveLength(93);
  });

  it("does not re-execute an earlier tool requested again by a continuation", async () => {
    k = await makeKit(fake, {});
    const act = calls({ name: "echo", args: { text: "once" } });
    fake.load({ turns: [act, part("بررسی شد."), act, say("Finished.")] });
    const { sessionId, outcome } = await start(k);
    expect(outcome.status).toBe("done");
    const events = k.opened.events.read(sessionId);
    expect(events.filter(e => e.type === "tool.started")).toHaveLength(1);
    expect(events.filter(e => e.type === "tool.result").at(-1)?.payload).toMatchObject({ ok: false, code: "denied" });
  });

  it("preserves a user instruction and tool pairing when a recent result must be sliced", async () => {
    k = await makeKit(fake, { limits: { contextBudget: 4000, context: { trimChars: 16000 } } });
    fake.load({ turns: [calls({ name: "big", args: { chars: 14000, tag: "large" } }), part("شروع"), say(" و پایان")] });
    const { sessionId, outcome } = await start(k);
    expect(outcome).toMatchObject({ status: "done", lastText: "شروع و پایان" });
    const events = k.opened.events.read(sessionId);
    expect(events.some(e => e.type === "context.trimmed")).toBe(true);
    const second = bodies(fake)[1]!;
    expect(JSON.stringify(second)).toContain("Write the module.");
    expect(second.messages.find(m => m.role === "tool")?.content).toContain("Call read_output");
    expect(second.messages.find(m => m.role === "tool")?.tool_call_id).toBe("call_1");
    expect(JSON.stringify(bodies(fake)[2])).toContain("شروع");
  });

  it("reserves output inside a near-full context and pauses before sending unfit input", async () => {
    const estimated: number[] = [];
    k = await makeKit(fake, { passport: { contextWindow: 12000 }, onRequest: r => estimated.push(r.estimatedTokens) });
    fake.load({ turns: [say("Done.")] });
    const ask = (text: string) => k!.agent.run({ action: "start", title: "t", model: { accountId: k!.accountId, modelKey: "fake-model" }, folders: ["C:/work/demo"], mode: "manual", text }, { onQuestion: "stop" });
    const fit = await ask("درخواست " + "آ".repeat(13000));
    expect(fit.outcome.status, fit.outcome.detail).toBe("done");
    const request = bodies(fake)[0] as unknown as { max_tokens: number };
    expect(request.max_tokens).toBeLessThan(4096);
    expect(request.max_tokens + Math.ceil(estimated[0]! * 1.1)).toBeLessThanOrEqual(12000);
    expect(JSON.stringify(request)).toContain(`${request.max_tokens} output tokens including reasoning`);
    const full = await ask("آ".repeat(24000));
    expect(full.outcome).toMatchObject({ status: "stopped", reason: "context_full" });
    expect(bodies(fake)).toHaveLength(1);
  });

  it("is asked again with a note to be brief, and the turn goes on to the real answer", async () => {
    k = await makeKit(fake, {});
    fake.load({ turns: [cut, say("Done in short steps.")] });
    const { outcome: out } = await start(k);
    expect(out.detail ?? "").toBe("");
    expect(out.status).toBe("done");
    expect(out.lastText).toBe("Done in short steps.");
    const sent = bodies(fake);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1])).toContain("hit the output limit");
    expect(JSON.stringify(sent[0])).not.toContain("hit the output limit");
  });

  it("stops with plain words after three cuts in a row instead of ending as if finished", async () => {
    k = await makeKit(fake, {});
    fake.load({ turns: [cut, cut, cut, cut] });
    const { outcome: out } = await start(k);
    expect(out.status).not.toBe("done");
    expect(out.detail ?? "").toContain("output limit");
    expect(bodies(fake)).toHaveLength(4);
  });
});

describe("memory classifier", () => {
  it("rejects limited, empty and malformed replies before the queue sees proposals", async () => {
    k = await makeKit(fake, {});
    fake.load({ turns: [say("Ready."), part("[]"), say(""), say("[{"), say("[]")] });
    const { sessionId } = await start(k);
    const source = { label: "memory_data" as const, sessionId, modelId: k.agent.view(sessionId).modelId, eventId: "event", projectId: "project", content: "Example." };
    const classify = () => classifyMemory(k!.providers, source, new AbortController().signal);
    await expect(classify()).rejects.toThrow("reached its output limit");
    await expect(classify()).rejects.toThrow("returned no text");
    await expect(classify()).rejects.toThrow("incomplete or invalid JSON");
    await expect(classify()).resolves.toEqual([]);
    expect(bodies(fake).slice(1)).toEqual(Array(4).fill(expect.objectContaining({ max_tokens: 1000 })));
  });
});
