/**
 * L1: the OpenAI-compatible adapter against an OpenRouter-style router (numes.ai's shapes, from its docs read 2026-11-17
 * and from what its free models sent on 2026-11-17), on the fake in its `router` dialect, port 7313. Each case here
 * failed before L1's change to the adapter, the runner, the catalog or the probe.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest, ModelPassport } from "@cairn/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Catalog, conservativePassport } from "./catalog.js";
import { costOf } from "./cost.js";
import { discoverModels, probeCapabilities } from "./discovery.js";
import { classifyFailure } from "./errors.js";
import { FakeProvider } from "./fake/server.js";
import { adapterFor } from "./index.js";
import { keptDetails } from "./openai.js";
import { runChatToEnd, type RetryPolicy } from "./runner.js";

const KEY = "PLACEHOLDER.router.key.not.real";
const TIMEOUTS = { connectMs: 2_000, firstByteMs: 3_000, idleMs: 3_000, totalMs: 10_000 };
const ONCE: RetryPolicy = { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, maxRetryAfterMs: 1 };
const fake = new FakeProvider({ script: {} });
const dir = mkdtempSync(join(tmpdir(), "cairn-l1-router-"));
beforeAll(() => fake.start(7313));
afterAll(async () => {
  await fake.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** A free model's passport as the router's listing builds it (prices 0), so cost is "free", not "unknown". */
const passport: ModelPassport = conservativePassport("custom", "openai", {
  id: "vendor/thinker",
  contextWindow: 262_144,
  maxOutputTokens: 65_536,
  prices: { inputPerMTok: 0, outputPerMTok: 0, cachedInputPerMTok: 0 },
  tools: { supported: true, parallel: true, forced: true },
  reasoning: { mandatory: true, efforts: ["low", "high", "max"] },
});

const request = (messages: ChatRequest["messages"] = [{ role: "user", content: [{ type: "text", text: "Weather in Lisbon and time in Oslo?" }] }]): ChatRequest => ({
  model: passport.modelKey,
  system: [{ text: "Be brief.", layer: "stable" }],
  tools: [
    { name: "get_weather", description: "Weather.", inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } },
    { name: "get_time", description: "Time.", inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } },
  ],
  messages,
  maxOutputTokens: 8_192,
});

const run = (r: ChatRequest = request(), stream = true) =>
  runChatToEnd({ adapter: adapterFor("openai"), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, passport, request: r, route: { kind: "direct" }, timeouts: TIMEOUTS, retry: ONCE, stream });

