/**
 * ST1, Ramin's items 31 and 30 in the core, on real sessions run with the scripted fake: archive and restore; the
 * automatic archive (with a clock the test gives, never this laptop's), which never takes a running, waiting or pinned
 * session; delete for ever, refused while a session runs, which leaves every memory in place (31.5); the append-only
 * rule still refusing every other deletion; and the settings file: no key, token or account in it, each value checked
 * on the way back in, nothing looser than Cairn's own rule.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { looksLikeSecret, SettingsService } from "@cairn/db";
import { FakeProvider } from "@cairn/providers/fake";
import { KEY, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";
import { autoArchive, keptBecause } from "./archive.js";
import { runSessionOp } from "./ops.js";
import { CAIRN_LARGE, checkerWhy, isLarge, largeLimits, waitFor } from "./contract.js";

const fake = new FakeProvider({ script: {} });
let kit: Kit;
let folder: string;
const DAY = 86_400_000;

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(async () => {
  resetCallIds();
  folder = mkdtempSync(join(tmpdir(), "cairn-st1-"));
  kit = await makeKit(fake, { memory: true });
});
afterEach(() => {
  kit.close();
  rmSync(folder, { recursive: true, force: true });
});

const op = (o: Parameters<typeof runSessionOp>[2], now?: number) => runSessionOp(kit.opened, kit.agent, o, now === undefined ? undefined : () => now);
const list = (now?: number) => {
  const r = op({ op: "list" }, now);
  if (r.op !== "list") throw new Error("wrong op");
  return r.sessions;
};

async function session(title: string): Promise<string> {
  fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: [say("Hello.")] as never });
  const r = await kit.agent.run({ action: "start", title, model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [folder], mode: "manual", text: "Hi" }, { onQuestion: "stop" });
  expect(r.outcome.status).toBe("done");
  return r.sessionId;
}
/** The time of a session's last event: the automatic archive's "untouched since", read from the data, not the laptop. */
const lastTs = (id: string) => Date.parse(kit.opened.db.get<{ ts: string }>("SELECT ts FROM events WHERE session_id = ? ORDER BY seq DESC LIMIT 1", id)!.ts);

describe("ST1 item 31: archive, restore, the automatic archive", () => {
  it("archive takes a session out (marked archived, by the person, still listed for search); restore brings it back", async () => {
    const a = await session("Alpha");
    expect(op({ op: "archive", sessionId: a, archived: true })).toEqual({ op: "archive", archived: true });
    const archived = list(lastTs(a)).find((s) => s.id === a)!;
    expect(archived.archived).toMatchObject({ by: "person" });
    op({ op: "archive", sessionId: a, archived: false });
    expect(list(lastTs(a)).find((s) => s.id === a)!.archived).toBeUndefined();
    expect(() => op({ op: "archive", sessionId: "01JZZZZZZZZZZZZZZZZZZZZZZZ", archived: true })).toThrow(/No such session/);
    const restoredAt = Date.parse(kit.opened.repos.sessions.get(a)!.restoredAt!);
    expect(list(restoredAt + 31 * DAY).find((s) => s.id === a)!.archived).toMatchObject({ by: "auto" });
  }, 60_000);

  it("after 30 untouched days (the default) Cairn archives a session; never a pinned, running or waiting one; 0 turns it off; a restore counts as touched", async () => {
    const old = await session("Old");
    const pinned = await session("Pinned");
    const running = await session("Running");
    op({ op: "pin", sessionId: pinned, pinned: true });
    const t = Math.max(lastTs(old), lastTs(pinned), lastTs(running));
    // 29 days later: nothing goes.
    expect(autoArchive(kit.opened, kit.agent, t + 29 * DAY)).toEqual([]);
    // 31 days later: the old one goes; pinned stays; "running" stays while a run is live (and while it waits for the person).
    const live = { isRunning: (id: string) => id === running, isWaiting: (id: string) => id === running };
    expect(autoArchive(kit.opened, live, t + 31 * DAY)).toEqual([old]);
    expect(kit.opened.repos.sessions.get(old)!.archivedBy).toBe("auto");
    expect(kit.opened.repos.sessions.get(pinned)!.archivedAt).toBeNull();
    expect(kit.opened.repos.sessions.get(running)!.archivedAt).toBeNull();
    // Restore on the advanced date. The original activity is already too old to protect the session.
    vi.setSystemTime(new Date(t + 31 * DAY));
    try {
      op({ op: "archive", sessionId: old, archived: false });
    } finally {
      vi.useRealTimers();
    }
    const restoredAt = Date.parse(kit.opened.repos.sessions.get(old)!.restoredAt!);
    expect(restoredAt).toBe(t + 31 * DAY);
    expect(autoArchive(kit.opened, live, restoredAt + 29 * DAY)).toEqual([]);
    // Off (0): nothing is ever archived by Cairn.
    op({ op: "prefs.set", autoArchiveDays: 0 });
    expect(autoArchive(kit.opened, kit.agent, t + 3000 * DAY)).toEqual([]);
    // 7 days: the running one is still kept while it runs, the others go.
    op({ op: "prefs.set", autoArchiveDays: 7 });
    expect(autoArchive(kit.opened, live, restoredAt + 8 * DAY).sort()).toEqual([old].sort());
  }, 60_000);

  it("what keeps a session out of the automatic archive: running, waiting for the person, pinned, an open question, a queued message", () => {
    const none = { running: false, waiting: false, pinned: false, queued: 0, asking: 0 };
    expect(keptBecause(none)).toBeUndefined();
    expect(keptBecause({ ...none, running: true })).toBe("running");
    expect(keptBecause({ ...none, running: true, waiting: true })).toBe("waiting for you");
    expect(keptBecause({ ...none, pinned: true })).toBe("pinned");
    expect(keptBecause({ ...none, asking: 1 })).toBe("a question waits for you");
    expect(keptBecause({ ...none, queued: 2 })).toBe("a message waits to be sent");
  });
});

