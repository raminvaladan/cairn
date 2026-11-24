/**
 * P9b — Cairn uses UpFork's lesson intake (the Cairn side of U1c), through the real loop, tools and transport, against
 * the fake UpFork (tests/e2e/upfork-fake.ts, 7312, which answers as U1c's code does: read from
 * `irinlayer/backend/src/Upfork.Application/Cairn/CairnLessons.cs` at `0cb0a9e`) and the scripted fake provider (7313).
 * The same flows against UpFork's own API are in `p9-local-api.net.test.ts` (`pnpm test:upfork`). No real UpFork,
 * account, token or key.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LessonDraftFields, Mode, SessionOp, StoredEvent } from "@cairn/protocol";
import { SettingsService } from "@cairn/db";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { UpForkFake } from "../../../../tests/e2e/upfork-fake.js";
import { calls, KEY, makeKit, resetCallIds, say, type Kit, type Turn } from "../__test__/kit.js";
import { LessonIntake } from "./lessons.js";
import { UPFORK_SERVER } from "./mcp.js";
import { localContext, scrubFields } from "./scrub.js";
import { CARD_KEY, serverSizes } from "./sizes.js";
import { cardCeiling } from "../memory/service.js";
import type { KnowledgeRecorder } from "./service.js";

const fake = new FakeProvider({ script: {} });
const upfork = new UpForkFake();
let kit: Kit;
let folder: string;

beforeAll(async () => {
  await fake.start(7313);
  await upfork.start(7312);
});
afterAll(async () => {
  await fake.stop();
  await upfork.stop();
});
beforeEach(() => {
  resetCallIds();
  upfork.log.length = 0;
  upfork.intake.length = 0;
  upfork.blocked = false;
  upfork.intakePublish = true;
  upfork.dailyCap = 10;
  upfork.dropNextIntakeAfterTaking = false;
  upfork.sharing = { enabled: false, changedAt: null };
  upfork.sharingRule = true;
  upfork.mcpLocks = {};
  upfork.cardChars = undefined;
  upfork.mapChars = undefined;
  upfork.quotaUsed = 0;
  upfork.quotaLimit = 50;
  folder = mkdtempSync(join(tmpdir(), "cairn-p9b-"));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "p9b-fixture", dependencies: { react: "^19.3.1" } }));
});
afterEach(() => {
  kit?.close();
  kit = undefined as unknown as Kit;
  rmSync(folder, { recursive: true, force: true });
});

const T = { preflightMs: 4_000, errorMs: 4_000, productsMs: 4_000 };
async function setup(): Promise<void> {
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), upfork: { baseUrl: upfork.base, timeouts: T } });
  new SettingsService(kit.opened.db).set("learning.mode", false);
}
const load = (...turns: Turn[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns });
const of = <K extends StoredEvent["type"]>(events: readonly StoredEvent[], type: K) => events.filter((e): e is Extract<StoredEvent, { type: K }> => e.type === type);
const read = (id: string) => kit.opened.events.read(id);
const start = (text: string, mode: Mode = "accept_edits") => kit.agent.run({ action: "start", title: "P9b", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [folder], mode, text }, { onQuestion: "stop" });

async function signIn(scope?: string): Promise<void> {
  const u = kit.upfork!;
  const { flowId, authorizeUrl } = await u.auth.start();
  expect(new URL(authorizeUrl).searchParams.get("scope")).toBe("read install lessons");
  const page = await fetch(upfork.consent(authorizeUrl, true, scope));
  expect(page.status).toBe(200);
  expect(u.auth.poll(flowId).state).toBe("done");
}

const recorder = (): KnowledgeRecorder => ({
  rate: () => ({ events: [] }),
  draftSent: (sid, x) => ({
    events: kit.agent.recordKnowledge(sid, [
      { type: "lesson.sent", payload: { draftId: x.draftId, outcome: x.outcome, words: x.words, ...(x.upforkDraftId ? { upforkDraftId: x.upforkDraftId } : {}), ...(x.publish !== undefined ? { publish: x.publish } : {}), ...(x.state ? { state: x.state } : {}), ...(x.number ? { number: x.number } : {}), ...(x.notPublished ? { notPublished: x.notPublished } : {}) } },
    ]),
  }),
  context: (sid) => kit.agent.knowledgeContext(sid),
});
const op = (o: SessionOp) => kit.upfork!.op(o, recorder);

/** A session whose error no lesson covers is solved: the drafted lesson (scrubbed), as the dialog opens it. */
async function solvedSession(extraError = "", mode: Mode = "bypass", more: Turn[] = []) {
  const check = join(folder, "check.js");
  rmSync(join(folder, "primed.txt"), { force: true });
  writeFileSync(check, `const fs=require('fs');if(!fs.existsSync(__dirname+'/primed.txt')){console.error(${JSON.stringify(`Error: QB-7781 the flux capacitor is cold${extraError}`)});process.exit(1)}console.log('flux ok')\n`);
  const cmd = `node "${check}"`;
  load(calls({ name: "run_command", args: { command: cmd } }), calls({ name: "write_file", args: { path: "primed.txt", content: "warm\n" } }), calls({ name: "run_command", args: { command: cmd } }), ...more, say("Fixed."));
  const r = await start("Make the flux check pass.", mode);
  return { r, drafted: of(read(r.sessionId), "lesson.drafted")[0]?.payload };
}
const edited = (fields: Record<string, string>, over: Partial<LessonDraftFields> = {}): LessonDraftFields =>
  ({ ...fields, title: "The flux check needs primed.txt before it passes", rule: "If you see QB-7781, write primed.txt first, then run the check again.", topic: "testing", ...over }) as LessonDraftFields;

