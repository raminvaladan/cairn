/**
 * P8's proof (brief §12): on three sample projects — a TypeScript library, a Next.js app and a plain Node script — a
 * scripted task that breaks a test is caught by the verify loop, fed back, fixed by the scripted model, and ends in a
 * proof card whose every line is true. "True" is checked against the checks themselves: after the run each confirmed
 * command is run again by hand on the final files, and its real exit code must equal the card's; the counts must equal
 * what the sample's suite really holds (all its tests, none failing). The TypeScript library also runs the case where
 * the fix never comes, against the real broken files.
 *
 * Offline: see `__test__/samples.ts` (the Next.js app is installed from this machine's pnpm store with --offline).
 */
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EventPayload, StoredEvent } from "@cairn/protocol";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { KEY, allValid, calls, contract, makeKit, resetCallIds, say } from "../__test__/kit.js";
import { nextApp, nodeScript, tsLibrary, type Sample } from "../__test__/samples.js";
import { parseCounts } from "../checks/counts.js";
import { checkEnvironment } from "../checks/run.js";
import { runSessionOp } from "./ops.js";

const fake = new FakeProvider({ script: {} });
beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());

type Card = EventPayload<"proof.card">;

/** Run a check's command by hand, the way a person would, with the same environment Cairn gives checks. */
function byHand(command: string, cwd: string): { exitCode: number; output: string } {
  const r = spawnSync(command, { cwd, shell: true, windowsHide: true, encoding: "utf8", env: checkEnvironment(), timeout: 600_000 });
  return { exitCode: r.status ?? -1, output: `${r.stdout}${r.stderr}` };
}

async function proveOn(sample: Sample, o: { neverFixed?: boolean } = {}) {
  resetCallIds();
  const kit = await makeKit(fake, { realTools: true, shell: detectShell() });
  try {
    const op = (x: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, x);
    const found = op({ op: "checks", folder: sample.dir });
    if (found.op !== "checks") throw new Error("wrong op");
    expect(found.checks.detected.map((c) => ({ kind: c.kind, command: c.command }))).toEqual(sample.expected);
    op({ op: "checks.confirm", folder: sample.dir, checks: found.checks.detected });
    const edit = (from: string, to: string) => calls({ name: "edit_file", args: { path: sample.file, old: from, new: to } });
    const turns = o.neverFixed
      ? [contract(), edit(sample.good, sample.broken), say("Done."), say("I could not find the cause.")]
      : [contract(), edit(sample.good, sample.broken), say("Done: tidied."), edit(sample.broken, sample.fixed), say("Fixed.")];
    fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns });
    const events: StoredEvent[] = [];
    const run = await kit.agent.run(
      { action: "start", title: sample.kind, model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode: "bypass", text: "Tidy up the code" },
      { onQuestion: "stop", onEvent: (e) => events.push(e) },
    );
    expect(allValid(events)).toBe(true);
    const card = events.filter((e) => e.type === "proof.card").at(-1)!.payload as Card;
    const results = events.filter((e): e is Extract<StoredEvent, { type: "check.result" }> => e.type === "check.result");
    return { run, events, card, results };
  } finally {
    kit.close();
  }
}

/** Every line of the card equals the same command run again by hand on the final files. */
function cardMatchesReality(card: Card, sample: Sample): void {
  for (const line of card.checks) {
    expect(line.result).not.toBe("not_run");
    const real = byHand(line.command!, sample.dir);
    expect({ kind: line.kind, exitCode: line.exitCode }).toEqual({ kind: line.kind, exitCode: real.exitCode });
    if (typeof line.result === "object") {
      expect(line.result.ok).toBe(real.exitCode === 0);
      const counts = parseCounts(line.kind, real.output, real.exitCode);
      expect({ passed: line.result.passed, failed: line.result.failed, skipped: line.result.skipped }).toEqual({ passed: counts.passed, failed: counts.failed, skipped: counts.skipped });
    }
  }
}

