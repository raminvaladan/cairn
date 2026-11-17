/**
 * L1: Cairn driven by real models (`pnpm test:live`). Never part of `pnpm test` or `pnpm test:e2e` (its files end in
 * `.live.ts`, which neither suite includes). It needs the network and a key in the environment, and real models are not
 * deterministic, so nothing in the default suites depends on it.
 *
 * Every task runs through the real loop, the real tools and the real permission engine (Bypass, so commands run
 * headless; the guard on destructive commands still asks, and a question stops the run), on a made-up project
 * (`projects.ts`), and is judged by a check that RAN after the session (a test, a file compared with a value code
 * computed), never by the model's words.
 *
 * Money: FREE MODELS ONLY. Before a model is used, the provider's own model list must show it with every price at 0;
 * every recorded request must cost 0 (`usage.cost`); a request that costs more stops the whole suite at once. The key's
 * spend (`GET /key`) is read at the start and at the end and must not have moved.
 *
 * Environment: NUMES_API_KEY (required; never written anywhere); CAIRN_LIVE_MODELS (comma-separated, default the three
 * free models of 2026-11-17); CAIRN_LIVE_RUNS (default 3); CAIRN_LIVE_TASKS (letters a–g, default all);
 * CAIRN_LIVE_OUT (results folder, default artifacts/l1/live/<time>); CAIRN_LIVE_TRACES (each session's event log,
 * default a temporary folder, outside the repository).
 */
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { SettingsService } from "@cairn/db";
import { createLogger } from "@cairn/logging";
import { DEFAULT_NETWORK } from "@cairn/providers";
import { detectShell } from "../../packages/tools/src/index.js";
import { makeKit, type Kit } from "../../packages/core/src/__test__/kit.js";
import { Connectivity } from "../../packages/core/src/connectivity.js";
import { runSessionOp } from "../../packages/core/src/session/ops.js";
import { addFunction, bigFile, fixFailingTest, runAndRead, twoSessions, verifyRoundTrip, whereDefined, type Judged, type Project } from "./projects.js";

const KEY = process.env["NUMES_API_KEY"] ?? "";
const BASE = process.env["CAIRN_LIVE_BASE_URL"] ?? "https://api.numes.ai/api/v1";
const MODELS = (process.env["CAIRN_LIVE_MODELS"] ?? "deepseek/deepseek-v4.1-flash:free,moonshotai/kimi-k3.1-pro:free,z-ai/glm-5.3:free").split(",").map((s) => s.trim()).filter(Boolean);
const RUNS = Math.max(1, Number(process.env["CAIRN_LIVE_RUNS"] ?? 3));
const TASKS = (process.env["CAIRN_LIVE_TASKS"] ?? "abcdefg").split("");
const ROOT = resolve(import.meta.dirname, "..", "..");
const STAMP = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const OUT = process.env["CAIRN_LIVE_OUT"] ?? join(ROOT, "artifacts", "l1", "live", STAMP);
const TRACES = process.env["CAIRN_LIVE_TRACES"] ?? join(tmpdir(), "cairn-live-traces", STAMP);
/** One session's wall-clock ceiling: past it, the session is stopped and the run counts as failed ("time"). */
const SESSION_MS = Number(process.env["CAIRN_LIVE_SESSION_MS"] ?? 25 * 60_000);

const TASK_NAMES: Record<string, string> = {
  a: "a where defined",
  b: "b fix a failing test",
  c: "c add a function + test",
  d: "d run a command, read it",
  e: "e verify loop goes round",
  f: "f 600-line file",
  g: "g second session (M1+M2)",
};

interface RunRecord {
  model: string;
  task: string;
  run: number;
  passed: boolean;
  why: string;
  status: string;
  reason: string;
  ms: number;
  steps: number;
  tokensIn: number;
  tokensOut: number;
  reasoningTokens?: number;
  cost: number;
  unpriced: number;
  waits: string[];
  verify: string[];
  /** What the model's own trace says, when it failed: the last error, failed tools, the last words. */
  trace?: string;
  extra?: Record<string, unknown>;
}

