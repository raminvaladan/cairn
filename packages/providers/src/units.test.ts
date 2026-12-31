/** Unit tests of the provider layer's pure parts (no ports). */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CatalogSnapshot, type ChatRequest } from "@cairn/protocol";
import { anthropicAdapter, ANTHROPIC_VERSION } from "./anthropic.js";
import { Catalog, conservativePassport } from "./catalog.js";
import { BUNDLED_SNAPSHOT } from "./catalog-snapshot.js";
import { costOf, estimateCost } from "./cost.js";
import { parseRetryAfter, safeProviderText } from "./errors.js";
import { testPassport } from "./fake/test-passport.js";
import { envProxyResolver, parseProxyRules } from "./network.js";
import { isSarvamGlm } from "./catalog.js";
import { sarvamPassport } from "./sarvam.js";
import { openaiAdapter } from "./openai.js";
import { Assembler, backoffMs, parseToolInput } from "./runner.js";
import { parseSse } from "./sse.js";

async function* from(...parts: string[]): AsyncGenerator<Uint8Array> {
  for (const p of parts) yield Buffer.from(p, "utf8");
}
async function all<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe("SSE parser", () => {
  it("splits events across chunk boundaries, CRLF and a multi-byte character cut in half", async () => {
    const persian = Buffer.from("data: سلام\n\n", "utf8");
    const cut = 8; // inside the first Persian letter (2 bytes each)
    async function* chunks(): AsyncGenerator<Uint8Array> {
      yield Buffer.from("event: a\r\ndata: one\r");
      yield Buffer.from("\n\r\n: keep-alive\n\nda");
      yield Buffer.from("ta: two\ndata: lines\n\n");
      yield persian.subarray(0, cut);
      yield persian.subarray(cut);
      yield Buffer.from("data: unterminated");
    }
    expect(await all(parseSse(chunks()))).toEqual([
      { event: "a", data: "one" },
      { event: "message", data: "two\nlines" },
      { event: "message", data: "سلام" },
    ]);
  });

  it("reads a field with no space after the colon and ignores unknown fields", async () => {
    expect(await all(parseSse(from("data:x\nretry: 10\nfoo: bar\n\n")))).toEqual([{ event: "message", data: "x" }]);
  });
});

describe("retry policy", () => {
  it("backs off exponentially with equal jitter and a ceiling", () => {
    const p = { maxAttempts: 6, baseDelayMs: 500, maxDelayMs: 8_000, maxRetryAfterMs: 60_000 };
    expect([1, 2, 3, 4, 5, 6].map((n) => backoffMs(n, p, () => 0))).toEqual([250, 500, 1000, 2000, 4000, 4000]);
    expect([1, 2, 3, 4, 5, 6].map((n) => backoffMs(n, p, () => 1))).toEqual([500, 1000, 2000, 4000, 8000, 8000]);
  });

  it("reads Retry-After as seconds or as an HTTP date", () => {
    expect(parseRetryAfter("2")).toBe(2_000);
    expect(parseRetryAfter("0.5")).toBe(500);
    expect(parseRetryAfter("Wed, 21 Oct 2015 07:28:10 GMT", Date.parse("Wed, 21 Oct 2015 07:28:00 GMT"))).toBe(10_000);
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
  });
});

describe("tool arguments", () => {
  it("parses an object, keeps invalid JSON with the reason, refuses a non-object", () => {
    expect(parseToolInput("1", "t", '{"a":1}')).toEqual({ type: "tool_call", id: "1", name: "t", input: { a: 1 } });
    expect(parseToolInput("1", "t", "")).toEqual({ type: "tool_call", id: "1", name: "t", input: {} });
    expect(parseToolInput("1", "t", '{"a":')).toMatchObject({ input: {}, rawInput: '{"a":', inputError: expect.stringMatching(/not valid JSON/) });
    expect(parseToolInput("1", "t", "[1]")).toMatchObject({ input: {}, inputError: expect.stringMatching(/not an object/) });
  });
});

