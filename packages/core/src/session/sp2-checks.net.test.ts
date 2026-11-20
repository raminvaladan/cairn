/**
 * SP2, Ramin's answers to SP1's questions 2 and 3, on the real loop and real `node --test` checks with the scripted fake:
 * "Run the checks now" runs every check whole on the files as they are, whatever a green record says, and the card then
 * shows that run; a check the person marked timing-sensitive is held while the machine guard warns, Cairn asks once
 * (wait for mains and a quiet machine, or run it now), nothing is skipped; the warning is shown only on marked checks,
 * in plain words; a machine with no battery never gets a power warning.
 *
 * Every reading the guard takes (battery, CPU, free memory) comes from the stand-ins below, never from the machine the
 * proof runs on: a laptop with under 1 GiB free once made these proofs see a warning of its own (SP2, supervisor's gate).
 */
import { spawnSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EventPayload, StoredEvent } from "@cairn/protocol";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { KEY, calls, contract, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";
import { nodeScript, type Sample } from "../__test__/samples.js";
import { MachineGuard } from "../checks/machine.js";
import { runSessionOp } from "./ops.js";

const fake = new FakeProvider({ script: {} });
let sample: Sample;
let kit: Kit;
/** The battery the guard reads, changeable mid-test; no caching, so a held check sees the change at its next look. */
let battery: number | null = 2;
const MiB = 1048576;
/** Plenty free (8,000 MiB of 16,000), or little (500 MiB of 16,000): under the guard's 1,024 MiB line. */
const PLENTY = { free: 8_000 * MiB, total: 16_000 * MiB };
const LITTLE = { free: 500 * MiB, total: 16_000 * MiB };
let mem = PLENTY;
const guard = () => new MachineGuard({ battery: () => Promise.resolve(battery), cpu: () => Promise.resolve(12), mem: () => mem }, 0);
/** Runs started by a test: each is ended before the kit's database closes, so none outlives it (a held one would). */
const runs: { promise: Promise<unknown>; events: StoredEvent[]; sessionId?: string }[] = [];

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(async () => {
  resetCallIds();
  battery = 2;
  mem = PLENTY;
  runs.length = 0;
  sample = nodeScript();
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), timing: true, machine: guard(), limits: { holdPollMs: 40 } });
});
afterEach(async () => {
  for (const r of runs) {
    const id = r.sessionId ?? r.events[0]?.sessionId;
    if (id !== undefined) kit.agent.cancel(id);
  }
  await Promise.all(runs.map((r) => r.promise));
  kit.close();
  sample.remove();
});

const op = (o: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, o);
const load = (...turns: ReturnType<typeof say>[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: turns as never });
const swap = () => calls({ name: "edit_file", args: { path: sample.file, old: sample.good, new: "return b + a;" } });
const of = <T extends StoredEvent["type"]>(events: StoredEvent[], t: T) => events.filter((e): e is Extract<StoredEvent, { type: T }> => e.type === t);

function confirm(mark = false): void {
  const found = op({ op: "checks", folder: sample.dir });
  if (found.op !== "checks") throw new Error("wrong op");
  op({ op: "checks.confirm", folder: sample.dir, checks: found.checks.detected });
  op({ op: "prefs.set", learning: false });
  if (mark) op({ op: "checks.mark", folder: sample.dir, kind: "test", timingSensitive: true });
}

