import { createHash } from "node:crypto";
import type { StoredEvent } from "@cairn/protocol";

function correlation(value: string): string {
  const h = createHash("sha256").update(`cairn-bench-v1:${value}`).digest("hex");
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20,32)}`;
}

const approvedModels = new Set(["glm-4.5", "glm-4.5-air", "glm-4.6", "glm-4.7", "glm-5"]);

/** A strict projection of a terminal turn. Raw events never leave this function. */
export function benchTask(events: readonly StoredEvent[], end: StoredEvent, modelName: (id: string) => string, initialTurnId = end.turnId) {
  if (end.type !== "turn.ended" || !end.turnId) return undefined;
  const start = events.find(e => e.type === "turn.started" && e.turnId === initialTurnId);
  if (!start) return undefined;
  const created = events.find(e => e.type === "session.created");
  const turn = events.filter(e => e.seq >= start.seq && e.seq <= end.seq);
  const checks = new Map<string, boolean>();
  const testCounts = new Map<string, { passed: number; failed: number; skipped: number }>();
  const checkKeys = new Map<string, string>();
  let verified = false;
  let unprovedCriteria = false;
  let timeout = false;
  let tools = 0;
  let lessons = 0;
  let retries = 0;
  const ids = new Map<string, number>();
  const usage = new Map<string, { model: number; name: string; source: string; estimated: boolean; input: number; output: number; cacheRead: number | null; cacheWrite: number | null; reasoning: number | null; costUsd: number | null; costEstimated: boolean }>();
  const requests = new Set<string>();
  for (const e of turn) {
    if (e.type === "tool.started") tools++;
    if (e.type === "criteria.defined") unprovedCriteria = e.payload.criteria.some(c => !c.proof);
    if (e.type === "lesson.applied") lessons++;
    if (e.type === "check.started") checkKeys.set(e.payload.checkId, e.payload.command);
    if (e.type === "error" && e.payload.where === "provider") {
      if (e.payload.retry) retries++;
      if (e.payload.code === "timeout") timeout = true;
    }
    if (e.type === "check.result") {
      const key = checkKeys.get(e.payload.checkId) ?? e.payload.checkId;
      checks.set(key, e.payload.ok);
      if (e.payload.unit === "tests" && e.payload.countsFound === true) testCounts.set(key, e.payload.counts);
      else testCounts.delete(key);
      timeout ||= e.payload.stopped === "timeout";
    }
    if (e.type === "verify.ended") { verified = e.payload.outcome === "passed"; if (e.payload.outcome === "fed_back") retries++; }
    if (e.type !== "usage.recorded") continue;
    const p = e.payload;
    const requestKey = JSON.stringify([p.modelId, p.requestId]);
    if (requests.has(requestKey)) continue;
    requests.add(requestKey);
    if (!ids.has(p.modelId)) ids.set(p.modelId, ids.size + 1);
    const model = ids.get(p.modelId)!;
    const name = modelName(p.modelId).toLowerCase();
    const costEstimated = p.reportedCost === undefined;
    const key = `${model}:${p.estimated}:${costEstimated}`;
    const row = usage.get(key) ?? { model, name: approvedModels.has(name) ? name : "other", source: "external", estimated: p.estimated, input: 0, output: 0, cacheRead: null, cacheWrite: null, reasoning: null, costUsd: null, costEstimated };
    row.input += p.tokensIn;
    row.output += p.tokensOut;
    // The existing adapters normalize absent cache counts to zero. Preserve positive observations only.
    if (p.tokensCached > 0) row.cacheRead = (row.cacheRead ?? 0) + p.tokensCached;
    if (p.cacheWriteTokens !== undefined && p.cacheWriteTokens > 0) row.cacheWrite = (row.cacheWrite ?? 0) + p.cacheWriteTokens;
    if (p.reasoningTokens !== undefined) row.reasoning = (row.reasoning ?? 0) + p.reasoningTokens;
    if (p.currency === "USD") row.costUsd = (row.costUsd ?? 0) + (p.reportedCost ?? p.cost);
    usage.set(key, row);
  }
  const passed = [...checks.values()].filter(Boolean).length;
  const failed = checks.size - passed;
  const failedTests = [...testCounts.values()].some(count => count.failed > 0);
  verified = verified && !unprovedCriteria && passed > 0 && failed === 0 && !failedTests;
  const reason = end.payload.reason;
  const outcome = reason === "cancelled" ? "cancel" : reason === "stop" && verified ? "success" : timeout ? "timeout" : reason !== "stop" || failed > 0 || failedTests ? "fail" : "unknown";
  const totalTests = (key: "passed" | "failed" | "skipped") => testCounts.size ? [...testCounts.values()].reduce((sum, count) => sum + count[key], 0) : null;
  return {
    taskId: correlation(start.turnId!), sessionId: correlation(end.sessionId),
    parentSessionId: created?.type === "session.created" && created.payload.parentSessionId ? correlation(created.payload.parentSessionId) : null,
    revision: end.seq, consent: true, startedAt: start.ts,
    elapsedMs: Math.max(0, Date.parse(end.ts) - Date.parse(start.ts)),
    outcome, retries, toolActions: tools, lessons, checksPassed: passed, checksFailed: failed,
    verified, models: [...usage.values()], testsPassed: totalTests("passed"), testsFailed: totalTests("failed"), testsSkipped: totalTests("skipped"),
  };
}