describe("P9b: the draft dialog's two buttons, through UpFork's lesson intake", () => {
  it("signs in with read install lessons; “Draft only” sends publish:false and waits; “Send and publish” sends publish:true and is published unverified; one key per lesson; never draft_lesson", async () => {
    await setup();
    await signIn();
    expect(kit.upfork!.auth.account().scopeWords).toBeUndefined();
    const a = await solvedSession();
    const draftOnly = await op({ op: "lesson.draft.send", sessionId: a.r.sessionId, draftId: a.drafted!.draftId, fields: edited(a.drafted!.fields), publish: false });
    expect(draftOnly).toMatchObject({ outcome: "sent", state: "waiting", words: expect.stringContaining("Saved on UpFork as a draft on your account") });
    const b = await solvedSession();
    const published = await op({ op: "lesson.draft.send", sessionId: b.r.sessionId, draftId: b.drafted!.draftId, fields: edited(b.drafted!.fields, { title: "A second flux lesson" }), publish: true });
    expect(published).toMatchObject({ outcome: "sent", state: "published", number: expect.stringMatching(/^L-/), words: expect.stringContaining("labelled “unverified”") });
    const posts = upfork.lessonPosts();
    expect(posts.map((p) => p.json!["publish"])).toEqual([false, true]);
    for (const p of posts) expect(p.json).toMatchObject({ key: expect.stringMatching(/^[0-9a-f-]{36}$/), source: "cairn", appVersion: "0.1.0", model: "fake-model", learnedBy: "ai", topic: "testing" });
    expect(posts[0]!.json!["key"]).not.toBe(posts[1]!.json!["key"]);
    expect(upfork.calls("draft_lesson")).toEqual([]);
    // The log records the person's button and what UpFork made of it.
    expect(of(read(b.r.sessionId), "lesson.sent")[0]!.payload).toMatchObject({ outcome: "sent", publish: true, state: "published" });
  }, 90_000);

  it("a cut link after UpFork took the lesson: retried with the same key, one lesson made; a send that never got through keeps its key across a restart", async () => {
    await setup();
    await signIn();
    const a = await solvedSession();
    upfork.dropNextIntakeAfterTaking = true;
    const r1 = await op({ op: "lesson.draft.send", sessionId: a.r.sessionId, draftId: a.drafted!.draftId, fields: edited(a.drafted!.fields), publish: true });
    expect(r1).toMatchObject({ outcome: "sent", state: "published", words: expect.stringContaining("not made twice") });
    const posts = upfork.lessonPosts();
    expect(posts).toHaveLength(2);
    expect(posts[0]!.json!["key"]).toBe(posts[1]!.json!["key"]);
    expect(upfork.intake).toHaveLength(1);

    // UpFork unreachable for every try: refused, the key kept in the database, then a new intake object (the app restarted) sends the same key.
    const b = await solvedSession();
    upfork.blocked = true;
    const short = new LessonIntake({ opened: kit.opened, http: kit.upfork!.http, auth: kit.upfork!.auth, baseUrl: upfork.base, log: { info() {}, warn() {}, error() {}, debug() {} } as never, appVersion: "0.1.0", retryDelaysMs: [50] });
    const fields = edited(b.drafted!.fields, { title: "A lesson sent across a restart" });
    const failed = await short.send({ draftId: b.drafted!.draftId, fields, publish: false, model: "fake-model" });
    expect(failed).toMatchObject({ ok: false, reason: "unreachable", words: expect.stringContaining("same key") });
    const keyBefore = (new SettingsService(kit.opened.db).get("upfork.lesson.keys") as Record<string, { key: string }>)[b.drafted!.draftId]!.key;
    upfork.blocked = false;
    const restarted = new LessonIntake({ opened: kit.opened, http: kit.upfork!.http, auth: kit.upfork!.auth, baseUrl: upfork.base, log: { info() {}, warn() {}, error() {}, debug() {} } as never, appVersion: "0.1.0" });
    const ok = await restarted.send({ draftId: b.drafted!.draftId, fields, publish: false, model: "fake-model" });
    expect(ok).toMatchObject({ ok: true, state: "waiting" });
    expect(upfork.lessonPosts().at(-1)!.json!["key"]).toBe(keyBefore);
    // After the 2xx the key is forgotten.
    expect((new SettingsService(kit.opened.db).get("upfork.lesson.keys") as Record<string, unknown>)[b.drafted!.draftId]).toBeUndefined();
  }, 90_000);

  it("the kill switch off: notPublished shown; the day's cap: 429 in words; a changed lesson under a used key: 409, then “Send as a new lesson”", async () => {
    await setup();
    await signIn();
    const a = await solvedSession();
    upfork.intakePublish = false;
    const r = await op({ op: "lesson.draft.send", sessionId: a.r.sessionId, draftId: a.drafted!.draftId, fields: edited(a.drafted!.fields), publish: true });
    expect(r).toMatchObject({ outcome: "sent", state: "waiting", notPublished: expect.stringContaining("isn't publishing lessons from Cairn right now"), words: expect.stringContaining("not published: UpFork isn't publishing") });

    upfork.intakePublish = true;
    upfork.dailyCap = 1;
    const b = await solvedSession();
    const capped = await op({ op: "lesson.draft.send", sessionId: b.r.sessionId, draftId: b.drafted!.draftId, fields: edited(b.drafted!.fields, { title: "Over the cap" }), publish: false });
    expect(capped).toMatchObject({ outcome: "refused", reason: "daily_cap", words: expect.stringMatching(/1 lesson drafts .* Send it again tomorrow/) });

    upfork.dailyCap = 10;
    const short = new LessonIntake({ opened: kit.opened, http: kit.upfork!.http, auth: kit.upfork!.auth, baseUrl: upfork.base, log: { info() {}, warn() {}, error() {}, debug() {} } as never, appVersion: "0.1.0", retryDelaysMs: [] });
    upfork.dropNextIntakeAfterTaking = true;
    expect(await short.send({ draftId: b.drafted!.draftId, fields: edited(b.drafted!.fields, { title: "Before the edit" }), publish: false, model: "fake-model" })).toMatchObject({ ok: false, reason: "unreachable" });
    const conflict = await op({ op: "lesson.draft.send", sessionId: b.r.sessionId, draftId: b.drafted!.draftId, fields: edited(b.drafted!.fields, { title: "After the edit" }), publish: false });
    expect(conflict).toMatchObject({ outcome: "refused", reason: "conflict", words: expect.stringContaining("Send as a new lesson") });
    const fresh = await op({ op: "lesson.draft.send", sessionId: b.r.sessionId, draftId: b.drafted!.draftId, fields: edited(b.drafted!.fields, { title: "After the edit" }), publish: false, freshKey: true });
    expect(fresh).toMatchObject({ outcome: "sent", state: "waiting" });
    expect(upfork.intake.map((l) => l.title)).toEqual(["The flux check needs primed.txt before it passes", "Before the edit", "After the edit"]);
  }, 120_000);

  it("an old `read install articles` sign-in keeps working, says how to move, and a fresh sign-in narrows it without signing out; a sign-in with neither scope gets 403 and the offer to sign in again", async () => {
    await setup();
    await signIn("read install articles");
    const account = kit.upfork!.auth.account();
    expect(account.state).toBe("signed_in");
    expect(account.scopeWords).toContain("older permission set");
    const a = await solvedSession();
    expect(await op({ op: "lesson.draft.send", sessionId: a.r.sessionId, draftId: a.drafted!.draftId, fields: edited(a.drafted!.fields), publish: false })).toMatchObject({ outcome: "sent" });
    // Sign in again: the new scope, the person never signed out in between, the old refresh token revoked.
    const revokedBefore = upfork.revoked.length;
    await signIn();
    expect(kit.upfork!.auth.account()).toMatchObject({ state: "signed_in" });
    expect(kit.upfork!.auth.account().scopeWords).toBeUndefined();
    await expect.poll(() => upfork.revoked.length).toBe(revokedBefore + 1);

    await signIn("read install");
    const b = await solvedSession();
    const refused = await op({ op: "lesson.draft.send", sessionId: b.r.sessionId, draftId: b.drafted!.draftId, fields: edited(b.drafted!.fields, { title: "No scope" }), publish: false });
    expect(refused).toMatchObject({ outcome: "refused", reason: "scope", words: expect.stringContaining("Sign in again and allow “Record lessons in your name”") });
    expect(kit.upfork!.auth.account()).toMatchObject({ state: "signed_in", scopeWords: expect.stringContaining("may not record lessons") });
  }, 120_000);

  it("Sent lessons: the list with state and number; “Drop” a waiting one, “Take off the site” a published one", async () => {
    await setup();
    await signIn();
    const a = await solvedSession();
    await op({ op: "lesson.draft.send", sessionId: a.r.sessionId, draftId: a.drafted!.draftId, fields: edited(a.drafted!.fields), publish: false });
    const b = await solvedSession();
    await op({ op: "lesson.draft.send", sessionId: b.r.sessionId, draftId: b.drafted!.draftId, fields: edited(b.drafted!.fields, { title: "Published one" }), publish: true });
    const list = (await op({ op: "upfork.lessons" })) as { lessons: { id: string; state: string; number: string | null; takenOffAt: string | null }[]; words: string };
    expect(list.lessons.map((l) => l.state)).toEqual(["published", "waiting"]);
    expect(list.words).toBe("2 lessons sent from Cairn.");
    const off = (await op({ op: "upfork.lessons.remove", id: list.lessons[0]!.id })) as { lessons: { state: string; takenOffAt: string | null }[]; words: string };
    expect(off.words).toContain("Taken off the site");
    expect(off.lessons[0]!.takenOffAt).not.toBeNull();
    const dropped = (await op({ op: "upfork.lessons.remove", id: list.lessons[1]!.id })) as { lessons: { state: string }[]; words: string };
    expect(dropped.words).toContain("Dropped");
    expect(dropped.lessons[1]!.state).toBe("dropped");
  }, 90_000);

  it("ST1 (U1d): Publish a waiting lesson on the author's click: the kill switch's own sentence and still waiting; then published with its number; a retry is the same success; an unknown one is said and the list read again", async () => {
    await setup();
    await signIn();
    const a = await solvedSession();
    await op({ op: "lesson.draft.send", sessionId: a.r.sessionId, draftId: a.drafted!.draftId, fields: edited(a.drafted!.fields), publish: false });
    const waiting = ((await op({ op: "upfork.lessons" })) as { lessons: { id: string; state: string }[] }).lessons[0]!;
    expect(waiting.state).toBe("waiting");
    upfork.intakePublish = false;
    const off = (await op({ op: "upfork.lessons.publish", id: waiting.id })) as { lessons: { state: string }[]; words: string; refused?: string };
    expect(off.refused).toBe("publishing_off");
    expect(off.words).toBe("UpFork isn't publishing lessons from Cairn right now, so it was saved as a draft: publish it yourself at upfork.dev/account/lessons, where it waits.");
    expect(off.lessons[0]!.state).toBe("waiting");
    upfork.intakePublish = true;
    const on = (await op({ op: "upfork.lessons.publish", id: waiting.id })) as { lessons: { state: string; number: string | null }[]; words: string; refused?: string };
    expect(on.refused).toBeUndefined();
    expect(on.lessons[0]).toMatchObject({ state: "published", number: "L-STAA" });
    expect(on.words).toBe("Published as L-STAA.");
    const again = (await op({ op: "upfork.lessons.publish", id: waiting.id })) as { words: string; refused?: string };
    expect(again).toMatchObject({ words: "Already published as L-STAA." });
    expect(again.refused).toBeUndefined();
    // Sent only on the person's click, with the app's version as UpFork asks.
    const posts = upfork.log.filter((r) => r.path.endsWith("/publish") && r.method === "POST");
    expect(posts).toHaveLength(3);
    expect(posts[0]!.json).toEqual({ appVersion: "0.1.0" });
    const gone = (await op({ op: "upfork.lessons.publish", id: "00000000-0000-4000-8000-0000000000ff" })) as { words: string; refused?: string };
    expect(gone).toMatchObject({ refused: "not_found", words: "That lesson isn't one Cairn sent from this account any more. The list was read again." });
  }, 90_000);

  it("ST1 (U1d): the card and map sizes from /config by tier name, in any key order; an invalid or absent value is Cairn's own; the 7 % cap still holds", async () => {
    await setup();
    const u = kit.upfork!;
    const strong = { tier: "strong" as const, contextWindow: 200_000 };
    const memory = kit.memory.store().insert({
      layer: "person",
      type: "preference",
      origin: "person",
      projectId: null,
      strength: 2,
      fact: "Use short commit messages.",
      links: [],
      sourceSessionId: null,
      sourceEventId: null,
      how: "Test fixture",
    });
    const card = () => kit.memory.card({ passport: strong, folder, projectId: undefined });
    // Absent (a server before U1d): the bundled numbers.
    await u.config.refresh();
    expect(serverSizes(kit.opened, CARD_KEY)).toBeUndefined();
    expect(cardCeiling(strong, serverSizes(kit.opened, CARD_KEY))).toBe(1_600);
    expect(card().items.map((item) => item.memoryId)).toEqual([memory.id]);
    // Served in the database's own key order: read by name.
    upfork.cardChars = { fast: 700, strong: 2_400, unknown: 450, frontier: 3_000 };
    upfork.mapChars = { frontier: 5_000, strong: 4_000, fast: 1_500, unknown: 900 };
    await u.config.refresh();
    expect(serverSizes(kit.opened, CARD_KEY)).toEqual({ frontier: 3_000, strong: 2_400, fast: 700, unknown: 450 });
    expect(cardCeiling(strong, serverSizes(kit.opened, CARD_KEY))).toBe(2_400);
    const projectId = kit.opened.repos.environments.create({ name: "U1d size fixture" }).id;
    const map = await kit.knowing.atTaskStart({ projectId, sessionId: "fixture", folder, passport: strong, first: true });
    expect(map).toMatchObject({ tier: "strong", ceiling: 4_000 });
    await kit.knowing.building(projectId);
    // A small window still caps it (7 % of 20,000 = 1,400).
    expect(cardCeiling({ tier: "strong", contextWindow: 20_000 }, serverSizes(kit.opened, CARD_KEY))).toBe(1_400);
    // The next card uses a refreshed ceiling which is too small to include even this one memory.
    upfork.cardChars = { frontier: 100, strong: 100, fast: 100, unknown: 100 };
    await u.config.refresh();
    expect(card().items).toEqual([]);
    // Invalid values are absent: a lower tier above a higher one, a tier missing, out of bounds, not a whole number.
    for (const bad of [{ frontier: 2_000, strong: 2_400, fast: 600, unknown: 400 }, { frontier: 2_000, strong: 1_600, fast: 600 }, { frontier: 20_000, strong: 1_600, fast: 600, unknown: 400 }, { frontier: 2_000, strong: 1_600.5, fast: 600, unknown: 400 }, "2000", [2_000]]) {
      upfork.cardChars = bad;
      await u.config.refresh();
      expect(serverSizes(kit.opened, CARD_KEY), JSON.stringify(bad)).toBeUndefined();
      expect(cardCeiling(strong, serverSizes(kit.opened, CARD_KEY))).toBe(1_600);
    }
  }, 60_000);

  it("the sharing deal: on lifts the quota (“unlimited while you share”), off restores it; sharing on sends no lesson by itself", async () => {
    await setup();
    await signIn();
    const on = (await op({ op: "upfork.sharing", enabled: true })) as { knowledge: { sharing: { enabled: boolean; unlimited: boolean }; sharingAsked: boolean; quota: { limit: number | null; unlimitedBy?: string } } };
    expect(on.knowledge).toMatchObject({ sharing: { enabled: true, unlimited: true }, sharingAsked: true, quota: { limit: null, unlimitedBy: "sharing" } });
    expect(upfork.log.filter((r) => r.path === "/api/cairn/v1/sharing").map((r) => r.json)).toEqual([{ enabled: true, appVersion: "0.1.0" }]);
    await solvedSession();
    expect(upfork.lessonPosts()).toEqual([]);
    const offView = (await op({ op: "upfork.sharing", enabled: false })) as { knowledge: { sharing: { enabled: boolean }; quota: { limit: number | null; unlimitedBy?: string } } };
    expect(offView.knowledge.sharing.enabled).toBe(false);
    expect(offView.knowledge.quota.limit).toBe(50);
    expect(offView.knowledge.quota.unlimitedBy).toBeUndefined();
  }, 90_000);

  it("a project marked “no lessons from this project” drafts none, says so once, and refuses to send", async () => {
    await setup();
    await signIn();
    const first = await solvedSession();
    const environmentId = of(read(first.r.sessionId), "session.created")[0]!.payload.environmentId;
    await op({ op: "knowledge.lessons.project", environmentId, enabled: false });
    const second = await solvedSession();
    expect(of(read(second.r.sessionId), "session.created")[0]!.payload.environmentId).toBe(environmentId);
    expect(second.drafted).toBeUndefined();
    const noted = of(read(second.r.sessionId), "knowledge.checked").filter((e) => e.payload.trigger === "draft");
    expect(noted.map((e) => e.payload)).toEqual([expect.objectContaining({ state: "project_off", words: expect.stringContaining("no lessons from this project") })]);
    // The draft made before the switch was turned off cannot be sent either.
    const refused = await op({ op: "lesson.draft.send", sessionId: first.r.sessionId, draftId: first.drafted!.draftId, fields: edited(first.drafted!.fields), publish: true });
    expect(refused).toMatchObject({ outcome: "refused", reason: "project_off" });
    expect(upfork.lessonPosts()).toEqual([]);
  }, 90_000);

  it("scrubbing: paths, names, an address, a secret and the project's name are replaced before the dialog, listed; an edit that adds one is caught before anything leaves", async () => {
    await setup();
    await signIn();
    const user = userInfo().username;
    // Fake data only: a made-up key shape and an example address.
    const secret = "sk-ant-FAKEKEYFAKEKEYFAKEKEY0000";
    const extra = ` key ${secret} mail dev.person@corp.example ${user} on ${hostname()} at ${join(folder, "src", "flux.js")} and ${join(homedir(), "n.txt")}`;
    const { r, drafted } = await solvedSession(extra);
    const happened = drafted!.fields["happened"]!;
    expect(happened).not.toContain(folder);
    expect(happened).not.toContain(homedir());
    expect(happened).not.toContain("dev.person@corp.example");
    expect(happened).not.toContain(secret);
    expect(happened).toContain("<project>");
    expect(happened).toContain("someone@example.com");
    const kinds = new Set(drafted!.replaced!.map((x) => x.kind));
    for (const k of ["path", "email", "secret", "user", "computer"]) expect(kinds.has(k as never), k).toBe(true);
    expect(drafted!.replaced!.find((x) => x.kind === "secret")!.from).toBe("sk-a…");
    // The person's edit adds an address: refused, nothing sent, the scrubbed fields come back to read again.
    const caught = await op({ op: "lesson.draft.send", sessionId: r.sessionId, draftId: drafted!.draftId, fields: edited(drafted!.fields, { evidence: "Ask jo.example@corp.example for the log." }), publish: true });
    expect(caught).toMatchObject({ outcome: "refused", reason: "scrubbed", words: expect.stringContaining("an e-mail address"), fields: { evidence: "Ask someone@example.com for the log." } });
    expect(upfork.lessonPosts()).toEqual([]);
  }, 90_000);
});

