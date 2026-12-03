/**
 * P13 — Ramin's three decisions of 2026-11-13 on the loop, through the real loop and real checks (a node script
 * sample, `npm run test`), against the scripted fake provider (7313):
 *
 * 5. The verify loop has no ceiling (D-P13-05): a model that needs five rounds finishes with a true "done" card; the
 *    same failure several rounds in a row stops it on no progress, naming where it is stuck (the number is a setting);
 *    a quota-out answer stops it with that reason; the person's Stop still stops it. Each ends in a card that says so.
 * 6. Learning mode is on in a fresh data folder (D-P13-06); the proof card's screenshot is taken by the app itself
 *    when the pane shows a page of this machine, with no screenshot call from the model (D-P13-07).
 */
import type { BrowserReply, BrowserRequest, EventPayload, StoredEvent } from "@cairn/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { SettingsService } from "@cairn/db";
import { allValid, calls, contract, KEY, makeKit, resetCallIds, say, type Kit, type Turn } from "../__test__/kit.js";
import { nodeScript, type Sample } from "../__test__/samples.js";
import { runSessionOp } from "./ops.js";
import { failureSignature, isLocalPage, NO_PROGRESS_KEY, normaliseFailure } from "./agent.js";

const fake = new FakeProvider({ script: {} });
let sample: Sample;
let kit: Kit;

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(() => {
  resetCallIds();
  sample = nodeScript();
});
afterEach(() => {
  kit?.close();
  kit = undefined as unknown as Kit;
  sample.remove();
});

const load = (...turns: Turn[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns });
const edit = (from: string, to: string): Turn => calls({ name: "edit_file", args: { path: sample.file, old: from, new: to } });
const op = (o: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, o);
const card = (events: StoredEvent[]): EventPayload<"proof.card"> => events.filter((e) => e.type === "proof.card").at(-1)!.payload as EventPayload<"proof.card">;
const outcomes = (events: StoredEvent[]) => events.filter((e) => e.type === "verify.ended").map((e) => (e.payload as { outcome: string }).outcome);

function confirm(): void {
  const found = op({ op: "checks", folder: sample.dir });
  if (found.op !== "checks") throw new Error("wrong op");
  op({ op: "checks.confirm", folder: sample.dir, checks: found.checks.detected });
}
async function start(events: StoredEvent[], onEvent?: (e: StoredEvent) => void) {
  return kit.agent.run(
    { action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [sample.dir], mode: "bypass", text: "Refactor sum" },
    { onQuestion: "stop", onEvent: (e) => { events.push(e); onEvent?.(e); } },
  );
}
async function setup(extra: Parameters<typeof makeKit>[1] = {}): Promise<void> {
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), ...extra });
  // Learning mode is on by default now; these loop proofs turn it off so the fake's script is only the work.
  new SettingsService(kit.opened.db).set("learning.mode", false);
  confirm();
}

