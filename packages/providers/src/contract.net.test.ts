/**
 * The adapter contract suite (brief §4.1): every adapter passes the same twelve cases against recorded fixtures,
 * served over real HTTP by the fake provider on port 7313 (so the transport and the SSE parser are in the path).
 * The fixtures are written from each provider's documentation (fixtures/build.mjs says which parts are verbatim).
 * Retries are off here (one attempt): this suite checks what each response means; recovery.net.test.ts checks retries.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApiFormat, ChatRequest, ProviderErrorKind, StopReason } from "@cairn/protocol";
import { adapterFor } from "./index.js";
import { testPassport } from "./fake/test-passport.js";
import { FakeProvider } from "./fake/server.js";
import { layoutContext, sharedPrefixBytes } from "./layout.js";
import { runChatToEnd, type StreamEvent } from "./runner.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const PORT = 7313;
const TIMEOUTS = { connectMs: 2_000, firstByteMs: 5_000, idleMs: 3_000, totalMs: 20_000 };
const ONE_ATTEMPT = { maxAttempts: 1, baseDelayMs: 10, maxDelayMs: 10, maxRetryAfterMs: 60_000 };
// Obviously not a real key.
const KEY = "PLACEHOLDER.contract.key.not.real";


const REQUEST: ChatRequest = {
  model: "fake-model",
  system: [{ text: "You are a test.", layer: "stable" }],
  tools: [{ name: "get_weather", description: "Weather.", inputSchema: { type: "object", properties: { location: { type: "string" } } } }],
  messages: [{ role: "user", content: [{ type: "text", text: "What is the weather?" }] }],
  maxOutputTokens: 256,
};

const fake = new FakeProvider({ script: {}, baseDir: FIXTURES });
beforeAll(() => fake.start(PORT));
afterAll(() => fake.stop());

async function run(format: ApiFormat, fixture: string, stream = true): Promise<{ end: Extract<StreamEvent, { type: "done" | "failed" }>; events: StreamEvent[] }> {
  fake.load({ turns: [{ reply: { kind: "fixture", file: `${format}/${fixture}.json` } }] }, FIXTURES);
  const events: StreamEvent[] = [];
  const end = await runChatToEnd(
    { adapter: adapterFor(format), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, passport: testPassport(format), request: REQUEST, route: { kind: "direct" }, timeouts: TIMEOUTS, retry: ONE_ATTEMPT, stream },
    (e) => events.push(e),
  );
  return { end, events };
}

const text = (end: Extract<StreamEvent, { type: "done" }>): string => end.result.message.content.map((p) => (p.type === "text" ? p.text : "")).join("");
const calls = (end: Extract<StreamEvent, { type: "done" }>) => end.result.message.content.filter((p) => p.type === "tool_call");

interface Expected {
  plainText: string;
  streamed: string;
  toolText: string;
  tool: { name: string; input: Record<string, unknown> };
  parallel: [string, string];
  partial: string;
}
const EXPECT: Record<ApiFormat, Expected> = {
  anthropic: {
    plainText: "Hello!",
    streamed: "Hello!",
    toolText: "Okay, let's check the weather for San Francisco, CA:",
    tool: { name: "get_weather", input: { location: "San Francisco, CA" } },
    parallel: ["get_weather", "get_time"],
    partial: "Hello",
  },
  openai: {
    plainText: "Hello! How can I assist you today?",
    streamed: "Hello there",
    toolText: "",
    tool: { name: "get_weather", input: { location: "Paris, France" } },
    parallel: ["get_weather", "get_time"],
    partial: "Hello",
  },
};

/** One row per case and adapter, printed at the end for docs/PROGRESS.md. */
const table: { format: ApiFormat; case: string; outcome: string }[] = [];
const note = (format: ApiFormat, name: string, outcome: string): void => void table.push({ format, case: name, outcome });

