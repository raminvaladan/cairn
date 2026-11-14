/**
 * P9's proof against a **local UpFork API** (brief §12 P9): UpFork's own API, built from its repository into a folder
 * outside both repositories and run against a database of its own (never Ramin's `upfork`, never upfork.dev). What is
 * asserted on UpFork's side is read from its database: the `mcp_calls` it recorded for the member, the quota window, the
 * lesson vouches and drafts.
 *
 * It runs when the API answers at `CAIRN_UPFORK_API` (default http://127.0.0.1:5781) and is skipped otherwise; with
 * `CAIRN_UPFORK_PROOF=1` (`pnpm test:upfork`) a missing API fails it instead. The model is the scripted fake (7313).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Mode, StoredEvent } from "@cairn/protocol";
import { SettingsService } from "@cairn/db";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { API, apiUp, consent, createMember, draftsOf, ensureBareLesson, removeMember, spendQuota, usage, type Member } from "../../../../tests/upfork/local-upfork.mjs";
import { calls, KEY, makeKit, resetCallIds, say, type Kit, type Turn } from "../__test__/kit.js";

const up = await apiUp();
const required = process.env["CAIRN_UPFORK_PROOF"] === "1";
const ERROR = "CAIRN_P9_LOCAL: the gadget index rejected reticulate (code GX-5518)";

const fake = new FakeProvider({ script: {} });
let kit: Kit;
let member: Member;
let folder: string;
let lesson: string;
/** UpFork blocked after sign-in: its requests (and only its) go to a proxy where nothing listens (7310). */
let blocked = false;

beforeAll(async () => {
  if (!up) return;
  await fake.start(7313);
  lesson = await ensureBareLesson(ERROR);
});
afterAll(async () => {
  if (up) await fake.stop();
});
beforeEach(() => {
  resetCallIds();
  blocked = false;
  folder = mkdtempSync(join(tmpdir(), "cairn-p9-local-"));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "p9-local", dependencies: { react: "^19.3.1" } }));
});
afterEach(() => {
  kit?.close();
  kit = undefined as unknown as Kit;
  if (member) removeMember(member);
  member = undefined as unknown as Member;
  rmSync(folder, { recursive: true, force: true });
});

async function setup(quota = 6): Promise<void> {
  member = createMember({ quota });
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), upfork: { baseUrl: API, route: async () => (blocked ? { kind: "http", host: "127.0.0.1", port: 7310 } : { kind: "direct" }), timeouts: { preflightMs: 15_000, errorMs: 15_000, productsMs: 15_000 } } });
  new SettingsService(kit.opened.db).set("learning.mode", false);
  // The person signs in: UpFork's consent (as the site sends it), then the browser loads Cairn's loopback address.
  const { flowId, authorizeUrl } = await kit.upfork!.auth.start();
  const page = await fetch(await consent(authorizeUrl, member));
  expect(page.status).toBe(200);
  expect(kit.upfork!.auth.poll(flowId).state).toBe("done");
}
const load = (...turns: Turn[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns });
const of = <K extends StoredEvent["type"]>(events: readonly StoredEvent[], type: K) => events.filter((e): e is Extract<StoredEvent, { type: K }> => e.type === type);
const start = (text: string, mode: Mode = "bypass") => kit.agent.run({ action: "start", title: "P9 local", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [folder], mode, text }, { onQuestion: "stop" });
const failing = `node -e "console.error('${ERROR}'); process.exit(1)"`;
const recorder = () => ({
  rate: (sid: string, x: { lessonNumber: string; helped: boolean; sent: boolean; words: string }) => ({ events: kit.agent.recordKnowledge(sid, [{ type: "lesson.rated", payload: { lessonNumber: x.lessonNumber, helped: x.helped, sent: x.sent, words: x.words } }]) }),
  draftSent: (sid: string, x: { draftId: string; outcome: "sent" | "failed" | "dismissed"; words: string; upforkDraftId?: string }) => ({ events: kit.agent.recordKnowledge(sid, [{ type: "lesson.sent", payload: { draftId: x.draftId, outcome: x.outcome, words: x.words, ...(x.upforkDraftId ? { upforkDraftId: x.upforkDraftId } : {}) } }]) }),
  context: (sid: string) => kit.agent.knowledgeContext(sid),
});

