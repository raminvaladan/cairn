/**
 * SP1's before/after measurement (the brief: the same task, the same fake, with and without: wall time and the tokens
 * given to the model). Skipped unless CAIRN_SP1_MEASURE=1; run with
 *   CAIRN_SP1_MEASURE=1 npx vitest run packages/core/src/session/sp1-measure.net.test.ts
 * It waits for mains power (BatteryStatus 2) before every run, as tests/e2e/repeat.mjs does, and records the CPU load.
 *
 * The task, on a real Vitest 5.1.0 project of 8 modules whose tests each take about 1.5 s (so the whole suite costs
 * real time): task 1 breaks module 1, a wrong fix fails again, the third edit fixes it (three verify rounds); task 2
 * changes module 1 and changes it back (one round). "Without" is the same code with `waitingSavers: false` (no affected
 * runs, no stop flag, no green skip, the end of the output as feedback); "with" is SP1 as built. Runs alternate.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { KEY, calls, makeKit, resetCallIds, say } from "../__test__/kit.js";
import { REPO_ROOT } from "../__test__/samples.js";
import { readBatteryStatus, sampleCpuPercent } from "../checks/machine.js";
import { runSessionOp } from "./ops.js";

const ON = process.env["CAIRN_SP1_MEASURE"] === "1";
const RUNS = Number(process.env["CAIRN_SP1_MEASURE_RUNS"] ?? 3);
const fake = new FakeProvider({ script: {} });
beforeAll(() => (ON ? fake.start(7313) : undefined));
afterAll(() => (ON ? fake.stop() : undefined));

const MODULES = Number(process.env["CAIRN_SP1_MEASURE_MODULES"] ?? 8);
function sample(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-sp1-measure-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "m", private: true, type: "module", scripts: { test: "vitest run" } }));
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  for (let i = 1; i <= MODULES; i++) {
    writeFileSync(join(dir, "src", `m${i}.ts`), `export function f${i}(n: number): number {\n  return n * ${i};\n}\n`);
    writeFileSync(
      join(dir, "src", `m${i}.test.ts`),
      `import { expect, it } from "vitest";\nimport { f${i} } from "./m${i}.js";\nconst wait = () => new Promise((r) => setTimeout(r, 500));\n` +
        `it("m${i} doubles", async () => { await wait(); expect(f${i}(2)).toBe(${2 * i}); });\n` +
        `it("m${i} keeps zero", async () => { await wait(); expect(f${i}(0)).toBe(0); });\n` +
        `it("m${i} negates", async () => { await wait(); expect(f${i}(-1)).toBe(${-i}); });\n`,
    );
  }
  spawnSync("git", ["init", "-q", dir], { windowsHide: true });
  const link = spawnSync("cmd.exe", ["/d", "/c", "mklink", "/J", join(dir, "node_modules"), join(REPO_ROOT, "node_modules")], { windowsHide: true, encoding: "utf8" });
  if (link.status !== 0) throw new Error(`could not link node_modules: ${link.stderr || link.stdout}`);
  return dir;
}
const remove = (dir: string) => {
  spawnSync("cmd.exe", ["/d", "/c", "rmdir", join(dir, "node_modules")], { windowsHide: true });
  rmSync(dir, { recursive: true, force: true });
};

async function mains(): Promise<number | null | undefined> {
  for (;;) {
    const s = await readBatteryStatus();
    if (s === 2 || s === null) return s;
    console.log(`[sp1-measure] battery status ${s ?? "unread"}, not on mains: waiting 60 s`);
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

interface Run {
  savers: boolean;
  battery: number | null | undefined;
  cpuBefore: number;
  task1Ms: number;
  task2Ms: number;
  checkMs: number;
  checkRuns: number;
  tokens: number;
  feedbackChars: number;
  /** Wall time from each check's start to its result (a re-run without the stop flag included). */
  checkWallMs: number;
  bailReruns: number;
  rounds: { scope: string | undefined; ok: boolean; ms: number; rerun: boolean; notRerun: boolean }[];
}