const results: RunRecord[] = [];
let stopAll: string | undefined;
let keyBefore: { usage: number } | undefined;
const freeModels: string[] = [];
const refusedModels: string[] = [];

const log = createLogger({ name: "live", src: "core", echo: () => {} });
const mask = (s: string): string => (KEY ? s.split(KEY).join("sk-num…") : s).replace(/sk-num[A-Za-z0-9_-]+/g, "sk-num…");

async function api(path: string): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
  return (await res.json()) as unknown;
}
async function keyUsage(): Promise<{ usage: number; limit: unknown }> {
  const j = (await api("/key")) as { data?: { usage?: number; limit?: unknown } };
  return { usage: Number(j.data?.usage ?? NaN), limit: j.data?.limit ?? null };
}

/**
 * The provider's own list must show the model, with every price 0; a name with "uncensored" or "abliterated" is never
 * used. Asked again before every task: on 2026-11-17 the provider repriced the plain ids within the hour (the free
 * offers moved to `:free` ids), and only this check stopped the first run before any request was sent.
 */
async function isFree(model: string): Promise<boolean> {
  const j = (await api("/models")) as { data?: { id: string; pricing?: Record<string, string> }[] };
  const row = j.data?.find((r) => r.id === model);
  return row !== undefined && !/uncensored|abliterated/i.test(model) && Object.values(row.pricing ?? { x: "1" }).every((v) => Number(v) === 0);
}
async function confirmFree(): Promise<void> {
  for (const m of MODELS) ((await isFree(m)) ? freeModels : refusedModels).push(m);
}
const say = (line: string): void => void process.stderr.write(`${mask(line)}\n`);

function summary(events: readonly StoredEvent[]): Pick<RunRecord, "steps" | "tokensIn" | "tokensOut" | "cost" | "unpriced" | "waits" | "verify"> {
  const usage = events.filter((e): e is Extract<StoredEvent, { type: "usage.recorded" }> => e.type === "usage.recorded").map((e) => e.payload);
  return {
    steps: events.filter((e) => e.type === "message.model.completed").length,
    tokensIn: usage.reduce((s, u) => s + u.tokensIn, 0),
    tokensOut: usage.reduce((s, u) => s + u.tokensOut, 0),
    cost: usage.reduce((s, u) => s + u.cost, 0),
    unpriced: usage.filter((u) => u.currency !== "USD").length,
    waits: events.filter((e): e is Extract<StoredEvent, { type: "connection.waiting" }> => e.type === "connection.waiting").map((e) => `${e.payload.reason}:${e.payload.failure?.status ?? e.payload.failure?.kind ?? ""}`),
    verify: events.filter((e): e is Extract<StoredEvent, { type: "verify.ended" }> => e.type === "verify.ended").map((e) => e.payload.outcome),
  };
}

/** The model's own trace, short: the last error's words, the tools that failed, the last words. */
function traceOf(events: readonly StoredEvent[], lastText: string | undefined, detail: string | undefined): string {
  const parts: string[] = [];
  const err = events.filter((e) => e.type === "error").at(-1) as Extract<StoredEvent, { type: "error" }> | undefined;
  if (err) parts.push(`error: ${err.payload.message.slice(0, 220)}`);
  if (detail) parts.push(`stop: ${detail.slice(0, 220)}`);
  const calls = new Map<string, { tool: string; input: string }>();
  for (const e of events) if (e.type === "tool.call.requested") calls.set(e.payload.callId, { tool: e.payload.tool, input: JSON.stringify(e.payload.input).slice(0, 120) });
  const failed = events.filter((e): e is Extract<StoredEvent, { type: "tool.result" }> => e.type === "tool.result" && !e.payload.ok).slice(-3);
  for (const f of failed) {
    const c = calls.get(f.payload.callId);
    parts.push(`tool ${c?.tool ?? "?"} ${c?.input ?? ""} failed${f.payload.code ? ` (${f.payload.code})` : ""}: ${f.payload.output.replace(/\s+/g, " ").slice(0, 200)}`);
  }
  if (lastText) parts.push(`last words: ${lastText.replace(/\s+/g, " ").slice(0, 200)}`);
  return mask(parts.join(" | "));
}

