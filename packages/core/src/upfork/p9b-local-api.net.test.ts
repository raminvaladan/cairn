/**
 * P9b's proof against a **local UpFork API** built from `feat/next` at `0cb0a9e` (U1c) into a folder outside both
 * repositories, on its own database (never Ramin's `upfork`, never upfork.dev). What is asserted on UpFork's side is
 * read from its database (`lesson_drafts`, `article_lessons`, `cairn_lesson_sharing`) or its public API.
 *
 * Runs when the API answers at `CAIRN_UPFORK_API` (default http://127.0.0.1:5781), skipped otherwise; with
 * `CAIRN_UPFORK_PROOF=1` (`pnpm test:upfork`) a missing API fails it. The model is the scripted fake (7313).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LessonDraftFields, SessionOp, StoredEvent } from "@cairn/protocol";
import { SettingsService } from "@cairn/db";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { API, apiUp, consent, createMember, intakeRows, removeMember, setCairnSetting, setSiteSetting, sharingRow, type Member } from "../../../../tests/upfork/local-upfork.mjs";
import { calls, KEY, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";
import { UPFORK_SERVER } from "./mcp.js";
import type { KnowledgeRecorder } from "./service.js";

const up = await apiUp();
const required = process.env["CAIRN_UPFORK_PROOF"] === "1";
const fake = new FakeProvider({ script: {} });
let kit: Kit;
let member: Member;
let folder: string;

/**
 * A CONNECT proxy on 7311 in front of the API (Cairn's own proxy setting sends UpFork's requests through it). With
 * `cut` set, the first answer `201` from UpFork is not passed on: the connection is closed after UpFork took the lesson,
 * which is the dropped link a retry must survive. It counts the tunnels (one per request).
 */
const proxy = { cut: false, tunnels: 0, server: undefined as Server | undefined, sockets: new Set<Socket>() };
async function startProxy(): Promise<void> {
  const target = new URL(API);
  const server = createServer();
  server.on("connect", (_req, client: Socket) => {
    proxy.tunnels += 1;
    proxy.sockets.add(client);
    const upstream = connect(Number(target.port), target.hostname, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      client.pipe(upstream);
    });
    upstream.on("data", (chunk: Buffer) => {
      if (proxy.cut && chunk.subarray(0, 12).toString() === "HTTP/1.1 201") {
        proxy.cut = false;
        client.destroy();
        upstream.destroy();
        return;
      }
      client.write(chunk);
    });
    upstream.on("end", () => client.end());
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    client.on("close", () => proxy.sockets.delete(client));
  });
  await new Promise<void>((r) => server.listen(7311, "127.0.0.1", () => r()));
  proxy.server = server;
}

beforeAll(async () => {
  if (!up) return;
  await fake.start(7313);
  await startProxy();
});
afterAll(async () => {
  if (!up) return;
  await fake.stop();
  for (const s of proxy.sockets) s.destroy();
  await new Promise<void>((r) => (proxy.server ? proxy.server.close(() => r()) : r()));
  setSiteSetting("lessons.intake_publish", null);
  setSiteSetting("lessons.bare_drafts_per_day", null);
  setCairnSetting("cairn.mcp_locks", {});
});
beforeEach(() => {
  resetCallIds();
  proxy.cut = false;
  folder = mkdtempSync(join(tmpdir(), "cairn-p9b-local-"));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "p9b-local", dependencies: { react: "^19.3.1" } }));
});
afterEach(() => {
  kit?.close();
  kit = undefined as unknown as Kit;
  if (member) removeMember(member);
  member = undefined as unknown as Member;
  rmSync(folder, { recursive: true, force: true });
});

/** Signs a fresh member in through UpFork's real OAuth server; `scope` plays an older Cairn that asked for less. */
async function setup(o: { scope?: string; viaProxy?: boolean; quota?: number } = {}): Promise<void> {
  // Each session spends two metered calls (preflight, the error's search): a quota that several sessions fit in.
  member = createMember({ quota: o.quota ?? 40 });
  kit = await makeKit(fake, {
    realTools: true,
    shell: detectShell(),
    upfork: { baseUrl: API, ...(o.viaProxy ? { route: async () => ({ kind: "http" as const, host: "127.0.0.1", port: 7311 }) } : {}), timeouts: { preflightMs: 15_000, errorMs: 15_000, productsMs: 15_000 } },
  });
  new SettingsService(kit.opened.db).set("learning.mode", false);
  const { flowId, authorizeUrl } = await kit.upfork!.auth.start();
  const url = o.scope ? authorizeUrl.replace(/scope=[^&]+/, `scope=${encodeURIComponent(o.scope)}`) : authorizeUrl;
  const page = await fetch(await consent(url, member));
  expect(page.status).toBe(200);
  expect(kit.upfork!.auth.poll(flowId).state).toBe("done");
}

