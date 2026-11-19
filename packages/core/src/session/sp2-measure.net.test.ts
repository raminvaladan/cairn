/**
 * SP2's before/after measurement (the supervisor's brief: what the contract costs in tokens and time on a small task,
 * so the default can be judged). Skipped unless CAIRN_SP2_MEASURE=1; run with
 *   CAIRN_SP2_MEASURE=1 npx vitest run packages/core/src/session/sp2-measure.net.test.ts
 * It waits for mains power (BatteryStatus 2) before every run, as tests/e2e/repeat.mjs does, and records the CPU load.
 *
 * The task is small on purpose (the case the default must not burden): add expiry to a discount code in Ramin's
 * example project (node --test). "Without" is the same code with `contract: false` (no criteria tool, no gate, no
 * criteria run): the model writes the test and the code, and says done. "With" is SP2 as built: the model writes the
 * test, sets one criterion naming it, writes the code; Cairn runs the checks, then the criterion's test by name. The
 * scripted model does the same work either way, so the difference is what the contract itself costs. Runs alternate.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { KEY, calls, makeKit, resetCallIds, say } from "../__test__/kit.js";
import { REPO_ROOT, discountSample } from "../__test__/samples.js";
import { readBatteryStatus, sampleCpuPercent } from "../checks/machine.js";
import { estimateTokens } from "../context/tokens.js";
import { criteriaTool } from "./contract.js";
import { runSessionOp } from "./ops.js";

const ON = process.env["CAIRN_SP2_MEASURE"] === "1";
const RUNS = Number(process.env["CAIRN_SP2_MEASURE_RUNS"] ?? 3);
const fake = new FakeProvider({ script: {} });
beforeAll(() => (ON ? fake.start(7313) : undefined));
afterAll(() => (ON ? fake.stop() : undefined));

async function mains(): Promise<number | null | undefined> {
  for (;;) {
    const s = await readBatteryStatus();
    if (s === 2 || s === null) return s;
    console.log(`[sp2-measure] battery status ${s ?? "unread"}, not on mains: waiting 60 s`);
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

interface Run {
  contract: boolean;
  battery: number | null | undefined;
  cpuBefore: number;
  taskMs: number;
  requests: number;
  tokens: number;
  checkRuns: number;
  checkMs: number;
  verdict: string | undefined;
}

async function once(contract: boolean): Promise<Run> {
  resetCallIds();
  const s = discountSample();
  let tokens = 0;
  let requests = 0;
  const kit = await makeKit(fake, { realTools: true, shell: detectShell(), ...(contract ? {} : { limits: { contract: false } }), onRequest: (i) => ((tokens += i.estimatedTokens), requests++) });
  try {
    const op = (o: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, o);
    const found = op({ op: "checks", folder: s.dir });
    if (found.op !== "checks") throw new Error("wrong op");
    op({ op: "checks.confirm", folder: s.dir, checks: found.checks.detected });
    op({ op: "prefs.set", learning: false });
    const tests = s.tests.replace(/test\("a code is not applied twice"[\s\S]*$/, "");
    const write = (path: string, content: string) => calls({ name: "write_file", args: { path, content } });
    const turns = contract
      ? [write(s.testFile, tests), calls({ name: "criteria", args: { criteria: [{ text: "An expired code shows an error", test: { file: s.testFile, name: s.names[1] } }] } }), write(s.code, s.half), say("Done: an expired code now shows an error.")]
      : [write(s.testFile, tests), write(s.code, s.half), say("Done: an expired code now shows an error.")];
    fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: turns as never });
    const events: StoredEvent[] = [];
    const battery = await mains();
    const cpuBefore = await sampleCpuPercent(1000);
    const t = performance.now();
    const r = await kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [s.dir], mode: "bypass", text: "Make an expired discount code show an error" }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
    const taskMs = performance.now() - t;
    expect(r.outcome.status).toBe("done");
    const results = events.filter((e): e is Extract<StoredEvent, { type: "check.result" }> => e.type === "check.result");
    const card = events.filter((e) => e.type === "proof.card").at(-1)?.payload as { verdict?: string } | undefined;
    return { contract, battery, cpuBefore, taskMs: Math.round(taskMs), requests, tokens, checkRuns: results.length, checkMs: Math.round(results.reduce((n, x) => n + x.payload.durationMs, 0)), verdict: card?.verdict };
  } finally {
    kit.close();
    s.remove();
  }
}

describe.skipIf(!ON)("SP2: what the contract costs on a small task, measured", () => {
  it(`the same small task with and without the contract, ${RUNS} runs each, alternating`, async () => {
    const runs: Run[] = [];
    for (let i = 0; i < RUNS; i++) for (const contract of [false, true]) runs.push(await once(contract));
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const sum = (contract: boolean) => {
      const r = runs.filter((x) => x.contract === contract);
      return { runs: r.length, taskMsMedian: med(r.map((x) => x.taskMs)), taskMs: r.map((x) => x.taskMs), requests: r[0]!.requests, tokensMedian: med(r.map((x) => x.tokens)), checkRuns: r[0]!.checkRuns, checkMsMedian: med(r.map((x) => x.checkMs)), cpuBefore: r.map((x) => x.cpuBefore), verdicts: r.map((x) => x.verdict) };
    };
    // What every request carries once the tool exists (its name, description and schema as the model sees them).
    const toolTokens = estimateTokens(JSON.stringify({ name: criteriaTool.name, description: criteriaTool.description }));
    const out = { at: new Date().toISOString(), runs, without: sum(false), with: sum(true), toolDescriptionTokens: toolTokens };
    mkdirSync(join(REPO_ROOT, "artifacts", "sp2"), { recursive: true });
    writeFileSync(join(REPO_ROOT, "artifacts", "sp2", "measure.json"), `${JSON.stringify(out, null, 2)}\n`);
    console.log(`[sp2-measure] ${JSON.stringify({ without: out.without, with: out.with, toolDescriptionTokens: toolTokens })}`);
    expect(runs).toHaveLength(2 * RUNS);
    expect(runs.filter((r) => r.contract).every((r) => r.verdict === "done")).toBe(true);
  }, 3_600_000);
});