async function until<T>(f: () => T | undefined, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function go(action: Parameters<Kit["agent"]["run"]>[0], events: StoredEvent[], onQuestion: "wait" | "stop"): ReturnType<Kit["agent"]["run"]> {
  const promise = kit.agent.run(action, { onQuestion, onEvent: (e) => events.push(e) });
  runs.push({ promise, events, ...("sessionId" in action ? { sessionId: action.sessionId } : {}) });
  return promise;
}

const start = (events: StoredEvent[], onQuestion: "wait" | "stop" = "wait") =>
  go({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode: "bypass", text: "Swap the operands" }, events, onQuestion);

describe("SP2 (SP1's question 3): the timing-sensitive mark, set only by the person", () => {
  it("is off by default, set and taken off by the person, and kept when the checks are confirmed again", () => {
    confirm();
    const view = (r: ReturnType<typeof op>) => (r.op === "checks.mark" || r.op === "checks" || r.op === "checks.confirm" ? r.checks.confirmed : null);
    expect(view(op({ op: "checks", folder: sample.dir }))![0]!.timingSensitive).toBeUndefined();
    expect(view(op({ op: "checks.mark", folder: sample.dir, kind: "test", timingSensitive: true }))![0]!.timingSensitive).toBe(true);
    const found = op({ op: "checks", folder: sample.dir });
    if (found.op !== "checks") throw new Error("wrong op");
    expect(view(op({ op: "checks.confirm", folder: sample.dir, checks: found.checks.detected }))![0]!.timingSensitive).toBe(true);
    expect(view(op({ op: "checks.mark", folder: sample.dir, kind: "test", timingSensitive: false }))![0]!.timingSensitive).toBeUndefined();
  });

  it("on battery a marked check is held and Cairn asks once; 'run it now' runs it with the warning in plain words, and a later round of the task runs without asking", async () => {
    confirm(true);
    battery = 1;
    load(contract(), calls({ name: "edit_file", args: { path: sample.file, old: sample.good, new: sample.broken } }), say("Done."), calls({ name: "edit_file", args: { path: sample.file, old: sample.broken, new: sample.fixed } }), say("Fixed."));
    const events: StoredEvent[] = [];
    const pending = start(events);
    const sessionId = await until(() => of(events, "check.held")[0]?.sessionId);
    // Held: nothing ran yet.
    expect(of(events, "check.started")).toHaveLength(0);
    expect(of(events, "check.held")[0]!.payload).toMatchObject({ kind: "test", warning: "Running on battery: timings are not trustworthy.", asked: true });
    expect(op({ op: "checks.hold", sessionId, choice: "now" })).toEqual({ op: "checks.hold", answered: true });
    const run = await pending;
    expect(run.outcome.status).toBe("done");
    expect(of(events, "check.held")).toHaveLength(1); // round 2 ran without asking again
    expect(of(events, "check.released")[0]!.payload).toMatchObject({ kind: "test", by: "person" });
    const started = of(events, "check.started");
    expect(started).toHaveLength(2);
    for (const s of started) expect(s.payload.machine!.warning).toBe("Running on battery: timings are not trustworthy.");
    const card = of(events, "proof.card").at(-1)!.payload;
    expect(card.machineWarning).toBe("Running on battery: timings are not trustworthy.");
    expect(card.verdict).toBe("done");
  }, 180_000);

  it("'wait' holds it until the machine is on mains again, then it runs with no warning; with nobody to ask, it waits", async () => {
    confirm(true);
    battery = 1;
    load(contract(), swap(), say("Done."));
    const events: StoredEvent[] = [];
    const pending = start(events);
    const sessionId = await until(() => of(events, "check.held")[0]?.sessionId);
    op({ op: "checks.hold", sessionId, choice: "wait" });
    await until(() => of(events, "check.hold.answered")[0]);
    await new Promise((r) => setTimeout(r, 300));
    expect(of(events, "check.started")).toHaveLength(0); // still held: nothing skipped, nothing run
    battery = 2;
    const run = await pending;
    expect(run.outcome.status).toBe("done");
    expect(of(events, "check.released")[0]!.payload).toMatchObject({ by: "machine" });
    expect(of(events, "check.started")[0]!.payload.machine!.warning).toBeUndefined();

    // Headless (nobody to ask): it waits for the machine.
    battery = 1;
    load(contract(), calls({ name: "edit_file", args: { path: sample.file, old: "return b + a;", new: sample.good } }), say("Back."));
    const later: StoredEvent[] = [];
    const headless = go({ action: "send", sessionId, text: "Swap them back" }, later, "stop");
    await until(() => of(later, "check.held")[0]);
    await new Promise((r) => setTimeout(r, 300));
    expect(of(later, "check.started")).toHaveLength(0);
    battery = 2;
    expect((await headless).outcome.status).toBe("done");
    expect(of(later, "check.released")[0]!.payload.by).toBe("machine");
  }, 180_000);

  it("an unmarked check always runs on battery, with no warning; a machine with no battery never gets a power warning", async () => {
    confirm(false);
    battery = 1;
    load(contract(), swap(), say("Done."));
    const a: StoredEvent[] = [];
    expect((await start(a, "stop")).outcome.status).toBe("done");
    expect(of(a, "check.held")).toHaveLength(0);
    expect(of(a, "check.started")[0]!.payload.machine).toMatchObject({ onBattery: true });
    expect(of(a, "check.started")[0]!.payload.machine!.warning).toBeUndefined();
    expect(of(a, "proof.card").at(-1)!.payload.machineWarning).toBeUndefined();
    // No battery at all, the check marked: it is never held and never warned about.
    op({ op: "checks.mark", folder: sample.dir, kind: "test", timingSensitive: true });
    battery = null;
    load(contract(), calls({ name: "edit_file", args: { path: sample.file, old: "return b + a;", new: sample.good } }), say("Back."));
    const b: StoredEvent[] = [];
    expect((await go({ action: "send", sessionId: a[0]!.sessionId, text: "Back" }, b, "stop")).outcome.status).toBe("done");
    expect(of(b, "check.held")).toHaveLength(0);
    expect(of(b, "check.started")[0]!.payload.machine).toMatchObject({ onBattery: false });
    expect(of(b, "check.started")[0]!.payload.machine!.warning).toBeUndefined();
  }, 180_000);

  it("a machine with no battery and little free memory holds a marked check for the memory alone, and never says 'battery'", async () => {
    confirm(true);
    battery = null;
    mem = LITTLE;
    const words = "Little free memory (500 MiB of 16,000): timings are not trustworthy.";
    load(contract(), swap(), say("Done."));
    const events: StoredEvent[] = [];
    const pending = start(events);
    const sessionId = await until(() => of(events, "check.held")[0]?.sessionId);
    expect(of(events, "check.held")[0]!.payload).toMatchObject({ kind: "test", warning: words, asked: true });
    op({ op: "checks.hold", sessionId, choice: "now" });
    expect((await pending).outcome.status).toBe("done");
    const started = of(events, "check.started")[0]!.payload.machine!;
    expect(started).toMatchObject({ onBattery: false, freeMemMiB: 500 });
    expect(started.warning).toBe(words);
    const card = of(events, "proof.card").at(-1)!.payload;
    expect(card.machineWarning).toBe(words);
    // No words this task wrote for the person (the rows' and the card's warnings, the card's conditions) name a battery;
    // only the field names that record it (onBattery: false) do.
    const texts: string[] = [];
    const collect = (v: unknown): void => {
      if (typeof v === "string") texts.push(v);
      else if (Array.isArray(v)) v.forEach(collect);
      else if (v && typeof v === "object") Object.values(v).forEach(collect);
    };
    for (const e of events) if (e.type.startsWith("check.") || e.type === "proof.card") collect(e.payload);
    expect(texts).toContain(words);
    expect(card.checks[0]!.conditions).toBe("on mains, CPU 12 %, 0.5 GiB free");
    expect(texts.filter((t) => /battery/i.test(t))).toEqual([]);
  }, 180_000);
});

describe("SP2 (SP1's question 2): Run the checks now", () => {
  it("runs every check whole on the files as they are, though green on this version; the card then shows that run", async () => {
    // A git repository: SP1's green record compares the project's state through git's own file list (21.6).
    spawnSync("git", ["init", "-q", sample.dir], { windowsHide: true });
    confirm();
    load(contract(), swap(), say("Done."));
    const first: StoredEvent[] = [];
    const run = await start(first, "stop");
    expect(run.outcome.status).toBe("done");
    const sessionId = run.sessionId;
    // The default stays: a round on exactly this version is not run again (SP1, 21.6).
    load(contract(), calls({ name: "edit_file", args: { path: sample.file, old: "return b + a;", new: "return a + b;" } }), calls({ name: "edit_file", args: { path: sample.file, old: "return a + b;", new: "return b + a;" } }), say("Same."));
    const again: StoredEvent[] = [];
    await go({ action: "send", sessionId, text: "Try and undo" }, again, "stop");
    expect(of(again, "check.result")[0]!.payload.notRerun).toBeDefined();
    // Now: it runs, whole, though green on this version, and a new card shows that run.
    const now: StoredEvent[] = [];
    const ran = await go({ action: "checks", sessionId }, now, "stop");
    expect(ran.outcome.status).toBe("done");
    expect(of(now, "turn.started")[0]!.payload.trigger).toBe("checks_now");
    const res = of(now, "check.result");
    expect(res).toHaveLength(1);
    expect(res[0]!.payload.notRerun).toBeUndefined();
    expect(res[0]!.payload).toMatchObject({ ok: true, exitCode: 0, counts: { passed: 3, failed: 0 } });
    expect(of(now, "check.started")[0]!.payload).toMatchObject({ scope: "whole", scopeWhy: "you asked to run the checks now" });
    const card = of(now, "proof.card").at(-1)!.payload as EventPayload<"proof.card">;
    expect(card.ranNow).toBe(true);
    expect(card.checks[0]!.seq).toBe(res[0]!.seq);
    expect(card.verdict).toBe("done");
    // Nothing went to the model.
    expect(of(now, "message.user")).toHaveLength(0);
  }, 180_000);

  it("a session Cairn does not know is refused in words, and nothing runs", async () => {
    await expect(kit.agent.run({ action: "checks", sessionId: "01JZZZZZZZZZZZZZZZZZZZZZZZ" }, { onQuestion: "stop" })).rejects.toThrow(/No such session/);
  });
});
