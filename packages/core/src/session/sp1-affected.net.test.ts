/**
 * SP1 item 21.2 (and item 16) on the real loop and real Vitest 5.1.0 checks, with the scripted fake provider: each
 * verify round runs only the test files the task's changed files can reach (Cairn's import scan, the project's own
 * script with them as file filters), the whole suite runs once
 * before "done", and the proof card says which was which.
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EventPayload, StoredEvent } from "@cairn/protocol";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { KEY, calls, contract, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";
import { tsLibrary, type Sample } from "../__test__/samples.js";
import { runSessionOp } from "./ops.js";

const fake = new FakeProvider({ script: {} });
let sample: Sample;
let kit: Kit;

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(async () => {
  resetCallIds();
  sample = tsLibrary();
  // A git repository: the affected tests are found through git's list of the project's files (D-SP1-05).
  spawnSync("git", ["init", "-q", sample.dir], { windowsHide: true });
  writeFileSync(join(sample.dir, ".gitignore"), "node_modules/\n");
  // A second module with its own tests, which no change in this task reaches.
  writeFileSync(join(sample.dir, "src", "money.ts"), "export function cents(n: number): number {\n  return Math.round(n * 100);\n}\n");
  writeFileSync(join(sample.dir, "src", "money.test.ts"), 'import { expect, it } from "vitest";\nimport { cents } from "./money.js";\n\nit("money rounds to cents", () => expect(cents(1.234)).toBe(123));\nit("money keeps whole units", () => expect(cents(2)).toBe(200));\n');
  kit = await makeKit(fake, { realTools: true, shell: detectShell() });
});
afterEach(() => {
  kit.close();
  sample.remove();
});

const op = (o: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, o);
const load = (...turns: ReturnType<typeof say>[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: turns as never });

describe("SP1 item 21.2: the affected tests in each round, the whole suite once at the end", () => {
  it("runs only the test files that import the changed file in the rounds, the whole suite once before done, and the card says so", async () => {
    const found = op({ op: "checks", folder: sample.dir });
    if (found.op !== "checks") throw new Error("wrong op");
    op({ op: "checks.confirm", folder: sample.dir, checks: found.checks.detected.filter((c) => c.kind === "test") });
    op({ op: "prefs.set", learning: false });
    load(contract(), calls({ name: "edit_file", args: { path: sample.file, old: sample.good, new: sample.broken } }), say("Done."), calls({ name: "edit_file", args: { path: sample.file, old: sample.broken, new: sample.fixed } }), say("Fixed."));
    const events: StoredEvent[] = [];
    const run = await kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode: "bypass", text: "Use underscores in slugs" }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
    expect(run.outcome.status).toBe("done");
    const started = events.filter((e): e is Extract<StoredEvent, { type: "check.started" }> => e.type === "check.started");
    const results = events.filter((e): e is Extract<StoredEvent, { type: "check.result" }> => e.type === "check.result");
    // Round 1 (affected, failed), round 2 (affected, passed), then the whole suite once.
    expect(started.map((s) => [s.payload.round, s.payload.scope, s.payload.affectedFiles])).toEqual([
      [1, "affected", 1],
      [2, "affected", 1],
      [2, "final", undefined],
    ]);
    // Cairn found the one test file that imports slug.ts (not money.test.ts) and ran the project's own script on it.
    expect(started[0]!.payload.ran).toBe('npm run test -- "src/slug.test.ts" --bail=1');
    expect(results.map((r) => r.payload.ok)).toEqual([false, true, true]);
    // The affected runs did not run the money tests; the whole suite did, without the stop flag (whole counts).
    expect(results[1]!.payload.tail).not.toContain("money");
    expect(results[1]!.payload.counts).toEqual({ passed: 4, failed: 0, skipped: 0 });
    expect(results[2]!.payload.counts).toEqual({ passed: 6, failed: 0, skipped: 0 });
    expect(started[2]!.payload.bail).toBeUndefined();
    const card = events.filter((e) => e.type === "proof.card").at(-1)!.payload as EventPayload<"proof.card">;
    expect(card.verdict).toBe("done");
    expect(card.testScope).toEqual({ affectedRuns: 2, affectedFiles: 1, wholeRuns: 1, wholeAtEnd: true });
    expect(card.checks.find((c) => c.kind === "test")!.result).toEqual({ ok: true, passed: 6, failed: 0, skipped: 0 });
  }, 240_000);
});
