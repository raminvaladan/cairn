import { describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { Timeline, formatCost, formatDuration, isActivityRow, shortPath, toolSubject, toolTitle, turnActivity, type ToolRow } from "./timeline";
import { forecast } from "./forecast";
import { autoChoice, mineModels } from "./models";

let seq = 0;
const SID = "01JAAAAAAAAAAAAAAAAAAAAAAA";
function ev(type: string, payload: unknown, extra: Partial<StoredEvent> = {}, at = 1_700_000_000_000 + seq * 1000): StoredEvent {
  return { id: `E${String(seq).padStart(25, "0")}`, sessionId: SID, seq: seq++, type, v: 1, ts: new Date(at).toISOString(), turnId: "T", stepId: null, parentId: null, payload, checksum: "x", ...extra } as StoredEvent;
}
const created = () => ev("session.created", { environmentId: SID, folders: ["C:/p"], title: "t", mode: "manual", modelId: "m1" });

describe("Timeline", () => {
  it("keeps visible fragments and continuation status when replayed", () => {
    seq = 0;
    const recorded = [created(), ev("turn.started", { trigger: "user" })];
    const live = Timeline.from(recorded);
    for (const [i, reason] of ["max_tokens", "stream_interrupted", "end"].entries()) {
      const messageId = `M${i}`;
      const text = ["سلام", " و", " درود"][i]!;
      const events = [
        ev("message.model.delta", { text, modelId: "m1" }, { stepId: messageId }),
        ev("message.model.completed", { messageId, modelId: "m1", stopReason: reason, content: [{ type: "text", text }] }),
      ];
      recorded.push(...events);
      live.applyAll(events);
      if (i < 2) expect(turnActivity(live, true)?.label).toBe("Continuing the response");
    }
    expect(live.rows.filter(row => row.kind === "assistant")).toMatchObject([
      { text: "سلام", continuation: "limit" }, { text: " و", continuation: "connection" }, { text: " درود" },
    ]);
    expect(Timeline.from(recorded).rows).toEqual(live.rows);
  });

  it("shows an empty cut as a notice instead of a blank assistant message", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" }),
      ev("message.model.completed", { messageId: "M1", modelId: "m1", stopReason: "max_tokens_tool", content: [] })]);
    expect(t.rows.at(-1)).toMatchObject({ kind: "notice", text: "Output limit reached. Incomplete tool calls discarded." });
    expect(t.rows.some(row => row.kind === "assistant")).toBe(false);
  });

  it("replays an image-only assistant reply without inventing text", () => {
    seq = 0;
    const media = [{ mediaType: "image/png", hash: "a".repeat(64) }];
    const recorded = [created(), ev("turn.started", { trigger: "user" })];
    const completion = ev("message.model.completed", {
      messageId: SID, modelId: "m1", stopReason: "end", content: [], media,
    });
    const live = Timeline.from(recorded);
    live.apply(completion);
    const replay = Timeline.from([...recorded, completion]);
    expect(live.rows.at(-1)).toMatchObject({ kind: "assistant", media, text: "", streaming: false });
    expect(replay.rows).toEqual(live.rows);
  });

  it("shows an unfinished plan as a resumable pause, not an error", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" }), ev("turn.ended", { reason: "incomplete_plan", detail: "Paused with unfinished plan items.", steps: 1 })]);
    expect(t.rows.filter((row) => row.kind === "notice").at(-1)).toMatchObject({ kind: "notice", icon: "stopped", text: "Paused with unfinished plan items." });
    expect(t.lastTurnEnd?.reason).toBe("incomplete_plan");
    expect(t.rows.some((row) => row.kind === "notice" && row.icon === "failed")).toBe(false);
  });

  it("stops old Thinking on a retry even for logs without an abandonment event", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" })]);
    expect(turnActivity(t, true)?.label).toBe("Waiting for the model’s first response");
    const active = () => t.rows.filter((row) => row.kind === "thinking" && row.streaming).map((row) => row.id);
    t.apply(ev("thinking.delta", { text: "First attempt", modelId: "m1" }, { stepId: "M1" }));
    expect(active()).toEqual(["t:M1"]);
    t.apply(ev("error", { where: "provider", code: "idle", message: "The stream stopped.", retryable: true, retry: { attempt: 2, maxAttempts: 12 } }));
    expect(t.retrying).toBe(true);
    expect(turnActivity(t, true)?.label).toBe("Retrying the model request (2/12)");
    expect(active()).toEqual([]);
    t.apply(ev("thinking.delta", { text: "Next attempt", modelId: "m1" }, { stepId: "M2" }));
    expect(active()).toEqual(["t:M2"]);
    expect(t.retrying).toBe(false);
    t.apply(ev("turn.ended", { reason: "error", detail: "The stream stopped.", steps: 1 }));
    expect(active()).toEqual([]);
    expect(turnActivity(t, true)).toBeUndefined();
    expect(t.rows.filter((row) => row.kind === "notice").map((row) => row.icon)).toEqual(["retry", "failed"]);
    expect(t.rows.filter(isActivityRow).map((row) => row.kind)).toEqual(["thinking", "notice", "thinking"]);
    expect(t.rows.filter((row) => !isActivityRow(row)).map((row) => row.kind)).toEqual(["notice"]);
  });

  it("distinguishes known wait causes and clears the live state on recovery", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" })]);
    const notice = { what: "Provider problem", doing: "Waiting", can: "Stop" };
    const wait = (reason: string, kind: string, extra = {}) => ev("connection.waiting", {
      reason, accountId: "P", provider: "test", failure: { kind, message: "failed" }, notice, ...extra,
    });
    t.apply(wait("connection", "network", { offline: true }));
    expect(turnActivity(t, true)?.label).toBe("Offline · reconnecting");
    t.apply(wait("connection", "timeout"));
    expect(turnActivity(t, true)?.label).toBe("Provider timed out · retrying");
    t.apply(wait("provider_busy", "rate_limited", { attempt: 2 }));
    expect(turnActivity(t, true)?.label).toBe("Rate limited · retrying (wait 2)");
    t.apply(wait("provider_busy", "provider", { attempt: 3 }));
    expect(turnActivity(t, true)?.label).toBe("Provider unavailable · retrying (wait 3)");
    t.apply(ev("connection.resumed", { reason: "provider_busy", waitedMs: 2000, checks: 0, how: "path_open" }));
    expect(turnActivity(t, true)?.label).toBe("Waiting for the model’s first response");
  });

  it("shows the current tool and then waits for the next model response", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" })]);
    t.apply(ev("message.model.completed", { messageId: "M1", modelId: "m1", stopReason: "tool_use", content: [] }));
    t.apply(ev("tool.call.requested", { callId: "c1", tool: "read_file", input: { path: "example.txt" } }));
    t.apply(ev("tool.started", { callId: "c1" }));
    expect(turnActivity(t, true)).toMatchObject({ label: "Working · Read file", since: t.openTurn?.startedAt });
    t.apply(ev("tool.result", { callId: "c1", ok: true, output: "file", durationMs: 10 }));
    expect(turnActivity(t, true)?.label).toBe("Waiting for the model’s next response");
  });

  it("streams a reply, then replaces it with the completed text; speed is measured from the stream", () => {
    seq = 0;
    const t = new Timeline();
    t.applyAll([created(), ev("turn.started", { trigger: "user" }), ev("message.user", { text: "hi", attachments: [], lang: "en" })]);
    t.apply(ev("message.model.delta", { text: "Hello there, this is a reply that streams in pieces.", modelId: "m1" }, { stepId: "M1" }));
    expect(t.rows.at(-1)).toMatchObject({ kind: "assistant", streaming: true });
    expect(t.streaming?.chars).toBeGreaterThan(40);
    const first = t.rows.at(-1);
    t.apply(ev("message.model.completed", { messageId: "M1", modelId: "m1", stopReason: "end", content: [{ type: "text", text: "Hello there, final." }] }, { stepId: "M1" }));
    expect(t.rows.at(-1)).toMatchObject({ kind: "assistant", streaming: false, text: "Hello there, final." });
    // A changed row is a new object; untouched rows keep their identity (memoised rows do not re-render).
    expect(t.rows.at(-1)).not.toBe(first);
    expect(t.rows[0]!.kind).toBe("user");
    expect(t.lastSpeed).toBeGreaterThan(0);
  });

  it("a tool step goes waiting → asked → allowed → running → done, with output and files", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" })]);
    const user = t.rows;
    t.apply(ev("tool.call.requested", { callId: "c1", tool: "run_command", input: { command: "pnpm test" }, modelId: "m1" }, { stepId: "S1" }));
    t.apply(ev("permission.asked", { callId: "c1", sentence: "Cairn wants to run a command.", detail: "pnpm test", risk: "high", mode: "manual" }, { stepId: "S1" }));
    expect(t.waiting).toEqual({ callId: "c1", kind: "permission" });
    t.apply(ev("permission.answered", { callId: "c1", decision: "allow", by: "user", remember: false }, { stepId: "S1" }));
    expect(t.waiting).toBeUndefined();
    t.apply(ev("tool.started", { callId: "c1" }, { stepId: "S1" }));
    t.apply(ev("tool.output.delta", { callId: "c1", stream: "stdout", text: "ok 1\n", truncated: false }, { stepId: "S1" }));
    t.apply(ev("tool.result", { callId: "c1", ok: true, output: "ok 1\n", durationMs: 1234, exitCode: 0 }, { stepId: "S1" }));
    const row = t.rows.at(-1) as ToolRow;
    expect(row).toMatchObject({ state: "done", durationMs: 1234, exitCode: 0, output: "ok 1\n", permission: { decision: "allow", by: "user" } });
    expect(toolTitle(row)).toBe("Run command");
    expect(toolSubject(row)).toBe("pnpm test");
    expect(user).toEqual([]);
  });

  it("a refused command is marked refused with the guard's reason; a task_list call is not a row but feeds the tasks", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" })]);
    t.apply(ev("tool.call.requested", { callId: "c1", tool: "run_command", input: { command: "rm -rf /" }, modelId: "m1" }));
    t.apply(ev("guard.refused", { callId: "c1", guard: "destructive", reason: "Deletes everything." }));
    t.apply(ev("tool.result", { callId: "c1", ok: false, output: "Deletes everything.", durationMs: 0, code: "denied" }));
    expect(t.rows.at(-1)).toMatchObject({ refused: { guard: "destructive", reason: "Deletes everything." }, state: "failed", code: "denied" });
    t.apply(ev("tool.call.requested", { callId: "c2", tool: "task_list", input: {}, modelId: "m1" }));
    t.apply(ev("tasklist.changed", { items: [{ id: "a", text: "Read", state: "in_progress" }, { id: "b", text: "Write", state: "pending" }], inProgressId: "a" }));
    t.apply(ev("tool.result", { callId: "c2", ok: true, output: "ok", durationMs: 1 }));
    expect(t.rows.filter((r) => r.kind === "tool")).toHaveLength(1);
    expect(t.currentTask?.text).toBe("Read");
    expect(t.tasks[0]!.startedAt).toBeDefined();
  });

  it("skips events it has, and reports a gap", () => {
    seq = 0;
    const t = Timeline.from([created()]);
    const again = { ...ev("turn.started", { trigger: "user" }), seq: 0 };
    expect(t.apply(again as StoredEvent)).toBe(false);
    seq = 5;
    expect(t.apply(ev("turn.started", { trigger: "user" }))).toBe(false);
    expect(t.gap).toBe(true);
  });

  it("turn endings other than stop leave a notice in the engine's words; a turn's numbers feed the forecast", () => {
    seq = 0;
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" }), ev("usage.recorded", { requestId: "r", modelId: "m1", tokensIn: 100, tokensOut: 50, tokensCached: 0, cost: 0.02, currency: "USD", estimated: false })]);
    t.apply(ev("turn.ended", { reason: "step_ceiling", steps: 3, detail: "Stopped after 3 model steps." }));
    expect(t.rows.at(-1)).toMatchObject({ kind: "notice", icon: "stopped", detail: "Stopped after 3 model steps." });
    expect(t.turns).toEqual([{ steps: 3, durationMs: 2000, cost: 0.02, tokensOut: 50 }]);
    const f = forecast({ turns: t.turns, nextTokens: 12_000, prices: { inputPerMTok: 3, outputPerMTok: 15, cachedInputPerMTok: 0.3 } });
    expect(f).toMatchObject({ steps: [3, 3], timeMs: [2000, 2000], cost: [0.02, 0.02] });
    expect(f.nextCost).toBeCloseTo(0.036, 5);
    expect(forecast({ turns: [], nextTokens: 1000, prices: null }).basis).toMatch(/unknown until/);
  });

  it("uses a neutral loop-stop title and preserves the engine's actionable detail", () => {
    seq = 0;
    const detail = "Stopped: the model called browser_read with the same input 3 times and got the same result each time. The work so far is kept. You can continue.";
    const t = Timeline.from([created(), ev("turn.started", { trigger: "user" })]);
    t.apply(ev("turn.ended", { reason: "loop_detected", steps: 6, detail }));
    expect(t.rows.at(-1)).toMatchObject({ kind: "notice", text: "Paused after repeated steps.", detail });
    expect(t.lastTurnEnd).toEqual({ reason: "loop_detected", detail });
  });

  it("a 5,000-event log projects in one pass, quickly", () => {
    seq = 0;
    const events: StoredEvent[] = [created()];
    for (let i = 0; events.length < 5000; i++) {
      events.push(ev("turn.started", { trigger: "user" }));
      events.push(ev("message.user", { text: `message ${i}`, attachments: [], lang: "en" }));
      events.push(ev("tool.call.requested", { callId: `c${i}`, tool: "read_file", input: { path: `f${i}.ts` }, modelId: "m1" }, { stepId: `S${i}` }));
      events.push(ev("tool.started", { callId: `c${i}` }, { stepId: `S${i}` }));
      events.push(ev("tool.result", { callId: `c${i}`, ok: true, output: "x".repeat(200), durationMs: 5 }, { stepId: `S${i}` }));
      events.push(ev("message.model.completed", { messageId: `M${i}`, modelId: "m1", stopReason: "end", content: [{ type: "text", text: `answer ${i}` }] }, { stepId: `M${i}` }));
      events.push(ev("turn.ended", { reason: "stop", steps: 1 }));
    }
    const started = performance.now();
    const t = Timeline.from(events.slice(0, 5000));
    expect(performance.now() - started).toBeLessThan(500);
    expect(t.lastSeq).toBe(4999);
    expect(t.rows.length).toBeGreaterThan(2000);
  });
});