describe("router dialect: reasoning, parallel calls, cost", () => {
  it("streams `delta.reasoning` as thinking (once, not doubled by reasoning_details) and both parallel calls", async () => {
    fake.load({
      dialect: "router",
      turns: [{ reply: { kind: "tool_calls", thinking: "Two tools, one step.", calls: [{ name: "get_weather", arguments: '{"city":"Lisbon"}', id: "get_weather:0" }, { name: "get_time", arguments: '{"city":"Oslo"}', id: "get_time:1" }] }, cost: 0 }],
    });
    const out = await run();
    expect(out.type).toBe("done");
    if (out.type !== "done") return;
    const thinking = out.result.message.content.filter((p) => p.type === "thinking");
    expect(thinking.map((p) => (p.type === "thinking" ? p.text : ""))).toEqual(["Two tools, one step."]);
    // Plain unsigned reasoning is not kept as state to send back.
    expect(thinking[0]?.type === "thinking" && thinking[0].details).toBeFalsy();
    expect(out.result.message.content.filter((p) => p.type === "tool_call").map((p) => (p.type === "tool_call" ? [p.id, p.name, p.input] : []))).toEqual([
      ["get_weather:0", "get_weather", { city: "Lisbon" }],
      ["get_time:1", "get_time", { city: "Oslo" }],
    ]);
    expect(out.result.stopReason).toBe("tool_use");
  });

  it("a free call reads as free: `usage.cost` 0 is a cost of 0, also with no price in the passport", async () => {
    fake.load({ dialect: "router", turns: [{ reply: { kind: "text", text: "Done." }, cost: 0 }] });
    const out = await run();
    expect(out.type).toBe("done");
    if (out.type !== "done") return;
    expect(out.result.usage.reportedCost).toBe(0);
    expect(costOf(out.result.usage, null)).toEqual({ amount: 0, currency: "USD", estimated: false });
    // A paid call is the provider's own figure, not the passport's.
    fake.load({ dialect: "router", turns: [{ reply: { kind: "text", text: "Done." }, cost: 0.000017 }] });
    const paid = await run();
    expect(paid.type === "done" && costOf(paid.result.usage, passport.prices)?.amount).toBe(0.000017);
  });

  it("signed reasoning state is kept whole and sent back unchanged on its own assistant message; plain reasoning never", async () => {
    const signed = { type: "reasoning.text", signature: "sig-fake-1", format: "vendor-v1" };
    fake.load({ dialect: "router", turns: [{ reply: { kind: "tool_calls", thinking: "Check the weather.", reasoningDetails: [signed], calls: [{ name: "get_weather", arguments: '{"city":"Lisbon"}' }] } }] });
    const first = await run();
    expect(first.type).toBe("done");
    if (first.type !== "done") return;
    const t = first.result.message.content.find((p) => p.type === "thinking");
    expect(t?.type === "thinking" && t.details).toEqual([{ type: "reasoning.text", text: "Check the weather.", signature: "sig-fake-1", format: "vendor-v1" }]);
    const call = first.result.message.content.find((p) => p.type === "tool_call");
    if (call?.type !== "tool_call") throw new Error("no call");
    fake.load({ dialect: "router", turns: [{ reply: { kind: "text", text: "21 degrees." } }] });
    await run(
      request([
        { role: "user", content: [{ type: "text", text: "Weather in Lisbon?" }] },
        first.result.message,
        { role: "user", content: [{ type: "tool_result", toolCallId: call.id, content: '{"temperature":21}' }] },
      ]),
    );
    const sent = JSON.parse(fake.requests.at(-1)?.body ?? "{}") as { messages: Record<string, unknown>[] };
    const assistant = sent.messages.find((m) => m["role"] === "assistant");
    expect(assistant?.["reasoning_details"]).toEqual([{ type: "reasoning.text", text: "Check the weather.", signature: "sig-fake-1", format: "vendor-v1" }]);
    // Never as the model's words, never as a `reasoning` string.
    expect(assistant?.["content"]).toBeNull();
    expect(assistant).not.toHaveProperty("reasoning");
    expect(JSON.stringify(sent.messages.filter((m) => m["role"] !== "assistant"))).not.toContain("Check the weather.");
  });

  it("the merge rule: text fragments join, a signature-only fragment completes the last unsigned block", () => {
    expect(keptDetails([{ type: "reasoning.text", text: "a" }, { type: "reasoning.text", text: "b" }])).toBeUndefined();
    expect(keptDetails([{ type: "reasoning.text", text: "a" }, { type: "reasoning.text", text: "b" }, { type: "reasoning.text", signature: "s" }])).toEqual([{ type: "reasoning.text", text: "ab", signature: "s" }]);
    expect(keptDetails([{ type: "reasoning.encrypted", data: "x" }])).toEqual([{ type: "reasoning.encrypted", data: "x" }]);
  });

  it("a finish of `stop` with calls gathered is a tool step (some endpoints say stop)", async () => {
    const file = join(dir, "stop-with-calls.json");
    const chunk = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ id: "g1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}`;
    writeFileSync(
      file,
      JSON.stringify({
        provenance: "L1 test",
        docs: [],
        readOn: "2026-11-17",
        status: 200,
        headers: { "content-type": "text/event-stream" },
        events: [chunk({ role: "assistant", tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "get_time", arguments: '{"city":"Oslo"}' } }] }, null), chunk({}, "stop"), "data: [DONE]"],
      }),
    );
    fake.load({ dialect: "router", turns: [{ reply: { kind: "fixture", file } }] });
    const out = await run();
    expect(out.type === "done" && out.result.stopReason).toBe("tool_use");
  });
});

describe("router dialect: failures as the router sends them", () => {
  const failure = async (reply: Parameters<FakeProvider["load"]>[0]) => {
    fake.load(reply);
    const out = await run();
    if (out.type !== "failed") throw new Error(`expected a failure, got ${out.type}`);
    return out.failure;
  };

  it("503 provider_unavailable: provider, 503, the stable category; a closed path (waits)", async () => {
    const f = await failure({ dialect: "router", turns: [{ reply: { kind: "error", error: "provider_unavailable" } }] });
    expect(f).toMatchObject({ kind: "provider", status: 503, code: "provider_unavailable" });
    expect(classifyFailure(f)).toBe("unavailable");
  });
  it("429 provider_overloaded and 429 rate_limited: waits", async () => {
    const a = await failure({ dialect: "router", turns: [{ reply: { kind: "error", error: "provider_overloaded" } }] });
    expect(a).toMatchObject({ kind: "rate_limited", status: 429, code: "provider_overloaded" });
    expect(classifyFailure(a)).toBe("unavailable");
    const b = await failure({ dialect: "router", turns: [{ reply: { kind: "error", error: "rate_limited", retryAfterSeconds: 7 } }] });
    expect(b).toMatchObject({ kind: "rate_limited", status: 429, retryAfterMs: 7_000 });
    expect(classifyFailure(b)).toBe("unavailable");
  });
  it("402 insufficient_credits: quota, a negative answer (stops)", async () => {
    const f = await failure({ dialect: "router", turns: [{ reply: { kind: "error", error: "insufficient_credits" } }] });
    expect(f).toMatchObject({ kind: "quota", status: 402, code: "insufficient_credits" });
    expect(classifyFailure(f)).toBe("negative");
  });
  it("an error after the stream started (status 200, error chunk, finish_reason error): the status it would have had", async () => {
    const f = await failure({ dialect: "router", turns: [{ reply: { kind: "stream_error", text: "Partly", error: "provider_unavailable" } }] });
    expect(f).toMatchObject({ kind: "provider", status: 503, code: "provider_unavailable" });
    expect(classifyFailure(f)).toBe("unavailable");
  });
  it("a 500 stays a stop after the bounded retries, and a 403 input_blocked is not about this network", () => {
    expect(classifyFailure({ kind: "provider", status: 500, code: "server" })).toBe("busy");
    expect(classifyFailure({ kind: "refused", status: 403, code: "input_blocked" })).toBe("negative");
    expect(classifyFailure({ kind: "refused", status: 403, code: "forbidden" })).toBe("refused_here");
  });
  it("a hang before the headers is a timeout: a closed path", async () => {
    const f = await failure({ dialect: "router", turns: [{ reply: { kind: "text", text: "late" }, delivery: { headersDelayMs: 4_000 } }] });
    expect(f.kind).toBe("timeout");
    expect(classifyFailure(f)).toBe("path_closed");
  });
});