describe("P9b: no lesson and no publish:true leaves without the person's click", () => {
  it("in every permission mode, Bypass included, with sharing on: drafts are made, the model's attempts at UpFork's lesson tools fail, nothing reaches the intake; then one click sends exactly one", async () => {
    await setup();
    await signIn();
    await op({ op: "upfork.sharing", enabled: true });
    expect(kit.upfork!.knowledge.view().sharing?.enabled).toBe(true);
    // The model is shown UpFork's tools: the lesson-writing ones are hidden from it.
    await kit.upfork!.hub.views();
    const shown = kit.upfork!.modelTools(undefined).map((t) => t.name);
    expect(shown.some((n) => n.includes("draft_lesson"))).toBe(false);
    expect(kit.upfork!.hub.view(UPFORK_SERVER).tools.map((t) => t.name)).not.toContain("draft_lesson");
    const modes: Mode[] = ["manual", "accept_edits", "plan", "auto", "bypass"];
    const sessions: { id: string; draftId?: string; fields?: Record<string, string> }[] = [];
    for (const mode of modes) {
      const attempt = [calls({ name: "mcp__upfork__draft_lesson", args: { title: "x" } }), calls({ name: "draft_lesson", args: { title: "x" } })];
      const { r, drafted } = await solvedSession("", mode, attempt);
      sessions.push({ id: r.sessionId, ...(drafted ? { draftId: drafted.draftId, fields: drafted.fields } : {}) });
    }
    // Every request the app sent to UpFork, read from the fake's log: no intake, no draft_lesson, no publish:true anywhere.
    expect(upfork.lessonPosts()).toEqual([]);
    expect(upfork.calls("draft_lesson")).toEqual([]);
    expect(upfork.calls("draft_team_lesson")).toEqual([]);
    expect(upfork.log.filter((r) => r.json?.["publish"] === true)).toEqual([]);
    // Where the mode let the commands run without asking (Bypass, and Auto where it allows them), a draft was made;
    // where it asked (Manual, Accept edits, Plan), the session stopped at the question. Either way: nothing sent.
    const drafted = sessions.filter((s) => s.draftId);
    expect(drafted.length).toBeGreaterThanOrEqual(1);
    expect(sessions[modes.indexOf("bypass")]!.draftId).toBeDefined();
    // The person's click on one lesson: exactly one request, with publish:true, for that lesson.
    const one = drafted.at(-1)!;
    await op({ op: "lesson.draft.send", sessionId: one.id, draftId: one.draftId!, fields: edited(one.fields!), publish: true });
    expect(upfork.lessonPosts()).toHaveLength(1);
    expect(upfork.log.filter((r) => r.json?.["publish"] === true)).toHaveLength(1);
  }, 240_000);
});