describe.each(["anthropic", "openai"] as const)("contract: %s adapter", (format) => {
  const want = EXPECT[format];

  it("plain text (whole response)", async () => {
    const { end } = await run(format, "plain-text", false);
    expect(end.type).toBe("done");
    if (end.type !== "done") return;
    expect(text(end)).toBe(want.plainText);
    expect(end.result.stopReason).toBe<StopReason>("end");
    expect(end.result.usage.estimated).toBe(false);
    expect(end.result.usage.inputTokens).toBeGreaterThan(0);
    note(format, "plain text", `done, "${text(end)}", ${end.result.usage.inputTokens} in / ${end.result.usage.outputTokens} out`);
  });

  it("streamed text arrives as deltas", async () => {
    const { end, events } = await run(format, "streamed-text");
    expect(end.type).toBe("done");
    if (end.type !== "done") return;
    expect(text(end)).toBe(want.streamed);
    const deltas = events.filter((e) => e.type === "text");
    expect(deltas.length).toBeGreaterThanOrEqual(2);
    expect(end.result.usage.outputTokens).toBeGreaterThan(0);
    note(format, "streamed text", `done, ${deltas.length} deltas, "${text(end)}"`);
  });

  it("one tool call", async () => {
    const { end } = await run(format, "one-tool-call");
    expect(end.type).toBe("done");
    if (end.type !== "done") return;
    expect(end.result.stopReason).toBe<StopReason>("tool_use");
    const c = calls(end);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ name: want.tool.name, input: want.tool.input });
    expect(c[0]?.inputError).toBeUndefined();
    expect(text(end)).toBe(want.toolText);
    note(format, "one tool call", `tool_use, ${c[0]?.name}(${JSON.stringify(c[0]?.input)})`);
  });

  it("parallel tool calls, in order", async () => {
    const { end } = await run(format, "parallel-tool-calls");
    expect(end.type).toBe("done");
    if (end.type !== "done") return;
    const c = calls(end);
    expect(c.map((x) => x.name)).toEqual(want.parallel);
    expect(c.every((x) => x.inputError === undefined)).toBe(true);
    expect(new Set(c.map((x) => x.id)).size).toBe(2);
    note(format, "parallel tool calls", `tool_use, ${c.map((x) => x.name).join(" + ")}`);
  });

  it("a tool call with invalid JSON keeps what arrived and says why", async () => {
    const { end } = await run(format, "invalid-tool-json");
    expect(end.type).toBe("done");
    if (end.type !== "done") return;
    const [c] = calls(end);
    expect(c?.input).toEqual({});
    expect(c?.rawInput).toBe('{"location": "Par');
    expect(c?.inputError).toMatch(/not valid JSON/);
    note(format, "invalid tool JSON", `tool_call kept, inputError set, raw kept`);
  });

  it("a refusal ends with stopReason refusal and its text", async () => {
    const { end } = await run(format, "refusal");
    expect(end.type).toBe("done");
    if (end.type !== "done") return;
    expect(end.result.stopReason).toBe<StopReason>("refusal");
    expect(end.result.refusal?.length).toBeGreaterThan(10);
    note(format, "refusal", `stopReason refusal, "${end.result.refusal?.slice(0, 40)}…"`);
  });

  it("a mid-stream disconnect fails as network, keeping what arrived", async () => {
    const { end, events } = await run(format, "mid-stream-disconnect");
    expect(end.type).toBe("failed");
    if (end.type !== "failed") return;
    expect(end.failure.kind).toBe<ProviderErrorKind>("network");
    expect(end.partial.content).toEqual([{ type: "text", text: want.partial }]);
    expect(events.some((e) => e.type === "text")).toBe(true); // delivered before the cut
    note(format, "mid-stream disconnect", `failed network (${end.failure.code}), kept "${want.partial}"`);
  });

  const failures: [string, string, ProviderErrorKind, ((f: Extract<StreamEvent, { type: "failed" }>) => void)?][] = [
    ["rate limit", "rate-limit", "rate_limited", (f) => expect(f.failure.retryAfterMs).toBe(2_000)],
    ["quota exhausted", "quota-exhausted", "quota"],
    ["invalid key", "invalid-key", "auth", (f) => expect(f.failure.message).not.toMatch(/sk-|\*\*\*/)],
    ["context too long", "context-too-long", "context_too_long"],
  ];
  it.each(failures)("%s maps to its typed error with plain words", async (label, fixture, kind, extra) => {
    const { end } = await run(format, fixture);
    expect(end.type).toBe("failed");
    if (end.type !== "failed") return;
    expect(end.failure.kind).toBe(kind);
    expect(end.failure.message.length).toBeGreaterThan(20);
    expect(end.failure.message).not.toContain(KEY);
    expect(end.failure.requestId).toBeTruthy();
    extra?.(end);
    note(format, label, `failed ${kind} (HTTP ${end.failure.status}${end.failure.retryAfterMs !== undefined ? `, wait ${end.failure.retryAfterMs} ms` : ""})`);
  });

  it("an empty response is a normal, empty reply", async () => {
    const { end } = await run(format, "empty-response");
    expect(end.type).toBe("done");
    if (end.type !== "done") return;
    expect(end.result.message.content).toEqual([]);
    expect(end.result.stopReason).toBe<StopReason>("end");
    note(format, "empty response", "done, no content, stopReason end");
  });
});