describe("plain words never carry a key", () => {
  it("drops key-shaped runs from a provider's text", () => {
    expect(safeProviderText("Incorrect API key provided: sk-abc123***wxyz. You can find yours…")).not.toMatch(/sk-abc|wxyz/);
    expect(safeProviderText("token_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 is bad")).not.toMatch(/ABCDEFGHIJKLMNOP/);
    expect(safeProviderText("  prompt is\n too long  ")).toBe("prompt is too long");
  });
});

describe("proxy settings", () => {
  it("reads Chromium's rule list, skipping what Cairn cannot use", () => {
    expect(parseProxyRules("DIRECT")).toEqual({ kind: "direct" });
    expect(parseProxyRules("PROXY 10.0.0.1:3128; DIRECT")).toEqual({ kind: "http", host: "10.0.0.1", port: 3128 });
    expect(parseProxyRules("HTTPS secure:443; SOCKS4 old:1080; SOCKS5 127.0.0.1:10808")).toEqual({ kind: "socks5", host: "127.0.0.1", port: 10808 });
    expect(parseProxyRules("PROXY [::1]:8080")).toEqual({ kind: "http", host: "::1", port: 8080 });
    expect(parseProxyRules("garbage")).toEqual({ kind: "direct" });
  });

  it("reads the environment's proxy for the CLI, honouring NO_PROXY", async () => {
    const env = envProxyResolver({ HTTPS_PROXY: "http://127.0.0.1:3128", ALL_PROXY: "socks5h://127.0.0.1:1080", NO_PROXY: "localhost,.internal" });
    expect(await env("https://api.example.com/v1")).toEqual({ kind: "http", host: "127.0.0.1", port: 3128 });
    expect(await env("http://api.example.com/v1")).toEqual({ kind: "socks5", host: "127.0.0.1", port: 1080 });
    expect(await env("https://llm.internal/v1")).toEqual({ kind: "direct" });
    expect(await envProxyResolver({})("https://api.example.com")).toEqual({ kind: "direct" });
  });
});

describe("cost (brief §4.4)", () => {
  const prices = { currency: "USD" as const, inputPerMTok: 4, outputPerMTok: 20, cachedInputPerMTok: 0.2, cacheWritePerMTok: 5 };
  it("prices fresh, cached and written input and output separately", () => {
    // 1,000,000 input of which 600,000 read from cache and 100,000 written; 50,000 out.
    const c = costOf({ inputTokens: 1_000_000, outputTokens: 50_000, cachedInputTokens: 600_000, cacheWriteTokens: 100_000, estimated: false }, prices);
    expect(c).toEqual({ amount: 300_000 * 4e-6 + 600_000 * 0.2e-6 + 100_000 * 5e-6 + 50_000 * 20e-6, currency: "USD", estimated: false });
    expect(c?.amount).toBeCloseTo(2.82, 10);
  });
  it("is unknown (not zero) without a price, and an estimate is labelled", () => {
    expect(costOf({ inputTokens: 10, outputTokens: 10, cachedInputTokens: 0, cacheWriteTokens: 0, estimated: false }, null)).toBeUndefined();
    expect(estimateCost(4_000, 500, prices)).toEqual({ amount: 1_000 * 4e-6 + 500 * 20e-6, currency: "USD", estimated: true });
  });
});