describe("P9b: cairn.mcp_locks from /config only tightens", () => {
  it("a lock added there tightens a row; nothing in it loosens one", async () => {
    await setup();
    await signIn();
    // Tightening: a read tool at most "needs approval", one by writeAskAtMost (U1c serves it as a list), a fixed one that
    // Cairn does not drive (no "always allow" for it), one hidden. Loosening attempts: a sending tool named "fixed"
    // (which for Cairn's own tools means "runs without a switch"), writeAskAtMost false, an unknown key, a bad name.
    upfork.mcpLocks = { askAtMost: ["search_products"], writeAskAtMost: ["buy_link"], fixed: ["get_lesson", "confirm_lesson", "install_product"], hidden: ["install_product"], allow: ["dispute_lesson"], extra: true };
    await kit.upfork!.config.refresh();
    const view = await kit.upfork!.hub.views().then((v) => v.find((s) => s.id === UPFORK_SERVER)!);
    const level = (n: string) => view.tools.find((t) => t.name === n);
    expect(level("search_products")).toMatchObject({ level: "ask", lock: { allowed: ["ask", "block"] } });
    expect(level("buy_link")).toMatchObject({ level: "ask", lock: { allowed: ["ask", "block"] } });
    expect(level("get_lesson")).toMatchObject({ level: "ask", lock: { fixed: false, allowed: ["ask", "block"] } });
    expect(level("confirm_lesson")).toMatchObject({ level: "ask", lock: { fixed: false } });
    expect(level("dispute_lesson")).toMatchObject({ level: "ask" });
    expect(level("install_product")).toBeUndefined();
    await expect(kit.upfork!.hub.setLevel(UPFORK_SERVER, "allow", { tool: "search_products" })).rejects.toThrow(/cannot be set to/);
    // The bundled locks still hold with a remote copy that tries to undo them.
    upfork.mcpLocks = { writeAskAtMost: false, fixed: [], hidden: [], askAtMost: [] };
    await kit.upfork!.config.refresh();
    const after = await kit.upfork!.hub.views().then((v) => v.find((s) => s.id === UPFORK_SERVER)!);
    expect(after.tools.find((t) => t.name === "confirm_lesson")).toMatchObject({ level: "ask" });
    expect(after.tools.find((t) => t.name === "preflight")).toMatchObject({ lock: { fixed: true } });
    expect(after.tools.map((t) => t.name)).not.toContain("draft_lesson");
  }, 60_000);
});