describe("P13 the verify loop without a ceiling (proof 5)", () => {
  it("a model that needs five rounds finishes with a true done card", async () => {
    await setup();
    // Four different wrong fixes, each failing differently, then the right one.
    load(
      contract(),
      edit(sample.good, "return a - b;"), say("Done."),
      edit("return a - b;", "return a * b;"), say("Fixed."),
      edit("return a * b;", "return a + b + 1;"), say("Fixed now."),
      edit("return a + b + 1;", "return a + b - 1;"), say("Surely fixed."),
      edit("return a + b - 1;", sample.fixed), say("Fixed: plain addition."),
    );
    const events: StoredEvent[] = [];
    const run = await start(events);
    expect(run.outcome.status).toBe("done");
    expect(outcomes(events)).toEqual(["fed_back", "fed_back", "fed_back", "fed_back", "passed"]);
    const sigs = events.filter((e) => e.type === "verify.ended" && e.payload.outcome === "fed_back").map((e) => (e.payload as { signature: string }).signature);
    expect(new Set(sigs).size).toBe(4);
    const c = card(events);
    expect(c.verdict).toBe("done");
    expect(c.rounds).toBe(5);
    expect(c.stopped).toBeUndefined();
    expect(c.checks[0]!.result).toEqual({ ok: true, passed: 3, failed: 0, skipped: 0 });
    expect(allValid(events)).toBe(true);
  }, 45_000); // The five real npm checks alone took 21.6 s on Windows.

  it("the same failure stops it on no progress after the number the setting gives, naming where it is stuck", async () => {
    await setup();
    new SettingsService(kit.opened.db).set(NO_PROGRESS_KEY, 2);
    load(contract(), edit(sample.good, sample.broken), say("Done."), edit("module.exports", "// tidy\nmodule.exports"), say("Fixed."));
    const events: StoredEvent[] = [];
    const run = await start(events);
    expect(run.outcome).toMatchObject({ status: "failed", reason: "checks_failed" });
    expect(outcomes(events)).toEqual(["fed_back", "no_progress"]);
    expect(run.outcome.detail).toMatch(/^Stuck: the checks failed the same way 2 rounds in a row \(round 2\)/);
    expect(run.outcome.detail).toMatch(/test \(npm run test, exit 1\)/);
    expect(run.outcome.detail).toContain("Next step:");
    const c = card(events);
    expect(c).toMatchObject({ verdict: "failed", stopped: "no_progress", stuck: run.outcome.detail });
  });

  it("a quota-out answer from the provider stops it with that reason, and the card says failed", async () => {
    await setup();
    load(contract(), edit(sample.good, sample.broken), say("Done."), { reply: { kind: "error", error: "quota" } });
    const events: StoredEvent[] = [];
    const run = await start(events);
    expect(run.outcome).toMatchObject({ status: "failed", reason: "error" });
    expect(run.outcome.failure?.kind).toBe("quota");
    expect(run.outcome.detail).toMatch(/^The model call failed: .*(credit|quota)/);
    expect(run.outcome.detail).toContain("The checks were still failing after round 1");
    expect(outcomes(events)).toEqual(["fed_back"]);
    expect(card(events)).toMatchObject({ verdict: "failed", stopped: "quota" });
  });

  it("the person's Stop still stops it, and the card says failed", async () => {
    await setup();
    // After round 1 is fed back, the model's next answer is slow; the person stops it while it waits.
    load(contract(), edit(sample.good, sample.broken), say("Done."), { reply: { kind: "text", text: "thinking" }, delivery: { headersDelayMs: 8_000 } });
    const events: StoredEvent[] = [];
    let sid = "";
    const run = await start(events, (e) => {
      sid = e.sessionId;
      if (e.type === "message.user" && e.payload.source === "checks") setTimeout(() => kit.agent.cancel(sid), 400);
    });
    expect(run.outcome.status).toBe("cancelled");
    expect(outcomes(events)).toEqual(["fed_back"]);
    expect(card(events)).toMatchObject({ verdict: "failed", stopped: "stopped" });
  });

  it("the signature ignores run-to-run noise but keeps the values that tell two failures apart", () => {
    const a = "not ok 1 - adds\n  actual: 6\n  expected: 5\n# duration_ms 41.2\nFinished in 1.3s at 10:41:02";
    const b = "not ok 1 - adds\n  actual: 6\n  expected: 5\n# duration_ms 57.9\nFinished in 0.9s at 10:42:19";
    const c = "not ok 1 - adds\n  actual: 4\n  expected: 5\n# duration_ms 41.2\nFinished in 1.3s at 10:41:02";
    expect(normaliseFailure(a)).toBe(normaliseFailure(b));
    const sig = (tail: string) => failureSignature([{ kind: "test", exitCode: 1, tail }]);
    expect(sig(a)).toBe(sig(b));
    expect(sig(a)).not.toBe(sig(c));
  });
});