describe("catalog (brief §4.2)", () => {
  it("the bundled snapshot is valid, every entry labelled an example with its source and date", () => {
    const snap = CatalogSnapshot.parse(BUNDLED_SNAPSHOT);
    expect(snap.models.length).toBeGreaterThan(0);
    for (const m of snap.models) expect(m).toMatchObject({ example: true, readOn: "2026-11-12", sourceUrl: expect.stringMatching(/^https:\/\//) });
    for (const p of snap.providers) expect(p.example).toBe(true);
  });
  it("gives a catalog passport when it knows the model, a conservative one when not", () => {
    const cat = Catalog.bundled();
    expect(cat.passportFor("anthropic", "anthropic", { id: "claude-sonnet-5-5" })).toMatchObject({ source: "catalog", tier: "strong" });
    expect(cat.passportFor("anthropic", "anthropic", { id: "claude-sonnet-5-5", contextWindow: 234_567 }))
      .toMatchObject({ source: "catalog", contextWindow: 234_567, contextWindowSource: "provider" });
    expect(cat.passportFor("custom", "openai", { id: "local-llama" }))
      .toMatchObject({ contextWindow: 1_000_000, contextWindowSource: "default" });
    const unknown = cat.passportFor("custom", "openai", { id: "local-llama", contextWindow: 32_000 });
    expect(unknown).toMatchObject({ source: "conservative", contextWindow: 32_000, prices: null, tools: { supported: "unknown" }, resume: "restart" });
  });
  it("no adapter source holds a model id, a limit or a price (they live in the catalog)", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["anthropic.ts", "openai.ts", "runner.ts", "transport.ts"]) {
      const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      for (const m of BUNDLED_SNAPSHOT.models) expect(src, `${file} names ${m.modelKey}`).not.toContain(m.modelKey);
    }
  });
});

const REQ: ChatRequest = {
  model: "m",
  system: [
    { text: "rules", layer: "stable" },
    { text: "map", layer: "slow" },
  ],
  tools: [{ name: "a", description: "A.", inputSchema: { type: "object" } }],
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
  maxOutputTokens: 2_000,
  temperature: 0.5,
};
const EP = { baseUrl: "https://api.example.com/v1/", apiKey: "PLACEHOLDER.units.key" };
const body = (r: { body?: string }): Record<string, unknown> => JSON.parse(r.body ?? "{}") as Record<string, unknown>;

describe("Sarvam GLM reasoning", () => {
  const baseUrl = "https://api.sarvam.ai/v2";
  const passport = testPassport("openai", { thinking: "effort" });

  it("matches only the exact service host and model IDs", () => {
    expect(isSarvamGlm(baseUrl, "glm5.3")).toBe(true);
    expect(isSarvamGlm(baseUrl, "glm5.3-flash")).toBe(true);
    expect(isSarvamGlm(baseUrl, "glm5.3-other")).toBe(false);
    expect(isSarvamGlm("https://api.sarvam.ai.example.com", "glm5.3")).toBe(false);
    expect(isSarvamGlm("invalid", "glm5.3")).toBe(false);
  });

  it("upgrades the GLM fallback while preserving explicit listing limits", () => {
    const model = (maxOutputTokens?: number) => conservativePassport("custom", "openai", { id: "glm5.3", ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }) });
    const legacy = { ...model(), source: "probed" as const, maxOutputTokensSource: undefined };
    expect(sarvamPassport(baseUrl, legacy).maxOutputTokens).toBe(8192);
    expect(sarvamPassport(baseUrl, model()).maxOutputTokens).toBe(8192);
    expect(sarvamPassport(baseUrl, model(4096)).maxOutputTokens).toBe(4096);
    expect(sarvamPassport(baseUrl, model(2048)).maxOutputTokens).toBe(2048);
    expect(sarvamPassport("https://example.org/v2", legacy).maxOutputTokens).toBe(4096);
  });

  it.each(["glm5.3", "glm5.3-flash"])("omits only medium for %s", (model) => {
    for (const effort of ["low", "medium", "high"] as const) {
      const request = { ...REQ, model, reasoning: { effort } };
      const payload = body(openaiAdapter.chatRequest({ ...EP, baseUrl }, request, passport, true));
      if (effort === "medium") expect(payload).not.toHaveProperty("reasoning_effort");
      else expect(payload["reasoning_effort"]).toBe(effort);
    }
  });

  it("keeps medium for other models and hosts", () => {
    const request = { ...REQ, model: "glm5.3", reasoning: { effort: "medium" as const } };
    const other = openaiAdapter.chatRequest({ ...EP, baseUrl }, { ...request, model: "kimi" }, passport, true);
    expect(body(other)["reasoning_effort"]).toBe("medium");
    const similar = { ...EP, baseUrl: "https://api.sarvam.ai.example.com/v2" };
    expect(body(openaiAdapter.chatRequest(similar, request, passport, true))["reasoning_effort"]).toBe("medium");
  });

  it.each([
    ["glm5.3", false], ["glm5.3-flash", false], ["gemma4", false],
    ["sarvam-105b", true], ["sarvam-105b-conversations", false],
    ["deepseekv4.1-flash-1017", true], ["deepseekv4.1-flash-1017-interactive", true],
    ["deepseekv4.1-flash-1214", true], ["qwen38-27b", true],
    ["deepseekv4-pro", true], ["kimi-k3.1-pro", true],
  ] as const)("normalizes a stale passport and request for %s", (model, medium) => {
    const stale = conservativePassport("custom", "openai", { id: model, tools: { supported: false, parallel: true, forced: true } });
    const updated = sarvamPassport(baseUrl, stale);
    expect(updated.thinking).toBe(model === "sarvam-105b-conversations" ? "none" : "effort");
    expect(updated.tools.parallel).toBe(false);
    const request = { ...REQ, model, reasoning: { effort: "medium" as const }, parallelToolCalls: true, toolChoice: "required" as const };
    const wire = openaiAdapter.chatRequest({ ...EP, baseUrl }, request, stale, true);
    expect(wire.headers["authorization"]).toBe(`Bearer ${EP.apiKey}`);
    expect(body(wire)).toMatchObject({ model, max_completion_tokens: 2000, stream: true,
      stream_options: { include_usage: true }, tool_choice: "auto", parallel_tool_calls: false });
    expect(body(wire)).not.toHaveProperty("max_tokens");
    expect(body(wire)["reasoning_effort"]).toBe(medium ? "medium" : undefined);
    const high = body(openaiAdapter.chatRequest({ ...EP, baseUrl }, { ...request, reasoning: { effort: "high" } }, stale, true));
    expect(high["reasoning_effort"]).toBe(model === "sarvam-105b-conversations" ? undefined : "high");
  });

  it("replays a streamed tool trace and keeps the same call ID across the tool result", async () => {
    const model = "deepseekv4.1-flash-1017";
    const packet = (delta: object, finish_reason: string | null = null) =>
      `data: ${JSON.stringify({ model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    const stream = openaiAdapter.parseStream(from(
      packet({ reasoning_content: "First " }), packet({ reasoning_content: "step" }),
      packet({ tool_calls: [{ index: 0, id: "call_1", function: { name: "a", arguments: "{}" } }] }, "tool_calls"),
      'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":6,"total_tokens":18}}\n\n',
      "data: [DONE]\n\n",
    ));
    const asm = new Assembler();
    for await (const event of stream) asm.push(event);
    asm.finishTools();
    expect(asm.usage).toMatchObject({ inputTokens: 12, outputTokens: 6 });
    const request: ChatRequest = { ...REQ, model, messages: [
      ...REQ.messages, asm.message(),
      { role: "user", content: [{ type: "tool_result", toolCallId: "call_1", content: "Result" }] },
    ] };
    const payload = body(openaiAdapter.chatRequest({ ...EP, baseUrl }, request, passport, true));
    expect(payload["messages"]).toEqual(expect.arrayContaining([
      { role: "assistant", content: null, reasoning_content: "First step",
        tool_calls: [{ id: "call_1", type: "function", function: { name: "a", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call_1", content: "Result" },
    ]));
    expect(JSON.stringify(body(openaiAdapter.chatRequest(EP, request, passport, true)))).not.toContain("First step");
  });

  it.each(["clef", "sarvam-prism", "embeddinggemma-2"])("rejects %s at the chat boundary only on Sarvam", (model) => {
    const request = { ...REQ, model };
    expect(() => openaiAdapter.chatRequest({ ...EP, baseUrl }, request, passport, true)).toThrow(/does not support chat/);
    expect(body(openaiAdapter.chatRequest(EP, request, passport, true))["model"]).toBe(model);
  });

  it("classifies the access error without forwarding provider text", () => {
    const message = "This model runs on Provisioned Throughput and is not enabled for your organisation.";
    const full = message + " To request access, contact us: https://docs.sarvam.ai/api/getting-started/help";
    const response = JSON.stringify({ error: { message: full, code: EP.apiKey } });
    expect(openaiAdapter.mapError(400, {}, JSON.stringify({ error: { message } })).toFailure().code).toBe("provisioned_throughput_disabled");
    for (const other of [full + " extra", full.replace("docs.sarvam.ai", "docs.sarvam.ai.invalid"), "Provisioned Throughput"]) {
      expect(openaiAdapter.mapError(400, {}, JSON.stringify({ error: { message: other } })).toFailure().code).not.toBe("provisioned_throughput_disabled");
    }
    const failure = openaiAdapter.mapError(400, {}, response).toFailure();
    expect(failure.code).toBe("provisioned_throughput_disabled");
    expect(JSON.stringify(failure)).not.toContain(EP.apiKey);
    expect(failure.message).not.toContain(message);
    expect(openaiAdapter.mapError(422, {}, response).toFailure().code).not.toBe(failure.code);
  });
});

describe("anthropic request shape (docs read 2026-11-12)", () => {
  it("sends the documented headers, no temperature, and the key only in x-api-key", () => {
    const r = anthropicAdapter.chatRequest(EP, REQ, testPassport("anthropic", { promptCache: "explicit" }), true);
    expect(r.url).toBe("https://api.example.com/v1/messages");
    expect(r.headers).toMatchObject({ "x-api-key": EP.apiKey, "anthropic-version": ANTHROPIC_VERSION });
    expect(body(r)).not.toHaveProperty("temperature");
    expect(r.body).not.toContain(EP.apiKey);
    expect(body(r)["cache_control"]).toEqual({ type: "ephemeral" });
  });
  it("thinking follows the passport: adaptive with effort, a budget, or nothing", () => {
    const withReasoning = { ...REQ, reasoning: { effort: "high" as const, budgetTokens: 1_500 } };
    expect(body(anthropicAdapter.chatRequest(EP, withReasoning, testPassport("anthropic", { thinking: "adaptive" }), true))).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });
    expect(body(anthropicAdapter.chatRequest(EP, withReasoning, testPassport("anthropic", { thinking: "budget" }), true))["thinking"]).toEqual({ type: "enabled", budget_tokens: 1_500 });
    expect(body(anthropicAdapter.chatRequest(EP, withReasoning, testPassport("anthropic", { thinking: "none" }), true))).not.toHaveProperty("thinking");
  });
  it("asks with auto where the model rejects forced tool use, and never prefills where the passport says no", () => {
    const forced = { ...REQ, toolChoice: "required" as const };
    expect(body(anthropicAdapter.chatRequest(EP, forced, testPassport("anthropic", { tools: { supported: "yes", parallel: true, forced: false } }), true))["tool_choice"]).toEqual({ type: "auto" });
    expect(body(anthropicAdapter.chatRequest(EP, forced, testPassport("anthropic"), true))["tool_choice"]).toEqual({ type: "any" });
    const partial = { role: "assistant" as const, content: [{ type: "text" as const, text: "Half " }] };
    expect(anthropicAdapter.continuation(REQ, partial, testPassport("anthropic", { resume: "restart" }))).toBeUndefined();
    expect(anthropicAdapter.continuation(REQ, partial, testPassport("anthropic", { resume: "prefill" }))?.messages.at(-1)).toEqual({ role: "assistant", content: [{ type: "text", text: "Half" }] });
  });
  it("lists models with pagination and the limits the listing gives", () => {
    const page = anthropicAdapter.parseModels({ data: [{ id: "x", display_name: "X", max_input_tokens: 200_000, max_tokens: 64_000 }, { id: "y", max_input_tokens: 0 }], has_more: true, last_id: "y" });
    expect(page).toEqual({ models: [{ id: "x", displayName: "X", contextWindow: 200_000, maxOutputTokens: 64_000 }, { id: "y" }], next: "y" });
    expect(anthropicAdapter.modelsRequest(EP, "y").url).toBe("https://api.example.com/v1/models?limit=1000&after_id=y");
  });
});

describe("openai-compatible request shape (docs read 2026-11-12)", () => {
  it("uses exact window counts and accepts compact APInex catalog labels", () => {
    const data = [
      { id: "integer", context_length: 123_456, contextWindow: "1M" },
      { id: "apinex", contextWindow: "1M" },
      { id: "decimal", contextWindow: "1.25M" },
      { id: "other", context_length: 0, context_window: "64000" },
      { id: "nested", top_provider: { context_length: 32_000 } },
      { id: "invalid", contextWindow: "unlimited" },
    ];
    expect(openaiAdapter.parseModels({ data }).models).toEqual([
      { id: "integer", contextWindow: 123_456 },
      { id: "apinex", contextWindow: 1_000_000 },
      { id: "decimal", contextWindow: 1_250_000 },
      { id: "other", contextWindow: 64_000 },
      { id: "nested", contextWindow: 32_000 },
      { id: "invalid" },
    ]);
  });

  it("uses the passport's output-limit field, Bearer auth, usage in the stream, tool results as tool messages", () => {
    const req: ChatRequest = {
      ...REQ,
      messages: [
        ...REQ.messages,
        { role: "assistant", content: [{ type: "tool_call", id: "c1", name: "a", input: { x: 1 } }] },
        { role: "user", content: [{ type: "tool_result", toolCallId: "c1", content: "done" }] },
      ],
    };
    const r = openaiAdapter.chatRequest(EP, req, testPassport("openai"), true);
    const b = body(r);
    expect(r.headers["authorization"]).toBe(`Bearer ${EP.apiKey}`);
    expect(b).toMatchObject({ max_tokens: 2_000, stream: true, stream_options: { include_usage: true }, temperature: 0.5 });
    expect(b["messages"]).toEqual([
      { role: "system", content: "rules" },
      { role: "system", content: "map" },
      { role: "user", content: "hi" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "a", arguments: '{"x":1}' } }] },
      { role: "tool", tool_call_id: "c1", content: "done" },
    ]);
    const catalogModel = Catalog.bundled().find("openai", "gpt-6.1-sol");
    expect(catalogModel).toBeDefined();
    if (catalogModel) expect(body(openaiAdapter.chatRequest(EP, REQ, catalogModel, false))).toHaveProperty("max_completion_tokens", 2_000);
  });
  it("conservative passports for unknown OpenAI-compatible servers", () => {
    expect(conservativePassport("custom", "openai", { id: "x" }).wire).toEqual({ maxTokensField: "max_tokens", streamUsage: true });
  });
});

describe("structured media in compatible chat completions", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAIklEQVR4nGNkYPjPQApgIkk1w6gG4gATkergYFQDMYBkDQA+MAEfkNKbXAAAAABJRU5ErkJggg==";
  const webm = readFileSync(new URL("../fixtures/openai/model-media.webm", import.meta.url)).toString("base64");

  it("reads a router image and a compatible video extension alongside ordinary text", () => {
    const message = {
      content: "Ordinary https://example.com/example.png",
      images: [
        { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } },
        { type: "image_url", image_url: { url: "https://example.com/remote.png" } },
        { type: "image_url", image_url: { url: "data:image/svg+xml;base64,PHN2Zz4=" } },
      ],
      videos: [{ type: "video_url", video_url: { url: `data:video/webm;base64,${webm}` } }],
    };
    expect(openaiAdapter.parseResponse({ choices: [{ message, finish_reason: "stop" }] })).toEqual([
      { type: "start", model: undefined },
      { type: "text", delta: message.content },
      { type: "media", mediaType: "image/png", data: png },
      { type: "media", mediaType: "video/webm", data: webm },
      { type: "stop", reason: "end", raw: "stop" },
    ]);
  });


  it("keeps image-only output outside conversation history", () => {
    const message = { content: null, images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }] };
    const assembled = new Assembler();
    for (const event of openaiAdapter.parseResponse({ choices: [{ message, finish_reason: "stop" }] })) {
      assembled.push(event);
    }
    expect(assembled.media).toEqual([{ type: "media", mediaType: "image/png", data: png }]);
    expect(assembled.message().content).toEqual([]);
  });

  it("adds output modalities only for chat image passports", () => {
    const endpoint = { baseUrl: "https://example.com/v1", apiKey: "fixture" };
    const request: ChatRequest = { model: "fixture", messages: [], system: [], tools: [], maxOutputTokens: 10 };
    expect(openaiAdapter.chatRequest(endpoint, request, testPassport("openai"), false).body).not.toContain("modalities");
    expect(openaiAdapter.chatRequest(endpoint, request, testPassport("openai", { chatImageOutput: true }), false).body).not.toContain("modalities");
    expect(openaiAdapter.chatRequest(endpoint, { ...request, requestImageOutput: true }, testPassport("openai", { chatImageOutput: true }), false).body).toContain('"modalities":["text","image"]');
  });
});