describe.skipIf(!up && !required)("P9 against the local UpFork API", () => {
  it("the API is up", () => {
    expect(up, `No UpFork API at ${API}: build and start it (docs/PROGRESS.md, P9 "The local UpFork API").`).toBe(true);
  });

  it("signed in through UpFork's real OAuth server; a scripted error with a lesson gets that lesson and records it; only the named calls reached UpFork; 'helped' only on the person's word", async () => {
    await setup();
    expect(kit.upfork!.auth.account()).toMatchObject({ state: "signed_in", displayName: `Cairn P9 ${member.tag}` });
    load(calls({ name: "run_command", args: { command: failing } }), say("Seeded the index; done."));
    const r = await start("Run the widget build.");
    expect(r.outcome.status).toBe("done");
    const log = kit.opened.events.read(r.sessionId);
    const applied = of(log, "lesson.applied").find((e) => e.payload.lessonNumber === lesson);
    expect(applied?.payload).toMatchObject({ trigger: "error", trust: "unverified" });
    expect(applied?.payload.rule).toContain("GX-5518");
    // On UpFork's side: the two metered calls, and nothing else sent.
    const before = usage(member);
    expect(before.calls).toEqual(["preflight:ok", "search_lessons:ok"]);
    expect(before.used).toBe(2);
    // "Helped", sent because the person chose to: UpFork records a vouch in their name.
    const rated = await kit.upfork!.op({ op: "lesson.rate", sessionId: r.sessionId, lessonNumber: lesson, helped: true, send: true }, recorder);
    expect(rated).toMatchObject({ words: `Sent to UpFork: ${lesson} helped here.` });
    expect(usage(member).calls).toEqual(["preflight:ok", "search_lessons:ok", "confirm_lesson:ok"]);
  }, 120_000);

  it("with the quota spent (UpFork's own 429, -32029) the session completes without the knowledge", async () => {
    await setup(2);
    spendQuota(member);
    load(calls({ name: "run_command", args: { command: failing } }), say("Carried on."));
    const r = await start("Run the widget build.");
    expect(r.outcome.status).toBe("done");
    const checked = of(kit.opened.events.read(r.sessionId), "knowledge.checked").map((e) => e.payload);
    expect(checked[0]).toMatchObject({ trigger: "preflight", outcome: "skipped", state: "spent" });
    expect(checked[1]).toMatchObject({ trigger: "error", outcome: "skipped", state: "spent" });
    // UpFork refused the metered call before the tool ran (counted as refused, not as a call that ran); nothing else was sent.
    // Since U1c (§6) UpFork also writes the refusal to mcp_calls, as `refused`, so an operator sees it.
    expect(usage(member)).toMatchObject({ calls: ["preflight:refused"], refused: 1 });
  }, 120_000);

  it("with UpFork unreachable after sign-in (its requests sent to a dead proxy) the app keeps the sign-in and the session completes", async () => {
    await setup();
    blocked = true;
    load(calls({ name: "run_command", args: { command: failing } }), say("Carried on."));
    const r = await start("Run the widget build.");
    expect(r.outcome.status).toBe("done");
    const checked = of(kit.opened.events.read(r.sessionId), "knowledge.checked").map((e) => [e.payload.trigger, e.payload.state]);
    expect(checked).toEqual([
      ["preflight", "unreachable"],
      ["error", "unreachable"],
    ]);
    expect(await kit.upfork!.auth.refresh()).toBeUndefined();
    expect(kit.upfork!.auth.account().state).toBe("signed_in");
    expect(usage(member).calls).toEqual([]);
  }, 120_000);

  it("a solved error no lesson covered: a draft, sent only when the person sends it, arrives as a bare draft; sign-out revokes", async () => {
    await setup();
    const check = join(folder, "check.js");
    writeFileSync(check, "const fs=require('fs');if(!fs.existsSync(__dirname+'/primed.txt')){console.error('Error: QX-7781 the flux capacitor is cold');process.exit(1)}console.log('flux ok')\n");
    const cmd = `node "${check}"`;
    load(calls({ name: "run_command", args: { command: cmd } }), calls({ name: "write_file", args: { path: "primed.txt", content: "warm\n" } }), calls({ name: "run_command", args: { command: cmd } }), say("Fixed."));
    const r = await start("Make the flux check pass.");
    const drafted = of(kit.opened.events.read(r.sessionId), "lesson.drafted")[0]!.payload;
    expect(draftsOf(member)).toEqual([]);
    const fields = { ...(drafted.fields as Record<string, string>), title: "The flux check needs primed.txt before it passes", rule: "If you see QX-7781, write primed.txt first.", topic: "testing" } as never;
    const sent = await kit.upfork!.op({ op: "lesson.draft.send", sessionId: r.sessionId, draftId: drafted.draftId, fields, publish: false }, recorder);
    expect(sent).toMatchObject({ outcome: "sent", state: "waiting", words: expect.stringContaining("Saved on UpFork as a draft") });
    expect(draftsOf(member)).toEqual(["The flux check needs primed.txt before it passes"]);
    const out = await kit.upfork!.auth.signOut();
    expect(out.words).toContain("UpFork ended this computer's sign-in");
  }, 120_000);
});
