import { describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { benchTask } from "./bench.js";

function event(type: string, payload: unknown, seq: number): StoredEvent {
  return { type, payload, seq, sessionId: "s", turnId: "t", ts: new Date(1700000000000 + seq * 1000).toISOString() } as StoredEvent;
}
const start = event("turn.started", {}, 1);
const measured = event("usage.recorded", { requestId: "r", modelId: "m", tokensIn: 9, tokensOut: 2, tokensCached: 3, cost: 0.1, currency: "USD", estimated: false }, 2);
const check = event("check.result", { checkId: "c", ok: true, unit: "tests", countsFound: true, counts: { passed: 3, failed: 0, skipped: 1 }, tail: "SECRET path C:/private" }, 3);
const verify = event("verify.ended", { outcome: "passed" }, 4);
const end = (reason: string) => event("turn.ended", { reason, detail: "SECRET" }, 5);

describe("minimal Bench projection", () => {
  it("reports verified success and deduplicated usage, omitting raw evidence", () => {
    const task = benchTask([start, measured, measured, check, verify], end("stop"), () => "glm-4.7")!;
    expect(task).toMatchObject({ outcome: "success", verified: true, checksPassed: 1, testsPassed: 3, testsSkipped: 1, elapsedMs: 4000, models: [{ input: 9, output: 2, cacheRead: 3, costUsd: 0.1 }] });
    expect(JSON.stringify(task)).not.toContain("SECRET");
  });
  it.each([["stop", "unknown"], ["error", "fail"], ["cancelled", "cancel"]])("maps %s", (reason, outcome) => {
    expect(benchTask([start], end(reason!), () => "other")?.outcome).toBe(outcome);
  });
  it("retains unknown normalized cache components separately from observed zero cost", () => {
    const usage = event("usage.recorded", { ...(measured.payload as Record<string, unknown>), tokensCached: 0, cacheWriteTokens: 0, reportedCost: 0 }, 2);
    expect(benchTask([start, usage], end("stop"), () => "glm-4.7")?.models[0]).toMatchObject({ cacheRead: null, cacheWrite: null, costUsd: 0, costEstimated: false });
  });
  it("does not mark a check with reported failed tests as verified", () => {
    const failed = event("check.result", { checkId: "c", ok: true, unit: "tests", countsFound: true, counts: { passed: 1, failed: 1, skipped: 0 } }, 3);
    expect(benchTask([start, failed, verify], end("stop"), () => "other")).toMatchObject({ outcome: "fail", verified: false, testsFailed: 1 });
  });
  it("keeps the same task across a later verification turn", () => {
    const first = benchTask([start, measured], end("stop"), () => "glm-4.7")!;
    const later = { ...end("stop"), turnId: "later", seq: 9, ts: new Date(1700000009000).toISOString() } as StoredEvent;
    const task = benchTask([start, measured, check, verify], later, () => "glm-4.7", start.turnId)!;
    expect(task.taskId).toBe(first.taskId);
    expect(task.revision).toBeGreaterThan(first.revision);
    expect(task.outcome).toBe("success");
    expect(task.models[0]?.input).toBe(9);
  });
  it("labels timeout and retains disjoint model measurements", () => {
    const other = event("usage.recorded", { ...(measured.payload as Record<string, unknown>), requestId: "r", modelId: "m2", estimated: true }, 3);
    const timeout = event("check.result", { checkId: "c", ok: false, stopped: "timeout" }, 4);
    const task = benchTask([start, measured, other, timeout], end("error"), () => "private/path")!;
    expect(task.outcome).toBe("timeout");
    expect(task.models).toHaveLength(2);
    expect(task.models.every(m => m.name === "other")).toBe(true);
  });
});