describe("P9b: the scrubber", () => {
  it("replaces each kind and leaves package names and other text alone", () => {
    const ctx = { home: "C:\\Users\\pat", user: "pat", computer: "PAT-LAPTOP", project: "C:\\Users\\pat\\code\\moonbeam", caseless: true };
    const r = scrubFields(
      {
        a: "C:\\Users\\pat\\code\\moonbeam\\src\\x.ts failed; see C:/Users/pat/AppData/log.txt and /c/Users/pat/code/moonbeam/y.ts",
        b: "pat ran it on PAT-LAPTOP; patience is fine; moonbeam@1.2.0 is a package; the moonbeam app; mail pat@example.org",
        c: "Bearer abcdefghijklmnop0123456789",
      },
      ctx,
    );
    expect(r.fields.a).toBe("<project>\\src\\x.ts failed; see ~/AppData/log.txt and <project>/y.ts");
    expect(r.fields.b).toBe("the-user ran it on the-computer; patience is fine; moonbeam@1.2.0 is a package; the the-project app; mail someone@example.com");
    expect(r.fields.c).toBe("Bearer [redacted]");
    expect(r.replaced.map((x) => x.kind).sort()).toEqual(["computer", "email", "home", "path", "path", "project", "secret", "user"].sort());
  });

  it("this computer's context is read from the operating system", () => {
    const c = localContext("C:\\x\\proj");
    expect(c.home).toBe(homedir());
    expect(c.computer).toBe(hostname());
  });
});
