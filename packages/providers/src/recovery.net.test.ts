/**
 * Slow and broken links are the normal case (brief §4.5, §7.3). Against the local fake provider (port 7313) with the
 * throttle, the stall and the drop under the test's control, a call must: keep what arrived, detect a stall by its
 * idle timer, retry within bounds with backoff, resume or restart, finish, and stop at once on cancel. The numbers
 * each test measures are printed for docs/PROGRESS.md.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApiFormat } from "@cairn/protocol";
import { adapterFor } from "./index.js";
import { FakeProvider } from "./fake/server.js";
import type { FakeScriptInput } from "./fake/script.js";
import { runChat, runChatToEnd, type CallOptions, type StreamEvent } from "./runner.js";
import { testPassport } from "./fake/test-passport.js";

const PORT = 7313;
const PREFILL_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "anthropic");
const KEY = "PLACEHOLDER.recovery.key.not.real";
const fake = new FakeProvider({ script: {} });
beforeAll(() => fake.start(PORT));
afterAll(() => fake.stop());

const FORMATS = ["anthropic", "openai"] as const;
const LONG = "Cairn keeps every token that arrived, and the turn is never lost when the link breaks. ".repeat(4).trim();
const measured: string[] = [];

function options(format: ApiFormat, over: Partial<CallOptions> = {}): CallOptions {
  return {
    adapter: adapterFor(format),
    endpoint: { baseUrl: fake.baseUrl, apiKey: KEY },
    passport: testPassport(format),
    request: {
      model: "fake-model",
      system: [{ text: "Test.", layer: "stable" }],
      tools: [],
      messages: [{ role: "user", content: [{ type: "text", text: "Say the sentence." }] }],
      maxOutputTokens: 512,
    },
    route: { kind: "direct" },
    timeouts: { connectMs: 2_000, firstByteMs: 5_000, idleMs: 1_500, totalMs: 60_000 },
    retry: { maxAttempts: 4, baseDelayMs: 50, maxDelayMs: 200, maxRetryAfterMs: 5_000 },
    random: () => 0.5,
    ...over,
  };
}

async function collect(opts: CallOptions): Promise<{ events: StreamEvent[]; end: Extract<StreamEvent, { type: "done" | "failed" }> }> {
  const events: StreamEvent[] = [];
  const end = await runChatToEnd(opts, (e) => events.push(e));
  return { events, end };
}
const textOf = (e: StreamEvent[]): string => e.filter((x) => x.type === "text").map((x) => (x.type === "text" ? x.delta : "")).join("");
const finalText = (end: Extract<StreamEvent, { type: "done" | "failed" }>): string =>
  (end.type === "done" ? end.result.message : end.partial).content.map((p) => (p.type === "text" ? p.text : "")).join("");

describe.each(FORMATS)("recovery: %s", (format) => {
  it("a throttled link (4 KB/s in 64-byte pieces) is slow but complete", async () => {
    fake.load({ turns: [{ reply: { kind: "text", text: LONG }, delivery: { bytesPerSecond: 4096, sliceBytes: 64 } }] });
    const started = performance.now();
    const { end } = await collect(options(format));
    const ms = performance.now() - started;
    expect(end.type).toBe("done");
    expect(finalText(end)).toBe(LONG);
    // The body really was throttled: it cannot have arrived faster than its size at 4 KB/s.
    const events = LONG.length / 8;
    expect(ms).toBeGreaterThan(((events * 120) / 4096) * 1000 * 0.8);
    measured.push(`${format}: throttled 4096 B/s, ${Math.round(events)} text events, ${Math.round(ms)} ms, complete`);
  });

  it("a stall longer than the idle timeout is detected, retried and finished", async () => {
    fake.load({
      turns: [
        { reply: { kind: "text", text: LONG }, delivery: { stall: { afterEvents: 5, ms: 4_000 } } },
        { reply: { kind: "text", text: LONG } },
      ],
    });
    const started = performance.now();
    const { events, end } = await collect(options(format));
    const retry = events.find((e) => e.type === "retry");
    expect(retry?.type === "retry" && retry.failure.kind).toBe("timeout");
    expect(retry?.type === "retry" && retry.failure.code).toBe("idle");
    expect(retry?.type === "retry" && retry.kept.content.length).toBeGreaterThan(0); // what arrived before the stall
    expect(events.some((e) => e.type === "resumed" && e.mode === "restart")).toBe(true);
    expect(end.type).toBe("done");
    expect(finalText(end)).toBe(LONG);
    measured.push(`${format}: stall 4000 ms after 5 events, idle 1500 ms → timeout(idle), restart, done in ${Math.round(performance.now() - started)} ms`);
  });

  it("a connection dropped mid-stream keeps what arrived, restarts, and finishes", async () => {
    fake.load({ turns: [{ reply: { kind: "text", text: LONG }, delivery: { dropAfterEvents: 8 } }, { reply: { kind: "text", text: LONG } }] });
    const { events, end } = await collect(options(format));
    const i = events.findIndex((e) => e.type === "retry");
    const before = textOf(events.slice(0, i));
    expect(before.length).toBeGreaterThan(0);
    const retry = events[i];
    expect(retry?.type === "retry" && retry.failure.kind).toBe("network");
    expect(retry?.type === "retry" && finalText({ type: "failed", failure: retry.failure, partial: retry.kept, attempts: [] })).toBe(before);
    expect(events[i + 1]).toEqual({ type: "resumed", attempt: 2, mode: "restart" });
    expect(end.type).toBe("done");
    if (end.type !== "done") return;
    expect(finalText(end)).toBe(LONG);
    expect(end.result.attempts.map((a) => a.failure?.kind ?? "ok")).toEqual(["network", "ok"]);
    expect(end.result.attempts[0]?.delivered.content).toEqual([{ type: "text", text: before }]);
    measured.push(`${format}: drop after 8 events (${before.length} chars kept) → network, restart, done; attempts 2`);
  });

  it("drops on every attempt end in a failure that still holds what arrived, within the bound", async () => {
    fake.load({ turns: [{ reply: { kind: "text", text: LONG }, delivery: { dropAfterEvents: 6 } }] });
    const waits: number[] = [];
    const { end } = await collect(options(format, { sleep: async (ms) => void waits.push(ms) }));
    expect(end.type).toBe("failed");
    if (end.type !== "failed") return;
    expect(end.attempts).toHaveLength(4);
    expect(finalText(end).length).toBeGreaterThan(0);
    // Backoff with equal jitter (random 0.5): 3/4 of 50, 100, 200 ms.
    expect(waits).toEqual([38, 75, 150]);
  });

  it("a 429 with Retry-After waits what the provider asked, then succeeds", async () => {
    fake.load({ turns: [{ reply: { kind: "error", error: "rate_limited", retryAfterSeconds: 1 } }, { reply: { kind: "text", text: "ok" } }] });
    const waits: number[] = [];
    const { end } = await collect(options(format, { sleep: async (ms) => void waits.push(ms) }));
    expect(waits).toEqual([1_000]);
    expect(end.type).toBe("done");
  });

  it("a 429 asking for longer than the bound fails at once with the wait, for the person to decide", async () => {
    fake.load({ turns: [{ reply: { kind: "error", error: "rate_limited", retryAfterSeconds: 120 } }] });
    const waits: number[] = [];
    const { end } = await collect(options(format, { sleep: async (ms) => void waits.push(ms) }));
    expect(waits).toEqual([]);
    expect(end.type === "failed" && end.failure).toMatchObject({ kind: "rate_limited", retryAfterMs: 120_000 });
  });

  it("an overloaded provider is retried with backoff; a wrong key is not retried", async () => {
    fake.load({ turns: [{ reply: { kind: "error", error: "overloaded" } }, { reply: { kind: "error", error: "overloaded" } }, { reply: { kind: "text", text: "ok" } }] });
    const waits: number[] = [];
    const first = await collect(options(format, { sleep: async (ms) => void waits.push(ms) }));
    expect(first.end.type).toBe("done");
    expect(waits).toEqual([38, 75]);
    fake.load({ turns: [{ reply: { kind: "error", error: "auth" } }] });
    const second = await collect(options(format));
    expect(second.end.type === "failed" && second.end.attempts.length).toBe(1);
  });

  it("cancel stops the request at once and leaves nothing running", async () => {
    fake.load({ turns: [{ reply: { kind: "text", text: LONG }, delivery: { eventDelayMs: 100 } }] });
    const timersBefore = process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
    const controller = new AbortController();
    let abortedAt = 0;
    let endAt = 0;
    let last: StreamEvent | undefined;
    for await (const e of runChat(options(format, { signal: controller.signal }))) {
      last = e;
      if (e.type === "text" && !abortedAt) {
        abortedAt = performance.now();
        controller.abort();
      }
      if (e.type === "failed" || e.type === "done") endAt = performance.now();
    }
    expect(last?.type === "failed" && last.failure.kind).toBe("cancelled");
    const stopMs = endAt - abortedAt;
    expect(stopMs).toBeLessThan(200);
    // The server saw the client go away (the socket was destroyed, not left to finish).
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.requests.at(-1)?.clientAborted).toBe(true);
    // S1: the count must come back to where it was within a second. The fake server runs in this process and sleeps
    // 100 ms (setTimeout) between events, so for up to 100 ms after the client left it still holds a timer of its
    // own; counting at a fixed 50 ms counted it whenever its sleep had begun just before the abort ("expected 3 to be
    // less than or equal to 2" in S1's second `pnpm test`, under load). A timer left by runChat (its stall watchdog,
    // a back-off) lives for seconds and still fails this.
    await expect.poll(() => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length, { timeout: 1000, interval: 25 }).toBeLessThanOrEqual(timersBefore);
    measured.push(`${format}: cancel → failed(cancelled) in ${stopMs.toFixed(1)} ms; server saw the client leave; no timer left`);
  });

  it("repeated network changes are bounded and Stop aborts immediately", async () => {
    const changed = new AbortController();
    changed.abort();
    let interruptions = 0;
    const bounded = await collect(options(format, {
      retry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 1, maxRetryAfterMs: 10 },
      interrupt: () => { interruptions++; return changed.signal; },
    }));
    if (bounded.end.type !== "failed") throw new Error("Expected bounded network-change retry to fail.");
    expect(bounded.end.attempts).toHaveLength(3);
    expect(bounded.events.filter((event) => event.type === "retry").map(({ attempt, maxAttempts }) => [attempt, maxAttempts])).toEqual([[1, 3], [2, 3]]);
    expect(interruptions).toBe(3);

    const stop = new AbortController();
    stop.abort();
    const stopped = await collect(options(format, { signal: stop.signal, interrupt: () => changed.signal }));
    if (stopped.end.type !== "failed") throw new Error("Expected Stop to fail the request.");
    expect(stopped.end.failure.kind).toBe("cancelled");
    expect(stopped.end.attempts).toHaveLength(1);
  });

  it("bounds repeated network changes at the default attempt ceiling", async () => {
    const changed = new AbortController();
    changed.abort();
    let interruptions = 0;
    const input = options(format, { interrupt: () => { interruptions++; return changed.signal; } });
    delete input.retry;
    const bounded = await collect(input);
    if (bounded.end.type !== "failed") throw new Error("Expected the default network-change retry budget to fail.");
    expect(bounded.end.attempts).toHaveLength(12);
    expect(bounded.events.filter((event) => event.type === "retry").map(({ attempt, maxAttempts }) => [attempt, maxAttempts])).toEqual(
      Array.from({ length: 11 }, (_, i) => [i + 1, 12]),
    );
    expect(interruptions).toBe(12);
  });

  it("delivers a 1,000-chunk stream whole and in order (timings: scripts/measure-stream.mjs, server in its own process)", async () => {
    const text = Array.from({ length: 1_000 }, (_, i) => String(i % 10).repeat(4)).join("");
    fake.load({ turns: [{ reply: { kind: "text", text }, chunkChars: 4 }] });
    const { events, end } = await collect(options(format));
    expect(events.filter((e) => e.type === "text")).toHaveLength(1_000);
    expect(finalText(end)).toBe(text);
  });
});

describe("resume by prefill (a passport that allows it)", () => {
  it("anthropic: a cut reply is continued from what arrived, and the two parts join exactly", async () => {
    const whole = "The quick brown fox jumps over the lazy dog and keeps running.";
    // The first attempt is cut after a few text events; the fake then "continues" with the rest.
    const cutAfterEvents = 6; // message_start, block_start, ping, then 3 text deltas of 8 chars
    const kept = whole.slice(0, 24);
    const script: FakeScriptInput = {
      turns: [{ reply: { kind: "text", text: whole }, delivery: { dropAfterEvents: cutAfterEvents } }, { reply: { kind: "text", text: whole.slice(kept.trimEnd().length) } }],
    };
    fake.load(script);
    const { events, end } = await collect(options("anthropic", { passport: testPassport("anthropic", { resume: "prefill" }) }));
    expect(events.some((e) => e.type === "resumed" && e.mode === "prefill")).toBe(true);
    // The second request ends with the kept text as the start of the assistant's turn (trailing space trimmed).
    const body = JSON.parse(fake.requests.at(-1)?.body ?? "{}") as { messages: { role: string; content: { text: string }[] }[] };
    expect(body.messages.at(-1)).toEqual({ role: "assistant", content: [{ type: "text", text: kept.trimEnd() }] });
    expect(end.type).toBe("done");
    expect(finalText(end)).toBe(whole);
    measured.push(`anthropic prefill: cut after ${kept.length} chars, continued, final text exact (${whole.length} chars)`);
  });

  it("openai: the format has no continuation, so the same cut restarts instead", async () => {
    fake.load({ turns: [{ reply: { kind: "text", text: LONG }, delivery: { dropAfterEvents: 5 } }, { reply: { kind: "text", text: LONG } }] });
    const { events, end } = await collect(options("openai", { passport: testPassport("openai", { resume: "prefill" }) }));
    expect(events.some((e) => e.type === "resumed" && e.mode === "restart")).toBe(true);
    expect(finalText(end)).toBe(LONG);
  });
});

afterAll(() => console.log(["", "Recovery measurements:", ...measured.map((m) => `- ${m}`)].join("\n")));

describe("a model that refuses the continuation", () => {
  it("anthropic: a 400 on the prefill request falls back to one plain restart", async () => {
    const whole = "The quick brown fox jumps over the lazy dog and keeps running.";
    fake.load({
      turns: [
        { reply: { kind: "text", text: whole }, delivery: { dropAfterEvents: 6 } },
        // The documented answer of a model without prefill (errors page, read 2026-11-12).
        { reply: { kind: "fixture", file: "prefill-refused.json" } },
        { reply: { kind: "text", text: whole } },
      ],
    }, PREFILL_DIR);
    const { events, end } = await collect(options("anthropic", { passport: testPassport("anthropic", { resume: "prefill" }) }));
    expect(events.filter((e) => e.type === "resumed").map((e) => (e.type === "resumed" ? e.mode : ""))).toEqual(["prefill", "restart"]);
    expect(end.type === "done" && finalText(end)).toBe(whole);
  });
});