describe("P8 proof on three sample projects", () => {
  it("plain Node script: broken test caught, fed back, fixed; the card is true", async () => {
    const s = nodeScript();
    try {
      const { run, card, results } = await proveOn(s);
      expect(run.outcome.status).toBe("done");
      expect(results.map((r) => r.payload.ok)).toEqual([false, true]);
      expect(results[0]!.payload.counts).toEqual({ passed: s.tests - s.breaks, failed: s.breaks, skipped: 0 });
      expect(card.verdict).toBe("done");
      expect(card.checks.map((l) => l.result)).toEqual([{ ok: true, passed: s.tests, failed: 0, skipped: 0 }]);
      cardMatchesReality(card, s);
    } finally {
      s.remove();
    }
  }, 120_000);

  it("TypeScript library: typecheck and Vitest; broken test caught, fed back, fixed; the card is true", async () => {
    const s = tsLibrary();
    try {
      const { run, card, results, events } = await proveOn(s);
      expect(run.outcome.status).toBe("done");
      // Round 1: typecheck passes, the tests fail (stopped at the first failure, SP1); round 2: both pass. This sample
      // is not a git repository, so Cairn cannot tell which tests a change reaches: each round runs the whole suite and
      // says why (SP1, D-SP1-05), and no whole run is owed at the end.
      expect(results.map((r) => r.payload.ok)).toEqual([true, false, true, true]);
      const started = events.filter((e): e is Extract<StoredEvent, { type: "check.started" }> => e.type === "check.started");
      expect(started.map((e) => [e.payload.kind, e.payload.scope ?? null])).toEqual([["typecheck", null], ["test", "whole"], ["typecheck", null], ["test", "whole"]]);
      expect(started[1]!.payload.scopeWhy).toContain("not a git repository");
      expect(results[1]!.payload.stoppedEarly).toBe("--bail=1");
      expect(results[1]!.payload.counts.failed).toBeGreaterThanOrEqual(1);
      expect(results[3]!.payload.counts).toEqual({ passed: s.tests, failed: 0, skipped: 0 });
      expect(card.verdict).toBe("done");
      expect(card.checks.map((l) => [l.kind, l.result])).toEqual([
        ["typecheck", { ok: true, passed: 0, failed: 0, skipped: 0 }],
        ["test", { ok: true, passed: s.tests, failed: 0, skipped: 0 }],
      ]);
      expect(card.checks[0]!.unit).toBe("errors");
      cardMatchesReality(card, s);
    } finally {
      s.remove();
    }
  }, 180_000);

  it("TypeScript library, the fix never comes: the loop stops and the card says failed, matching the real broken files", async () => {
    const s = tsLibrary();
    try {
      const { run, card } = await proveOn(s, { neverFixed: true });
      expect(run.outcome.status).toBe("failed");
      expect(card.verdict).toBe("failed");
      const test = card.checks.find((l) => l.kind === "test")!;
      expect(test.result).toEqual({ ok: false, passed: s.tests - s.breaks, failed: s.breaks, skipped: 0 });
      cardMatchesReality(card, s);
    } finally {
      s.remove();
    }
  }, 180_000);

  it("Next.js app (installed offline from the pnpm store): broken test caught, fed back, fixed; the build ran; the card is true", async () => {
    const s = nextApp();
    try {
      const { run, card, results } = await proveOn(s);
      expect(run.outcome.status).toBe("done");
      // Round 1: the test fails and the build passes (a wrong price still compiles); round 2: both pass.
      expect(results.map((r) => r.payload.ok)).toEqual([false, true, true, true]);
      expect(card.verdict).toBe("done");
      expect(card.build).toEqual({ ok: true });
      expect(card.checks.map((l) => l.kind)).toEqual(["test", "build"]);
      expect(card.checks[0]!.result).toEqual({ ok: true, passed: s.tests, failed: 0, skipped: 0 });
      cardMatchesReality(card, s);
    } finally {
      s.remove();
    }
  }, 420_000);
});