function guardCost(events: readonly StoredEvent[], where: string): void {
  for (const e of events) if (e.type === "usage.recorded" && e.payload.cost > 0) stopAll = `${where}: a request cost ${e.payload.cost} ${e.payload.currency}`;
}

async function liveKit(model: string): Promise<Kit> {
  const kit = await makeKit(null, {
    live: { baseUrl: BASE, apiKey: KEY, label: "numes.ai", modelKeys: [model], timeouts: DEFAULT_NETWORK.timeouts, maxAttempts: DEFAULT_NETWORK.maxAttempts },
    realTools: true,
    shell: detectShell(),
    memory: true,
    knowing: true,
    connectivity: new Connectivity({ log }),
  });
  // Learning mode asks the model for more words after the card: off, so the run is the task alone.
  new SettingsService(kit.opened.db).set("learning.mode", false);
  return kit;
}

function confirmChecks(kit: Kit, folder: string): void {
  const found = runSessionOp(kit.opened, kit.agent, { op: "checks", folder });
  if (found.op !== "checks") throw new Error("checks: wrong op");
  runSessionOp(kit.opened, kit.agent, { op: "checks.confirm", folder, checks: found.checks.detected });
}

async function session(kit: Kit, model: string, folder: string, text: string, tracePath: string): Promise<{ events: StoredEvent[]; status: string; reason: string; detail?: string; lastText?: string; ms: number }> {
  const events: StoredEvent[] = [];
  const t0 = Date.now();
  let sessionId: string | undefined;
  const timer = setTimeout(() => {
    if (sessionId) kit.agent.cancel(sessionId);
  }, SESSION_MS);
  const watch = setInterval(() => {
    guardCost(events, model);
    if (stopAll && sessionId) kit.agent.cancel(sessionId);
  }, 1_000);
  try {
    const r = await kit.agent.run(
      { action: "start", title: "Live task", model: { accountId: kit.accountId, modelKey: model }, folders: [folder], mode: "bypass", text },
      {
        onQuestion: "stop",
        onEvent: (e) => {
          sessionId ??= e.sessionId;
          events.push(e);
          appendFileSync(tracePath, `${mask(JSON.stringify(e))}\n`);
        },
      },
    );
    return { events, status: r.outcome.status, reason: Date.now() - t0 >= SESSION_MS ? "time" : r.outcome.reason, ...(r.outcome.detail ? { detail: r.outcome.detail } : {}), ...(r.outcome.lastText ? { lastText: r.outcome.lastText } : {}), ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    guardCost(events, model);
  }
}

const SINGLE: Record<string, () => Project> = { a: whereDefined, b: fixFailingTest, c: addFunction, d: runAndRead, e: verifyRoundTrip, f: bigFile };

async function runTask(model: string, task: string, run: number): Promise<RunRecord> {
  const base = { model, task: TASK_NAMES[task] ?? task, run };
  const tracePath = join(TRACES, `${model.replace(/[/:]/g, "_")}-${task}-${run}.jsonl`);
  const kit = await liveKit(model);
  try {
    if (task === "g") {
      const p = twoSessions();
      try {
        confirmChecks(kit, p.dir);
        const s1 = await session(kit, model, p.dir, p.first, tracePath);
        const j1 = p.judgeFirst();
        const s2 = await session(kit, model, p.dir, p.second, tracePath);
        const j2 = p.judgeSecond();
        const known = s2.events.find((e): e is Extract<StoredEvent, { type: "project.known" }> => e.type === "project.known");
        const recalled = s2.events.filter((e): e is Extract<StoredEvent, { type: "memory.recalled" }> => e.type === "memory.recalled").flatMap((e) => e.payload.items);
        const filed = s1.events.filter((e): e is Extract<StoredEvent, { type: "memory.filed" }> => e.type === "memory.filed").flatMap((e) => e.payload.filed);
        const both = [...s1.events, ...s2.events];
        const m1 = recalled.length > 0;
        const m2 = known !== undefined && known.payload.map.length > 0;
        const judged: Judged = !j1.passed
          ? { passed: false, why: `first session: ${j1.why}` }
          : !j2.passed
            ? { passed: false, why: `second session: ${j2.why}` }
            : !m2
              ? { passed: false, why: "no project map (M2) in the second session" }
              : !m1
                ? { passed: false, why: `no memory recalled (M1) in the second session (${filed.length} filed by the first)` }
                : { passed: true, why: `${j2.why}; map ${known!.payload.chars} chars, ${recalled.length} memories recalled` };
        return {
          ...base,
          ...summary(both),
          passed: judged.passed,
          why: judged.why,
          status: `${s1.status}+${s2.status}`,
          reason: `${s1.reason}+${s2.reason}`,
          ms: s1.ms + s2.ms,
          ...(judged.passed ? {} : { trace: traceOf(both, s2.lastText ?? s1.lastText, s2.detail ?? s1.detail) }),
          extra: { filed: filed.length, recalled: recalled.length, mapChars: known?.payload.chars ?? 0 },
        };
      } finally {
        p.remove();
      }
    }
    const p = SINGLE[task]!();
    try {
      confirmChecks(kit, p.dir);
      const s = await session(kit, model, p.dir, p.task, tracePath);
      let judged = p.judge();
      const sum = summary(s.events);
      // (e) is about the loop: it passes only when the check failed first, was fed back, and passed in the end.
      if (task === "e" && judged.passed && !sum.verify.includes("fed_back")) judged = { passed: false, why: "passed, but the verify loop did not go round (the first attempt already passed the checks)" };
      if (task === "e" && judged.passed) judged = { passed: true, why: `${judged.why}; rounds ${sum.verify.join(" → ")}` };
      return {
        ...base,
        ...sum,
        passed: judged.passed,
        why: judged.why,
        status: s.status,
        reason: s.reason,
        ms: s.ms,
        ...(judged.passed ? {} : { trace: traceOf(s.events, s.lastText, s.detail) }),
      };
    } finally {
      p.remove();
    }
  } finally {
    kit.close();
  }
}

function table(): string {
  const models = [...new Set(results.map((r) => r.model))];
  const tasks = TASKS.map((t) => TASK_NAMES[t] ?? t);
  const cell = (m: string, t: string): string => {
    const rs = results.filter((r) => r.model === m && r.task === t);
    if (rs.length === 0) return "–";
    const ok = rs.filter((r) => r.passed);
    const med = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : 0);
    return `${ok.length}/${rs.length} · ${Math.round(med(rs.map((r) => r.ms)) / 1000)} s · ${med(rs.map((r) => r.steps))} steps · ${Math.round(med(rs.map((r) => r.tokensIn + r.tokensOut)) / 1000)}k tok`;
  };
  const lines = [`| Task | ${models.join(" | ")} |`, `|---|${models.map(() => "---").join("|")}|`, ...tasks.map((t) => `| ${t} | ${models.map((m) => cell(m, t)).join(" | ")} |`)];
  const totals = models.map((m) => {
    const rs = results.filter((r) => r.model === m);
    return `${rs.filter((r) => r.passed).length}/${rs.length}`;
  });
  lines.push(`| **all** | ${totals.join(" | ")} |`);
  const fails = results.filter((r) => !r.passed).map((r) => `- ${r.model} · ${r.task} · run ${r.run}: ${r.why} (${r.status}/${r.reason}). ${r.trace ?? ""}`);
  return `${lines.join("\n")}\n\nCells: runs passed / runs, then medians of wall time, model steps and tokens (in + out).\n\nFailures, with the model's own trace:\n\n${fails.join("\n") || "- none"}\n`;
}