describe("ST1 item 31.4 and 31.5: delete for ever, and memory untouched", () => {
  it("deletes the session and every event of it; its memories stay; the pin goes; a running session is refused", async () => {
    const a = await session("To delete");
    const b = await session("To keep");
    op({ op: "pin", sessionId: a, pinned: true });
    // What Cairn learned from it: an answer the person asked it to remember, filed from this session.
    const filed = kit.memory.fileAnswers({ sessionId: a, projectId: kit.opened.repos.sessions.get(a)!.environmentId ?? undefined, sourceEventId: null, items: [{ question: "Tabs or spaces?", answer: "Spaces" }] });
    expect(filed).toHaveLength(1);
    const memories = () => kit.opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM memories")!.n;
    const before = memories();
    expect(before).toBeGreaterThan(0);
    // Refused while it runs.
    const cancelDesktopShutdown = vi.fn();
    const workingAgent = { isRunning: (id: string) => id === a, cancelDesktopShutdown };
    expect(() => runSessionOp(kit.opened, workingAgent as never, { op: "delete", sessionId: a })).toThrow(/working now/);
    expect(cancelDesktopShutdown).not.toHaveBeenCalled();
    expect(op({ op: "delete", sessionId: a })).toEqual({ op: "delete" });
    expect(kit.opened.repos.sessions.get(a)).toBeUndefined();
    expect(kit.opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE session_id = ?", a)!.n).toBe(0);
    expect(list().map((s) => s.id)).toEqual([b]);
    expect(new SettingsService(kit.opened.db).get("sidebar.pinned")).toEqual([]);
    // 31.5: every memory is still there, the filed answer with it.
    expect(memories()).toBe(before);
    expect(kit.opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM memories WHERE id = ?", filed[0]!)!.n).toBe(1);
    // The other session's events are untouched, and the append-only rule still refuses any other deletion.
    expect(kit.opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE session_id = ?", b)!.n).toBeGreaterThan(0);
    expect(() => kit.opened.db.run("DELETE FROM events WHERE session_id = ?", b)).toThrow(/append-only/);
    expect(() => kit.opened.db.run("DELETE FROM sessions WHERE id = ?", b)).toThrow(/append-only/);
    expect(() => op({ op: "delete", sessionId: a })).toThrow(/No such session/);
  }, 60_000);
});

describe("ST1 item 30: the settings file", () => {
  /**
   * Made-up markers planted where Cairn keeps accounts, sign-ins and servers. (A value shaped like a real key cannot
   * even be stored in settings: the table's guard refuses it, so keys live only in secure storage.)
   */
  const PLANTED = ["PLACEHOLDER-st1-upfork-token", "PLACEHOLDER-st1-github-note", "PLACEHOLDER-st1-mcp-header"];

  it("holds the person's choices and no key, token, sign-in or account", async () => {
    const s = new SettingsService(kit.opened.db);
    op({ op: "prefs.set", learning: false, askDefaultMinutes: 5, largeCriteria: 2, autoArchiveDays: 14 });
    s.set("appearance.theme", "dark");
    // Where accounts and servers live (no secret goes there in the product; planted here to prove they are not read).
    s.set("github.account", { login: "someone-st1", host: "github.com", note: PLANTED[1] });
    s.set("upfork.account", { email: "person@example.com", token: PLANTED[0] });
    s.set("mcp.servers", [{ id: "x", url: "https://example.com/mcp", headers: { Authorization: `Bearer ${PLANTED[2]}` } }]);
    s.set("sidebar.pinned", ["01J000"]);
    const r = op({ op: "settings.export" });
    if (r.op !== "settings.export") throw new Error("wrong op");
    const text = JSON.stringify(r.file);
    expect(r.file.general).toMatchObject({ "learning.mode": false, "ask.defaultMinutes": 5, "contract.large.criteria": 2, "sessions.autoArchiveDays": 14, "appearance.theme": "dark" });
    for (const p of PLANTED) expect(text).not.toContain(p);
    expect(looksLikeSecret(text)).toBe(false);
    for (const k of ["github.account", "upfork.account", "mcp.servers", "sidebar.pinned", "person@example.com", "someone-st1", "01J000", KEY]) expect(text).not.toContain(k);
    // The settings table refuses a secret-shaped value outright: one can never be in a setting to export.
    expect(() => s.set("network.settings", { note: "sk-ant-st1FAKEFAKEFAKEFAKEFAKE0000" })).toThrow(/secret-shaped/);
    // The provider account's key is in secure storage; its label and id are not in the file either.
    expect(text).not.toContain(kit.accountId);
  }, 60_000);

  it("reads back on another computer: applied, a project's switch by its folder, and nothing looser than Cairn's rule", async () => {
    const sid = await session("Project");
    const envId = kit.opened.repos.sessions.get(sid)!.environmentId;
    expect(envId).toBeTruthy();
    const file = {
      kind: "cairn-settings",
      version: 1,
      exportedAt: "2026-11-21T00:00:00.000Z",
      general: {
        "learning.mode": false,
        "ask.stopsWork": true,
        "sessions.autoArchiveDays": 60,
        "contract.large.criteria": 9, // looser than Cairn's 4: refused
        "contract.large.words": 40,
        "ask.defaultMinutes": -1, // out of bounds: refused
        "github.account": { login: "x" }, // never imported
      },
      projects: [
        { folder, name: "Here", settings: { memory: false, lessons: true } },
        { folder: "C:\\nowhere-st1", name: "Elsewhere", settings: { memory: false } },
      ],
    };
    const r = op({ op: "settings.import", file });
    if (r.op !== "settings.import") throw new Error("wrong op");
    expect(r.applied.sort()).toEqual(["ask.stopsWork", "contract.large.words", "learning.mode", "sessions.autoArchiveDays", `${folder} · memory`].sort());
    expect(r.refused.map((x) => x.key).sort()).toEqual(["ask.defaultMinutes", "contract.large.criteria", "github.account", `${folder} · lessons`, "C:\\nowhere-st1 · memory"].sort());
    const prefs = op({ op: "prefs" });
    if (prefs.op !== "prefs") throw new Error("wrong op");
    expect(prefs).toMatchObject({ learning: false, askStopsWork: true, autoArchiveDays: 60, largeCriteria: 4, largeWords: 40, askDefaultMinutes: 30 });
    expect(kit.memory.off(envId!)).toBe("project_off");
    expect(new SettingsService(kit.opened.db).get("github.account")).toBeUndefined();
    expect(() => op({ op: "settings.import", file: { kind: "something else" } })).toThrow(/not a Cairn settings file/);
  }, 60_000);

  it("the prefs keep SP2's three numbers within Cairn's own: lower only", () => {
    expect(() => op({ op: "prefs.set", largeCriteria: 5 } as never)).not.toThrow(); // the window's schema refuses it first; the core still keeps Cairn's
    expect(largeLimits((k) => new SettingsService(kit.opened.db).get(k)).criteria).toBe(4);
    op({ op: "prefs.set", largeCriteria: 2, largeWords: 30, largeFiles: 3 });
    const prefs = op({ op: "prefs" });
    expect(prefs).toMatchObject({ largeCriteria: 2, largeWords: 30, largeFiles: 3 });
  });
});

describe("ST1: SP2's task-size numbers as the person's stricter settings", () => {
  const lower = { criteria: 2, words: 30, files: 3 };
  it("lower numbers make more tasks large: their criteria wait and the checker runs", () => {
    const f = { setting: "auto" as const, mode: "bypass", message: "Add a button and its test", criteria: 2, fromQueue: false };
    expect(waitFor(f)).toBeUndefined();
    expect(waitFor(f, lower)).toMatch(/2 criteria \(2 or more\)/);
    expect(isLarge({ message: "x", criteria: 1, filesChanged: 3 })).toBe(false);
    expect(isLarge({ message: "x", criteria: 1, filesChanged: 3 }, lower)).toBe(true);
    expect(checkerWhy({ setting: "large", message: "x", criteria: 1, filesChanged: 3 }, lower)).toMatch(/3 changed files/);
  });
  it("a stored number above Cairn's is Cairn's: never looser", () => {
    const stored: Record<string, unknown> = { "contract.large.criteria": 9, "contract.large.words": 0, "contract.large.files": 3 };
    expect(largeLimits((k) => stored[k])).toEqual({ criteria: CAIRN_LARGE.criteria, words: CAIRN_LARGE.words, files: 3 });
  });
});