describe("P13 learning mode on by default, and the automatic screenshot (proof 6)", () => {
  it("learning mode is on in a fresh data folder: the prefs say so and the explanation is asked after the card", async () => {
    kit = await makeKit(fake, { realTools: true, shell: detectShell() });
    const prefs = op({ op: "prefs" });
    expect(prefs).toMatchObject({ op: "prefs", learning: true, notify: true });
    confirm();
    load(contract(), edit(sample.good, "return b + a;"), say("Swapped."), say("I swapped the operands of sum; the tests passed."));
    const events: StoredEvent[] = [];
    const run = await start(events);
    expect(run.outcome.status).toBe("done");
    const cardAt = events.findIndex((e) => e.type === "proof.card");
    const learning = events.findIndex((e) => e.type === "message.user" && e.payload.source === "learning");
    expect(cardAt).toBeGreaterThan(0);
    expect(learning).toBeGreaterThan(cardAt);
    // The person can still turn it off.
    op({ op: "prefs.set", learning: false });
    expect(op({ op: "prefs" })).toMatchObject({ learning: false });
  });

  const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex").toString("base64");
  function pane(url: string, seen: BrowserRequest[]) {
    return (call: { request: BrowserRequest }): Promise<BrowserReply> => {
      seen.push(call.request);
      if (call.request.op === "state") return Promise.resolve({ ok: true, text: "", url });
      if (call.request.op === "open") return Promise.resolve({ ok: true, text: "Opened.", url });
      if (call.request.op === "screenshot") return Promise.resolve({ ok: true, text: "Screenshot taken.", url, png: PNG, width: 1, height: 1 });
      return Promise.resolve({ ok: false, text: "not in this test" });
    };
  }

  it("with a page of this machine in the pane, the card carries the app's own screenshot, taken after a reload; the model never asked", async () => {
    const seen: BrowserRequest[] = [];
    kit = await makeKit(fake, { realTools: true, shell: detectShell(), browser: pane("http://127.0.0.1:7311/", seen) });
    new SettingsService(kit.opened.db).set("learning.mode", false);
    confirm();
    load(contract(), edit(sample.good, "return b + a;"), say("Swapped."));
    const events: StoredEvent[] = [];
    await start(events);
    expect(events.some((e) => e.type === "tool.call.requested" && e.payload.tool.startsWith("browser_"))).toBe(false);
    expect(seen.map((r) => r.op)).toEqual(["state", "open", "screenshot"]);
    const shot = events.find((e) => e.type === "proof.screenshot")!;
    expect(shot.payload).toMatchObject({ url: "http://127.0.0.1:7311/", auto: true });
    const lastChange = events.filter((e) => e.type === "file.changed").at(-1)!.seq;
    expect(shot.seq).toBeGreaterThan(lastChange);
    const c = card(events);
    expect(c.screenshotRef).toBe((shot.payload as { screenshotRef: string }).screenshotRef);
    expect(c.screenshotAuto).toBe(true);
    // The window can read it back by the hash the card names.
    expect(kit.agent.image(shot.sessionId, c.screenshotRef!)).toBe(PNG);
  });

  it("no pane open, or a page from elsewhere: no screenshot, and the card has none", async () => {
    for (const url of ["", "https://example.com/"]) {
      const seen: BrowserRequest[] = [];
      kit?.close();
      sample.remove();
      sample = nodeScript();
      kit = await makeKit(fake, { realTools: true, shell: detectShell(), browser: pane(url, seen) });
      new SettingsService(kit.opened.db).set("learning.mode", false);
      confirm();
      load(contract(), edit(sample.good, "return b + a;"), say("Swapped."));
      const events: StoredEvent[] = [];
      await start(events);
      expect(seen.map((r) => r.op)).toEqual(["state"]);
      expect(events.some((e) => e.type === "proof.screenshot")).toBe(false);
      expect(card(events).screenshotRef).toBeUndefined();
    }
    expect(isLocalPage("http://localhost:3000/x")).toBe(true);
    expect(isLocalPage("http://[::1]:8080/")).toBe(true);
    expect(isLocalPage("http://app.localhost/")).toBe(true);
    expect(isLocalPage("http://192.168.0.5/")).toBe(false);
    expect(isLocalPage("https://example.com/")).toBe(false);
  });
});

describe("P13 the failure signature on real output (LESSONS P13.1)", () => {
  it("the same node --test failure run twice signs the same, though its durations differ in length; a different wrong value signs differently", async () => {
    const { spawnSync } = await import("node:child_process");
    const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "cairn-p13-sig-"));
    try {
      mkdirSync(join(dir, "test"));
      // Many tests, so the output is longer than the 2,000 characters signed and its start is cut.
      const cases = Array.from({ length: 12 }, (_, i) => `test("adds case ${i}", () => assert.equal(sum(${i}, 3), ${i + 3}));`).join("\n");
      writeFileSync(join(dir, "test", "sum.test.js"), `const test = require("node:test");\nconst assert = require("node:assert");\nconst { sum } = require("../sum.js");\n${cases}\n`);
      const run = (body: string): string => {
        writeFileSync(join(dir, "sum.js"), `function sum(a, b) { return ${body}; }\nmodule.exports = { sum };\n`);
        const r = spawnSync(process.execPath, ["--test"], { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
        return `${r.stdout}${r.stderr}`.replace(/\r\n/g, "\n");
      };
      const sig = (out: string) => failureSignature([{ kind: "test", exitCode: 1, tail: out.slice(-6000) }]);
      const outs = [run("a + b + 1"), run("a + b + 1"), run("a + b + 1")];
      expect(outs[0]!.length).toBeGreaterThan(2000);
      expect(new Set(outs.map(sig)).size).toBe(1);
      expect(sig(run("a + b - 1"))).not.toBe(sig(outs[0]!));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