describe("router dialect: the model list and the probe", () => {
  it("the listing gives context, output limit, free prices, tools and reasoning: a passport that is not blind", async () => {
    fake.load({
      dialect: "router",
      models: [
        {
          id: "vendor/thinker",
          displayName: "Thinker",
          listing: {
            context_length: 262_144,
            top_provider: { context_length: 262_144, max_completion_tokens: 65_536 },
            pricing: { prompt: "0", completion: "0", input_cache_read: "0" },
            supported_parameters: ["max_tokens", "parallel_tool_calls", "reasoning", "tool_choice", "tools"],
            reasoning: { mandatory: true, supported_efforts: ["low", "high", "max"] },
            architecture: { input_modalities: ["text"] },
          },
        },
        { id: "vendor/paid", listing: { context_length: 100_000, pricing: { prompt: "0.0000005", completion: "0.0000022" }, supported_parameters: ["max_tokens"] } },
      ],
    });
    const d = await discoverModels({ adapter: adapterFor("openai"), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, route: { kind: "direct" }, timeouts: TIMEOUTS, catalog: Catalog.bundled(), provider: "custom" });
    const thinker = d.models.find((m) => m.passport.modelKey === "vendor/thinker")?.passport;
    expect(thinker).toMatchObject({
      displayName: "Thinker",
      contextWindow: 262_144,
      maxOutputTokens: 65_536,
      prices: { currency: "USD", inputPerMTok: 0, outputPerMTok: 0, cachedInputPerMTok: 0 },
      tools: { supported: "unknown", parallel: true, forced: true },
      thinking: "effort",
      tier: "unknown",
    });
    const paid = d.models.find((m) => m.passport.modelKey === "vendor/paid")?.passport;
    expect(paid?.prices).toMatchObject({ inputPerMTok: 0.5, outputPerMTok: 2.2 });
    expect(paid?.tools.supported).toBe("no");
  });

  it("adding a key survives a model list cut half-way (twice): the test and the list are tried again", async () => {
    fake.load({ dialect: "router", models: [{ id: "vendor/thinker" }], modelsFailFirst: 2 });
    const d = await discoverModels({ adapter: adapterFor("openai"), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, route: { kind: "direct" }, timeouts: TIMEOUTS, catalog: Catalog.bundled(), provider: "custom", retryPauseMs: 20 });
    expect(d.report.ok).toBe(true);
    expect(d.models.map((m) => m.passport.modelKey)).toEqual(["vendor/thinker"]);
    expect(fake.requests.filter((r) => r.path.endsWith("/models")).length).toBe(4);
    // A key that is refused is not tried again.
    fake.load({ dialect: "router", acceptKeys: ["PLACEHOLDER.other"], models: [{ id: "a" }] });
    const refused = await discoverModels({ adapter: adapterFor("openai"), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, route: { kind: "direct" }, timeouts: TIMEOUTS, catalog: Catalog.bundled(), provider: "custom", retryPauseMs: 20 });
    expect(refused.report.failure?.kind).toBe("auth");
    expect(fake.requests.length).toBe(1);
  });

  it("the probe leaves room for reasoning, and an output limit spent on reasoning is not read as 'no tools'", async () => {
    const file = join(dir, "length.json");
    const chunk = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ id: "g2", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}`;
    writeFileSync(file, JSON.stringify({ provenance: "L1 test", docs: [], readOn: "2026-11-17", status: 200, headers: { "content-type": "text/event-stream" }, events: [chunk({ role: "assistant", reasoning: "Let me think" }, null), chunk({}, "length"), "data: [DONE]"] }));
    fake.load({ dialect: "router", turns: [{ reply: { kind: "fixture", file } }] });
    const out = await probeCapabilities({ adapter: adapterFor("openai"), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, passport, route: { kind: "direct" }, timeouts: TIMEOUTS, retry: ONCE });
    expect(out.passport.tools.supported).toBe("unknown");
    expect(out.finding).toMatch(/ran out/);
    const body = JSON.parse(fake.requests.at(-1)?.body ?? "{}") as Record<string, unknown>;
    expect(body["max_tokens"]).toBe(4_096);
  });
});