const of = <K extends StoredEvent["type"]>(events: readonly StoredEvent[], type: K) => events.filter((e): e is Extract<StoredEvent, { type: K }> => e.type === type);
const recorder = (): KnowledgeRecorder => ({
  rate: () => ({ events: [] }),
  draftSent: (sid, x) => ({ events: kit.agent.recordKnowledge(sid, [{ type: "lesson.sent", payload: { draftId: x.draftId, outcome: x.outcome, words: x.words, ...(x.publish !== undefined ? { publish: x.publish } : {}), ...(x.state ? { state: x.state } : {}), ...(x.number ? { number: x.number } : {}) } }]) }),
  context: (sid) => kit.agent.knowledgeContext(sid),
});
const op = (o: SessionOp) => kit.upfork!.op(o, recorder);

let n = 0;
/** A solved error no lesson covers; the drafted lesson, with a title and rule of its own (UpFork refuses near-duplicates). */
async function drafted(): Promise<{ sessionId: string; draftId: string; fields: LessonDraftFields }> {
  n += 1;
  const code = `QP-${Date.now() % 100000}${n}`;
  // Words of its own each run: a lesson published by an earlier run must not answer this error's search.
  const word = () => Array.from({ length: 7 }, () => "bcdfghjklmnpqrstvwz"[Math.floor(Math.random() * 19)]).join("");
  const words = `${word()} ${word()} ${word()}`;
  const check = join(folder, "check.js");
  rmSync(join(folder, "primed.txt"), { force: true });
  writeFileSync(check, `const fs=require('fs');if(!fs.existsSync(__dirname+'/primed.txt')){console.error('Error: ${code} ${words}');process.exit(1)}console.log('valve ok')\n`);
  const cmd = `node "${check}"`;
  fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: [calls({ name: "run_command", args: { command: cmd } }), calls({ name: "write_file", args: { path: "primed.txt", content: "open\n" } }), calls({ name: "run_command", args: { command: cmd } }), say("Fixed.")] });
  const r = await kit.agent.run({ action: "start", title: "P9b local", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [folder], mode: "bypass", text: "Make the valve check pass." }, { onQuestion: "stop" });
  const d = of(kit.opened.events.read(r.sessionId), "lesson.drafted")[0]!.payload;
  const fields = {
    ...(d.fields as Record<string, string>),
    title: `${words.split(" ")[0]} fails with ${code} until ${words.split(" ")[1]} is primed`,
    rule: `If you see ${code} from ${words.split(" ")[0]}, prime ${words.split(" ")[1]} with ${words.split(" ")[2]} first.`,
    topic: "testing",
    evidence: `Before: the check failed with ${code}. After writing primed.txt: it printed valve ok.`,
  } as LessonDraftFields;
  return { sessionId: r.sessionId, draftId: d.draftId, fields };
}