describe("cache-friendly layout (brief §4.4)", () => {
  const tools = [
    { name: "write_file", description: "Write.", inputSchema: { type: "object" } },
    { name: "read_file", description: "Read.", inputSchema: { type: "object" } },
  ];
  const turn1 = [{ role: "user" as const, content: [{ type: "text" as const, text: "Make a plan." }] }];
  const turn2 = [...turn1, { role: "assistant" as const, content: [{ type: "text" as const, text: "Here is the plan." }] }, { role: "user" as const, content: [{ type: "text" as const, text: "Go." }] }];
  const layout = (conversation: typeof turn2, lessons = "Lesson: run the tests first.") =>
    layoutContext("fake-model", { stable: ["Rules: be careful.", "Tool guidance."], slow: ["Project map: src/, tests/.", lessons], tools, conversation }, { maxOutputTokens: 512 });

  it.each(["anthropic", "openai"] as const)("%s: two consecutive requests share every byte up to where the conversation changed", (format) => {
    const passport = testPassport(format, { promptCache: format === "anthropic" ? "explicit" : "automatic" });
    const a = adapterFor(format).chatRequest({ baseUrl: "http://x/v1", apiKey: KEY }, layout(turn1), passport, true).body ?? "";
    const b = adapterFor(format).chatRequest({ baseUrl: "http://x/v1", apiKey: KEY }, layout(turn2), passport, true).body ?? "";
    // The first body ends with its last message and `]}`; the second continues the same array.
    expect(sharedPrefixBytes(a, b)).toBe(Buffer.byteLength(a) - Buffer.byteLength("]}"));
    // A change in a slow part breaks the prefix there, never inside the stable part or the tools.
    const c = adapterFor(format).chatRequest({ baseUrl: "http://x/v1", apiKey: KEY }, layout(turn2, "Lesson: a new one."), passport, true).body ?? "";
    const stableEnd = b.indexOf("Tool guidance.") + "Tool guidance.".length;
    expect(sharedPrefixBytes(b, c)).toBeGreaterThan(stableEnd);
    if (format === "anthropic") {
      // Breakpoints: the last tool, each system layer's last block, and the automatic one — at most 4.
      expect((b.match(/"cache_control"/g) ?? []).length).toBeLessThanOrEqual(4);
    }
  });

  it.each(["anthropic", "openai"] as const)("%s: through the fake provider, the second request reads its shared prefix from the cache", async (format) => {
    fake.load({ turns: [{ reply: { kind: "text", text: "Here is the plan." } }, { reply: { kind: "text", text: "Done." } }] });
    const passport = testPassport(format, { promptCache: format === "anthropic" ? "explicit" : "automatic" });
    const base = { adapter: adapterFor(format), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, passport, route: { kind: "direct" } as const, timeouts: TIMEOUTS, retry: ONE_ATTEMPT };
    const first = await runChatToEnd({ ...base, request: layout(turn1) });
    const second = await runChatToEnd({ ...base, request: layout(turn2) });
    expect(first.type === "done" && second.type === "done").toBe(true);
    if (first.type !== "done" || second.type !== "done") return;
    expect(first.result.usage.cachedInputTokens).toBe(0);
    expect(second.result.usage.cachedInputTokens).toBeGreaterThan(0);
    expect(second.result.usage.cachedInputTokens).toBeGreaterThanOrEqual(Math.floor(second.result.usage.inputTokens * 0.5));
  });
});

afterAll(() => {
  const lines = table.map((r) => `| ${r.format} | ${r.case} | ${r.outcome} |`);
  console.log(["", "| adapter | case | outcome |", "|---|---|---|", ...lines].join("\n"));
});