describe("words", () => {
  it("shows a path inside the session's folder relative to it, whatever the case or separators", () => {
    expect(shortPath("C:\\Work\\App\\src\\a.ts", ["c:/work/app"])).toBe("src\\a.ts");
    expect(shortPath("C:/Work/App/src/a.ts", ["C:\\Work\\App\\"])).toBe("src/a.ts");
    expect(shortPath("D:/other/a.ts", ["C:/Work/App"])).toBe("D:/other/a.ts");
    expect(shortPath("C:/Work/Apple/a.ts", ["C:/Work/App"])).toBe("C:/Work/Apple/a.ts");
  });

  it("formats durations and costs", () => {
    expect([formatDuration(450), formatDuration(1234), formatDuration(48_000), formatDuration(184_000)]).toEqual(["450 ms", "1.2 s", "48 s", "3 min 4 s"]);
    expect([formatCost(0, false), formatCost(0.004, false), formatCost(0.123, true)]).toEqual(["$0.00", "<$0.01", "≈ $0.12"]);
  });
});

describe("Auto's rule", () => {
  const model = (key: string, tier: string, out: number | null) => ({
    id: key,
    modelKey: key,
    displayName: key,
    maxOutputTokens: 1000,
    tools: true,
    vision: false,
    search: false,
    tier: tier as "strong",
    contextWindow: 100_000,
    prices: out === null ? null : { currency: "USD" as const, inputPerMTok: 1, outputPerMTok: out, cachedInputPerMTok: 0.1 },
    inCatalog: true,
    example: false,
    enabled: true,
  });
  it("keeps provisioned models out of Auto until access is confirmed", () => {
    const [limited, regular] = mineModels([{
      id: "a1", provider: "custom", format: "openai", label: "Sarvam", baseUrl: "https://api.sarvam.ai/v2", hasKey: true,
      models: [model("deepseekv4-pro", "frontier", 1), model("glm5.3", "strong", 2)],
    }]);
    if (!limited || !regular) throw new Error("Missing test models");
    for (const provisionedAccess of ["unknown", "denied"] as const) {
      const restricted = { ...limited, provisionedAccess };
      expect(autoChoice([restricted])).toBeUndefined();
      expect(autoChoice([restricted, regular])?.model).toBe(regular);
    }
    expect(autoChoice([{ ...limited, provisionedAccess: "confirmed" }, regular])?.model.modelKey).toBe(limited.modelKey);
  });

  it("takes the strongest tier, then the cheapest; only models with a key and ticked", () => {
    const models = mineModels([
      { id: "a1", provider: "custom", format: "openai", label: "A", baseUrl: "", hasKey: true, models: [model("fast-1", "fast", 1), model("strong-dear", "strong", 15), model("strong-cheap", "strong", 4)] },
      { id: "a2", provider: "custom", format: "openai", label: "B", baseUrl: "", hasKey: false, models: [model("frontier-nokey", "frontier", 1)] },
    ]);
    const choice = autoChoice(models)!;
    expect(choice.model.modelKey).toBe("strong-cheap");
    expect(choice.reason).toMatch(/strongest tier you have enabled \(Strong\), and the cheapest of the 2/);
    expect(autoChoice([])).toBeUndefined();
  });
});