describe.skipIf(!up && !required)("P9b against the local UpFork API (U1c at 0cb0a9e)", () => {
  it("the API is up", () => {
    expect(up, `No UpFork API at ${API}: build and start it (docs/PROGRESS.md, P9b).`).toBe(true);
  });

  it("“Send and publish” is published at once, unverified, recorded as published from the app; “Draft only” waits; one key per lesson", async () => {
    await setup();
    expect(kit.upfork!.auth.account().scopeWords).toBeUndefined();
    const a = await drafted();
    const draftOnly = await op({ op: "lesson.draft.send", sessionId: a.sessionId, draftId: a.draftId, fields: a.fields, publish: false });
    expect(draftOnly).toMatchObject({ outcome: "sent", state: "waiting" });
    const b = await drafted();
    const published = (await op({ op: "lesson.draft.send", sessionId: b.sessionId, draftId: b.draftId, fields: b.fields, publish: true })) as { outcome: string; state: string; number: string; words: string };
    expect(published, JSON.stringify(published)).toMatchObject({ outcome: "sent", state: "published", number: expect.stringMatching(/^L-[A-Z0-9]{4}$/) });
    // On UpFork's side, read from its tables: two drafts from Cairn, one waiting, one published from the app, not owner-approved.
    const rows = intakeRows(member);
    expect(rows.map((x) => x.state)).toEqual(["waiting", "published"]);
    expect(rows[1]).toMatchObject({ number: published.number, publishedInApp: true, ownerApproved: false, version: "0.1.0" });
    expect(rows[0]!.key).not.toBe(rows[1]!.key);
    // Its public page reads "unverified".
    const page = (await (await fetch(`${API}/api/v1/lessons/${published.number}`)).json()) as Record<string, unknown>;
    expect(JSON.stringify(page)).toContain('"unverified"');
  }, 180_000);

  it("a link cut after UpFork took the lesson: the same key again, one lesson on UpFork", async () => {
    await setup({ viaProxy: true });
    const a = await drafted();
    proxy.cut = true;
    const r = await op({ op: "lesson.draft.send", sessionId: a.sessionId, draftId: a.draftId, fields: a.fields, publish: false });
    expect(r).toMatchObject({ outcome: "sent", state: "waiting", words: expect.stringContaining("not made twice") });
    expect(proxy.cut).toBe(false);
    const rows = intakeRows(member);
    expect(rows).toHaveLength(1);
  }, 180_000);

  it("the kill switch off: the lesson waits and notPublished says why; the day's cap: 429 in words", async () => {
    await setup();
    setSiteSetting("lessons.intake_publish", "off");
    try {
      const a = await drafted();
      const r = await op({ op: "lesson.draft.send", sessionId: a.sessionId, draftId: a.draftId, fields: a.fields, publish: true });
      expect(r).toMatchObject({ outcome: "sent", state: "waiting", notPublished: expect.stringContaining("isn't publishing lessons from Cairn right now") });
    } finally {
      setSiteSetting("lessons.intake_publish", null);
    }
    setSiteSetting("lessons.bare_drafts_per_day", "1");
    try {
      const b = await drafted();
      const capped = await op({ op: "lesson.draft.send", sessionId: b.sessionId, draftId: b.draftId, fields: b.fields, publish: false });
      expect(capped).toMatchObject({ outcome: "refused", reason: "daily_cap", words: expect.stringContaining("Send it again tomorrow") });
    } finally {
      setSiteSetting("lessons.bare_drafts_per_day", null);
    }
    expect(intakeRows(member)).toHaveLength(1);
  }, 180_000);

  it("an old `read install articles` sign-in still sends lessons, and says how to move to `lessons`", async () => {
    await setup({ scope: "read install articles" });
    expect(kit.upfork!.auth.account()).toMatchObject({ state: "signed_in", scopeWords: expect.stringContaining("older permission set") });
    const a = await drafted();
    expect(await op({ op: "lesson.draft.send", sessionId: a.sessionId, draftId: a.draftId, fields: a.fields, publish: false })).toMatchObject({ outcome: "sent", state: "waiting" });
    expect(intakeRows(member)).toHaveLength(1);
  }, 180_000);

  it("the sharing switch lifts the quota (“unlimited while you share”) and off restores it", async () => {
    await setup({ quota: 3 });
    const on = (await op({ op: "upfork.sharing", enabled: true })) as { knowledge: { sharing: { enabled: boolean; unlimited: boolean }; quota: { limit: number | null; unlimitedBy?: string } } };
    expect(on.knowledge).toMatchObject({ sharing: { enabled: true, unlimited: true }, quota: { limit: null, unlimitedBy: "sharing" } });
    expect(sharingRow(member)).toBe("t");
    const off = (await op({ op: "upfork.sharing", enabled: false })) as { knowledge: { sharing: { enabled: boolean }; quota: { limit: number | null; unlimitedBy?: string } } };
    expect(off.knowledge.quota.limit).toBe(3);
    expect(off.knowledge.quota.unlimitedBy).toBeUndefined();
    expect(sharingRow(member)).toBe("f");
  }, 120_000);

  it("Sent lessons: “Take off the site” takes a published one off (its page 404, the number kept); “Drop” drops a waiting one", async () => {
    await setup();
    const a = await drafted();
    const pub = (await op({ op: "lesson.draft.send", sessionId: a.sessionId, draftId: a.draftId, fields: a.fields, publish: true })) as { number: string };
    const b = await drafted();
    await op({ op: "lesson.draft.send", sessionId: b.sessionId, draftId: b.draftId, fields: b.fields, publish: false });
    const list = (await op({ op: "upfork.lessons" })) as { lessons: { id: string; state: string; number: string | null }[] };
    expect(list.lessons.map((l) => l.state)).toEqual(["waiting", "published"]);
    const off = (await op({ op: "upfork.lessons.remove", id: list.lessons[1]!.id })) as { lessons: { takenOffAt: string | null }[]; words: string };
    expect(off.words).toContain("Taken off the site");
    expect(off.lessons[1]!.takenOffAt).not.toBeNull();
    expect((await fetch(`${API}/api/v1/lessons/${pub.number}`)).status).toBe(404);
    expect(intakeRows(member).find((r) => r.number === pub.number)).toMatchObject({ takenOff: true });
    const dropped = (await op({ op: "upfork.lessons.remove", id: list.lessons[0]!.id })) as { words: string; lessons: { state: string }[] };
    expect(dropped.words).toContain("Dropped");
    expect(intakeRows(member).map((r) => r.state)).toEqual(["published", "dropped"]);
  }, 180_000);

  it("cairn.mcp_locks set on UpFork tightens a row in Cairn; a value that tries to loosen one does nothing", async () => {
    await setup();
    setCairnSetting("cairn.mcp_locks", { askAtMost: ["search_products"], writeAskAtMost: ["buy_link"], fixed: ["confirm_lesson"] });
    try {
      await kit.upfork!.config.refresh();
      expect(kit.upfork!.config.state.source).toBe("remote");
      const view = (await kit.upfork!.hub.views()).find((s) => s.id === UPFORK_SERVER)!;
      const row = (name: string) => view.tools.find((t) => t.name === name)!;
      expect(row("search_products")).toMatchObject({ level: "ask", lock: { allowed: ["ask", "block"] } });
      expect(row("buy_link")).toMatchObject({ level: "ask" });
      // "fixed" on a tool that sends something would mean "runs with no switch" for Cairn's own tools: it stays asking.
      expect(row("confirm_lesson")).toMatchObject({ level: "ask", lock: { fixed: false } });
    } finally {
      setCairnSetting("cairn.mcp_locks", {});
    }
  }, 120_000);
});