const skip = KEY === "";
if (skip) say("pnpm test:live: skipped, there is no NUMES_API_KEY in the environment (the live suite needs a key and the network).");

describe.skipIf(skip)("L1 live: real models through the real loop", () => {
  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    mkdirSync(TRACES, { recursive: true });
    keyBefore = await keyUsage();
    await confirmFree();
    say(`live: models free and used: ${freeModels.join(", ") || "none"}; refused (not free or not listed): ${refusedModels.join(", ") || "none"}; key usage before: ${keyBefore.usage}`);
  }, 120_000);

  afterAll(async () => {
    const after = await keyUsage().catch(() => undefined);
    const report = { stamp: STAMP, base: BASE, runs: RUNS, tasks: TASKS, freeModels, refusedModels, keyUsageBefore: keyBefore?.usage, keyUsageAfter: after?.usage, stopAll: stopAll ?? null, results };
    writeFileSync(join(OUT, "results.json"), `${mask(JSON.stringify(report, null, 2))}\n`);
    writeFileSync(join(OUT, "table.md"), mask(`# L1 live run ${STAMP}\n\nKey usage before ${keyBefore?.usage}, after ${after?.usage}.\n\n${table()}`));
    say(table());
    say(`live: results in ${OUT}; traces in ${TRACES}; key usage after: ${after?.usage}`);
  }, 120_000);

  it.concurrent.each(MODELS)("%s: every task, every run, judged by a check that ran", async (model) => {
    if (!freeModels.includes(model)) {
      say(`live: ${model} skipped: not free in the provider's list right now`);
      return;
    }
    for (let run = 1; run <= RUNS; run++) {
      for (const task of TASKS) {
        if (stopAll) throw new Error(`stopped: ${stopAll}`);
        if (!(await isFree(model).catch(() => false))) {
          say(`live: ${model} is no longer free (or the list did not answer): its remaining runs are not sent`);
          refusedModels.push(model);
          return;
        }
        const rec = await runTask(model, task, run).catch((e: unknown) => ({ model, task: TASK_NAMES[task] ?? task, run, passed: false, why: `harness: ${mask(e instanceof Error ? e.message : String(e)).slice(0, 300)}`, status: "harness", reason: "harness", ms: 0, steps: 0, tokensIn: 0, tokensOut: 0, cost: 0, unpriced: 0, waits: [], verify: [] }) satisfies RunRecord);
        results.push(rec);
        say((`live: ${model} · ${rec.task} · run ${run}: ${rec.passed ? "PASS" : "FAIL"} (${rec.why}) ${Math.round(rec.ms / 1000)} s, ${rec.steps} steps, ${rec.tokensIn}+${rec.tokensOut} tok, cost ${rec.cost}${rec.waits.length ? `, waits ${rec.waits.join(",")}` : ""}${rec.verify.length ? `, verify ${rec.verify.join(",")}` : ""}`));
        writeFileSync(join(OUT, "results.partial.json"), `${mask(JSON.stringify(results, null, 2))}\n`);
      }
    }
    expect(stopAll).toBeUndefined();
  });

  it("spent nothing: no request cost more than 0, and the key's usage did not move", async () => {
    // Runs after the models' runs (vitest runs a file's non-concurrent tests after the concurrent ones it awaited).
    const after = await keyUsage();
    expect(stopAll).toBeUndefined();
    expect(results.every((r) => r.cost === 0)).toBe(true);
    expect(after.usage).toBe(keyBefore?.usage);
  }, 120_000);
});