async function once(savers: boolean): Promise<Run> {
  resetCallIds();
  const dir = sample();
  let tokens = 0;
  const kit = await makeKit(fake, { realTools: true, shell: detectShell(), timing: true, ...(savers ? {} : { limits: { waitingSavers: false } }), onRequest: (i) => (tokens += i.estimatedTokens) });
  try {
    const op = (o: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, o);
    const found = op({ op: "checks", folder: dir });
    if (found.op !== "checks") throw new Error("wrong op");
    op({ op: "checks.confirm", folder: dir, checks: found.checks.detected });
    op({ op: "prefs.set", learning: false });
    const edit = (from: string, to: string) => calls({ name: "edit_file", args: { path: "src/m1.ts", old: from, new: to } });
    const load = (...turns: ReturnType<typeof say>[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: turns as never });
    const events: StoredEvent[] = [];
    const battery = await mains();
    const cpuBefore = await sampleCpuPercent(1000);
    load(edit("n * 1;", "n * 1 + 1;"), say("Done."), edit("n * 1 + 1;", "n + 0 * 1 - 0 + 1 - 1 + 1;"), say("Fixed."), edit("n + 0 * 1 - 0 + 1 - 1 + 1;", "n * 1;"), say("Fixed for real."));
    const t1 = performance.now();
    const r1 = await kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [dir], mode: "bypass", text: "Make f1 add one" }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
    const task1Ms = performance.now() - t1;
    expect(r1.outcome.status).toBe("done");
    load(edit("n * 1;", "n * 1 * 1;"), edit("n * 1 * 1;", "n * 1;"), say("Same as before."));
    const t2 = performance.now();
    const r2 = await kit.agent.run({ action: "start", title: "t2", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [dir], mode: "bypass", text: "Try a no-op and undo it" }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
    const task2Ms = performance.now() - t2;
    expect(r2.outcome.status).toBe("done");
    const results = events.filter((e): e is Extract<StoredEvent, { type: "check.result" }> => e.type === "check.result");
    const feedback = events.filter((e) => e.type === "message.user" && e.payload.source === "checks").map((e) => (e.payload as { text: string }).text);
    const started = new Map(events.filter((e): e is Extract<StoredEvent, { type: "check.started" }> => e.type === "check.started").map((e) => [e.payload.checkId, e]));
    const rounds = results.map((r) => {
      const s = started.get(r.payload.checkId)!;
      return { scope: s.payload.scope, ok: r.payload.ok, ms: Date.parse(r.ts) - Date.parse(s.ts), rerun: !!r.payload.bailRerun, notRerun: !!r.payload.notRerun };
    });
    return { rounds, checkWallMs: rounds.reduce((n, r) => n + r.ms, 0), bailReruns: rounds.filter((r) => r.rerun).length, savers, battery, cpuBefore, task1Ms: Math.round(task1Ms), task2Ms: Math.round(task2Ms), checkMs: results.reduce((n, r) => n + r.payload.durationMs, 0), checkRuns: results.filter((r) => !r.payload.notRerun).length, tokens, feedbackChars: feedback.reduce((n, t) => n + t.length, 0) };
  } finally {
    kit.close();
    remove(dir);
  }
}

describe.skipIf(!ON)("SP1: the waiting saved, measured", () => {
  it(`the same task with and without SP1, ${RUNS} runs each, alternating`, async () => {
    const runs: Run[] = [];
    for (let i = 0; i < RUNS; i++) for (const savers of [false, true]) runs.push(await once(savers));
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const sum = (savers: boolean) => {
      const r = runs.filter((x) => x.savers === savers);
      return { runs: r.length, task1MsMedian: med(r.map((x) => x.task1Ms)), task2MsMedian: med(r.map((x) => x.task2Ms)), checkMsMedian: med(r.map((x) => x.checkMs)), checkWallMsMedian: med(r.map((x) => x.checkWallMs)), totalMsMedian: med(r.map((x) => x.task1Ms + x.task2Ms)), bailReruns: r.reduce((n, x) => n + x.bailReruns, 0), cpuBefore: r.map((x) => x.cpuBefore), checkRuns: r[0]!.checkRuns, tokensMedian: med(r.map((x) => x.tokens)), feedbackChars: med(r.map((x) => x.feedbackChars)) };
    };
    const out = { at: new Date().toISOString(), modules: MODULES, runs, without: sum(false), with: sum(true) };
    mkdirSync(join(REPO_ROOT, "artifacts", "sp1"), { recursive: true });
    writeFileSync(join(REPO_ROOT, "artifacts", "sp1", `measure-${MODULES}.json`), `${JSON.stringify(out, null, 2)}\n`);
    console.log(`[sp1-measure] ${JSON.stringify({ modules: MODULES, without: out.without, with: out.with })}`);
    // The measurement reports; it does not assert the answer. Only that every run ran, and that with SP1 the task that
    // changed nothing ran no check.
    expect(runs).toHaveLength(2 * RUNS);
    expect(runs.filter((r) => r.savers).every((r) => r.rounds.at(-1)!.notRerun)).toBe(true);
  }, 3_600_000);
});
