/**
 * P7 — the window's session operations against the real loop, tools, permission engine and backup store, with the
 * scripted fake provider (no network, no tokens): the default environment of a folder, a mode change the gate obeys, a
 * model switch that keeps the conversation, rewind that restores bytes and tells the model, exact diffs, the context
 * chips, the session list and its pins.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Mode, StoredEvent } from "@cairn/protocol";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { KEY, calls, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";
import { runSessionOp } from "./ops.js";

const fake = new FakeProvider({ script: {} });
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
let project: string;
let kit: Kit;

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(async () => {
  resetCallIds();
  project = mkdtempSync(join(tmpdir(), "cairn-ops-"));
  writeFileSync(join(project, "app.ts"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), models: ["fake-model", "fake-other"] });
});
afterEach(() => {
  kit.close();
  rmSync(project, { recursive: true, force: true });
});

function load(...turns: Parameters<typeof fake.load>[0]["turns"] & unknown[]): void {
  fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }, { id: "fake-other" }], turns });
}

async function start(text: string, mode: Mode, events: StoredEvent[] = []) {
  return kit.agent.run(
    { action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [project], mode, text },
    { onQuestion: "stop", onEvent: (e) => events.push(e) },
  );
}
const op = (o: Parameters<typeof runSessionOp>[2]) => runSessionOp(kit.opened, kit.agent, o);

describe("P7 session operations", () => {
  it("a single folder gets its own default environment, reused by the next session in it", async () => {
    load(say("one"), say("two"));
    const a = await start("hello", "manual");
    const b = await start("again", "manual");
    const list = op({ op: "list" });
    if (list.op !== "list") throw new Error("wrong op");
    const sa = list.sessions.find((s) => s.id === a.sessionId)!;
    const sb = list.sessions.find((s) => s.id === b.sessionId)!;
    expect(sa.environmentId).toBe(sb.environmentId);
    expect(sa.environmentName).toBe(project.split(/[\\/]/).at(-1));
    expect(sa.folders).toEqual([project]);
    expect(sa.state).toBe("done");
    expect(kit.opened.repos.environments.folders(sa.environmentId!).map((f) => f.path)).toEqual([project]);
  });

  it("a mode change is written and obeyed: Manual asks about a write, Bypass after the change does not", async () => {
    load(calls({ name: "write_file", args: { path: join(project, "n.txt"), content: "x" } }), say("asked"));
    const events: StoredEvent[] = [];
    const first = await start("write it", "manual", events);
    expect(first.outcome.status).toBe("needs_user");
    expect(events.some((e) => e.type === "permission.asked")).toBe(true);
    // Deny it to close the turn, then change the mode and ask again.
    await kit.agent.run({ action: "answer", sessionId: first.sessionId, text: "deny" }, { onQuestion: "stop" });
    const changed = op({ op: "mode", sessionId: first.sessionId, mode: "bypass" });
    expect(changed.op === "mode" && changed.events[0]?.type).toBe("mode.changed");
    load(calls({ name: "write_file", args: { path: join(project, "n.txt"), content: "y" } }), say("done"));
    const later: StoredEvent[] = [];
    const second = await kit.agent.run({ action: "send", sessionId: first.sessionId, text: "now write it" }, { onQuestion: "stop", onEvent: (e) => later.push(e) });
    expect(second.outcome.status).toBe("done");
    expect(later.some((e) => e.type === "permission.asked")).toBe(false);
    expect(readFileSync(join(project, "n.txt"), "utf8")).toBe("y");
    const list = op({ op: "list" });
    expect(list.op === "list" && list.sessions[0]?.mode).toBe("bypass");
  });

  it("switching the model keeps the conversation: the other model gets the earlier messages", async () => {
    load(say("first answer from the first model"));
    const a = await start("remember the word cobalt", "manual");
    const switched = op({ op: "model", sessionId: a.sessionId, model: { accountId: kit.accountId, modelKey: "fake-other" }, by: "user", reason: "Switched by the person." });
    expect(switched.op === "model" && switched.events.map((e) => e.type)).toEqual(["model.switched"]);
    load(say("second answer"));
    await kit.agent.run({ action: "send", sessionId: a.sessionId, text: "what was the word?" }, { onQuestion: "stop" });
    const body = JSON.parse(fake.requests.at(-1)!.body) as { model: string; messages: { content: unknown }[] };
    expect(body.model).toBe("fake-other");
    const text = JSON.stringify(body.messages);
    expect(text).toContain("remember the word cobalt");
    expect(text).toContain("first answer from the first model");
  });

  it("rewind restores the file's exact bytes, writes rewind.applied, and the model is told in its next request", async () => {
    const path = join(project, "app.ts");
    const original = readFileSync(path);
    load(calls({ name: "edit_file", args: { path, old: "export const b = 2;", new: "export const b = 20;\nexport const d = 4;" } }), say("edited"));
    const events: StoredEvent[] = [];
    const run = await start("change b", "bypass", events);
    expect(readFileSync(path, "utf8")).toContain("b = 20");
    // The exact diff of that call, from the backup store and the file.
    const callId = (events.find((e) => e.type === "tool.call.requested")!.payload as { callId: string }).callId;
    const diff = op({ op: "diff", sessionId: run.sessionId, callId });
    if (diff.op !== "diff") throw new Error("wrong op");
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]!.diff).toContain("-export const b = 2;");
    expect(diff.files[0]!.diff).toContain("+export const b = 20;");
    expect(diff.files[0]!.diff).toContain("+export const d = 4;");
    expect([diff.files[0]!.added, diff.files[0]!.removed]).toEqual([2, 1]);
    // Rewind to the user's message (before the edit).
    const userSeq = events.find((e) => e.type === "message.user")!.seq;
    const rewound = op({ op: "rewind", sessionId: run.sessionId, toSeq: userSeq });
    if (rewound.op !== "rewind") throw new Error("wrong op");
    // Paths in the log are shown relative to the session's folder (P6's display form).
    expect(rewound.restored).toEqual(["app.ts"]);
    expect(rewound.events[0]?.type).toBe("rewind.applied");
    expect(sha(readFileSync(path))).toBe(sha(original));
    load(say("ok"));
    await kit.agent.run({ action: "send", sessionId: run.sessionId, text: "carry on" }, { onQuestion: "stop" });
    expect(fake.requests.at(-1)!.body).toContain("rewound the project's files");
  });

  it("rewind is refused while a turn waits on the person", async () => {
    load(calls({ name: "write_file", args: { path: join(project, "n.txt"), content: "x" } }), say("x"));
    const run = await start("write", "manual");
    expect(() => op({ op: "rewind", sessionId: run.sessionId, toSeq: 0 })).toThrow(/unfinished turn/);
  });

  it("the context chips are labelled by file or command, and a drop is written and shown", async () => {
    load(calls({ name: "read_file", args: { path: join(project, "app.ts") } }), say("read"));
    const run = await start("read app.ts", "bypass");
    const ctx = op({ op: "context", sessionId: run.sessionId });
    if (ctx.op !== "context") throw new Error("wrong op");
    expect(ctx.budget).toBeGreaterThan(1000);
    expect(ctx.fixedTokens).toBeGreaterThan(100);
    expect(ctx.toolCount).toBeGreaterThan(3);
    const result = ctx.items.find((i) => i.kind === "result")!;
    expect(result.label).toBe(join(project, "app.ts"));
    expect(result.tool).toBe("read_file");
    expect(ctx.items.find((i) => i.kind === "user")?.label).toBe("Your message");
    const dropped = op({ op: "touch", sessionId: run.sessionId, itemId: result.id, action: "dropped" });
    expect(dropped.op === "touch" && dropped.events[0]?.type).toBe("context.item.dropped");
    const after = op({ op: "context", sessionId: run.sessionId });
    expect(after.op === "context" && after.items.find((i) => i.id === result.id)?.state).toBe("dropped");
  });

  it("pins and favourites are kept in settings; rename changes the title; the output of a command is readable whole", async () => {
    load(calls({ name: "run_command", args: { command: "echo hello-from-the-command" } }), say("ran"));
    const events: StoredEvent[] = [];
    const run = await start("run it", "bypass", events);
    op({ op: "pin", sessionId: run.sessionId, pinned: true });
    op({ op: "rename", sessionId: run.sessionId, title: "Renamed" });
    op({ op: "prefs.set", favourites: ["m1", "m1", "m2"] });
    const list = op({ op: "list" });
    expect(list.op === "list" && list.sessions[0]).toMatchObject({ pinned: true, title: "Renamed" });
    // P14: the prefs carry the orchestra setting too, "ask" by default (D-P14-05).
    // P14b: and keep-awake, off by default.
    expect(op({ op: "prefs" })).toEqual({ op: "prefs", contractWait: false, checkerAlways: false, autoReplaceModel: true, askDefaultMinutes: 30, askNoAssumptions: false, askStopsWork: false, favourites: ["m1", "m2"], learning: true, notify: true, orchestra: "ask", keepAwake: false, autoArchiveDays: 30, largeCriteria: 4, largeWords: 80, largeFiles: 5, noProgressRounds: 3 });
    const modelId = kit.providers.modelFor(kit.accountId, "fake-model").id;
    op({ op: "prefs.set", askDefaultMinutes: 15, autoReplaceModel: false, backupModel: modelId, checkerModel: modelId });
    expect(op({ op: "prefs" })).toMatchObject({ askDefaultMinutes: 15, autoReplaceModel: false, backupModel: modelId, checkerModel: modelId });
    op({ op: "prefs.set", backupModel: null, checkerModel: null });
    expect(op({ op: "prefs" })).not.toHaveProperty("backupModel");
    expect(op({ op: "prefs" })).not.toHaveProperty("checkerModel");
    const callId = (events.find((e) => e.type === "tool.call.requested")!.payload as { callId: string }).callId;
    const out = op({ op: "output", sessionId: run.sessionId, callId });
    expect(out.op === "output" && out.text).toContain("hello-from-the-command");
    op({ op: "pin", sessionId: run.sessionId, pinned: false });
    const again = op({ op: "list" });
    expect(again.op === "list" && again.sessions[0]?.pinned).toBe(false);
  });
});
