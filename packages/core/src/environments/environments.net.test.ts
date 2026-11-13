/**
 * P11 — environments and worktrees through the real loop, the real tools and the real permission engine, against the
 * scripted fake provider (no network, no real key). Git repositories are made in a temp folder and removed after.
 *
 * 1. Two sessions on two worktrees of one repository edit the same file: each sees only its own change, the original
 *    checkout is untouched, and each session's guards refuse the other's worktree and the original checkout.
 * 2. Removing the environment leaves no worktree (git's list and the disk), no variable in secure storage, and the
 *    person's folder byte for byte as it was.
 * 3. A variable reaches the command and nowhere else: its value is in no event, log line, export, database file,
 *    stored output or request the provider received, while the command printed a hash only the value gives.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { exportSessionChatJsonl, exportSessionEventsJsonl } from "@cairn/db";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { bodies, calls, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";
import { variableSecretRef } from "./service.js";
import { Masker } from "./mask.js";
import { insideWorktrees, slugOf } from "./worktrees.js";

const fake = new FakeProvider({ script: {} });
let repo: string;
let kit: Kit;

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());

const run = (args: string[], cwd: string): string => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

/** Every file under a folder (relative path → bytes as hex), `.git` excluded, for a byte-for-byte comparison. */
function snapshot(dir: string, base = dir, out = new Map<string, string>()): Map<string, string> {
  for (const name of readdirSync(dir)) {
    if (name === ".git") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) snapshot(p, base, out);
    else out.set(p.slice(base.length), createHash("sha256").update(readFileSync(p)).digest("hex"));
  }
  return out;
}

beforeEach(async () => {
  resetCallIds();
  repo = mkdtempSync(join(tmpdir(), "cairn-p11-repo-"));
  run(["init", "-q", "-b", "main"], repo);
  run(["config", "user.email", "test@example.invalid"], repo);
  run(["config", "user.name", "Test"], repo);
  run(["config", "core.autocrlf", "false"], repo);
  writeFileSync(join(repo, "app.txt"), "colour = grey\n");
  writeFileSync(join(repo, "show.js"), 'const v = process.env.DEMO_TOKEN ?? "";\nconsole.log("raw:" + v);\nconsole.log("sha:" + require("crypto").createHash("sha256").update(v).digest("hex"));\n');
  run(["add", "."], repo);
  run(["commit", "-q", "-m", "first"], repo);
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), environments: true });
});
afterEach(() => {
  kit.close();
  // git may have left a worktree record in the repo; the repo is ours and temp.
  rmSync(repo, { recursive: true, force: true, maxRetries: 3 });
});

async function startIn(environmentId: string, title: string, onEvent?: (e: StoredEvent) => void) {
  return kit.agent.run(
    { action: "start", title, environmentId, model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [], mode: "bypass", text: title },
    { onQuestion: "stop", ...(onEvent ? { onEvent } : {}) },
  );
}

describe("worktrees", () => {
  it("names a branch from the title readably", () => {
    expect(slugOf("Make the button blue!")).toBe("make-the-button-blue");
    expect(slugOf("داستان")).toBe("session");
    expect(slugOf("Make the greeting say Hello, world and check the token")).toBe("make-the-greeting-say-hello");
    expect(slugOf("a".repeat(40))).toBe("a".repeat(32));
  });

  it("refuses the tick on a folder that is not a git repository, and says why", async () => {
    const plain = mkdtempSync(join(tmpdir(), "cairn-p11-plain-"));
    try {
      await expect(kit.environments.save({ name: "Plain", runsIn: "local", folders: [{ path: plain, worktree: true }], set: [], unset: [] })).rejects.toThrow(/not a git repository/);
      const v = await kit.environments.folderView("", plain, false);
      expect(v.git).toBe(false);
      expect(v.whyNoWorktree).toMatch(/not a git repository/);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("proof 1: two sessions on two worktrees edit the same file independently, and each is confined to its own", async () => {
    const env = await kit.environments.save({ name: "Demo", runsIn: "local", folders: [{ path: repo, worktree: true }], set: [], unset: [] });
    const before = snapshot(repo);
    const head = run(["rev-parse", "HEAD"], repo).trim();

    fake.load({ turns: [calls({ name: "write_file", args: { path: "app.txt", content: "colour = blue\n" } }), say("blue")] });
    const a = await startIn(env.id, "Make it blue");
    fake.load({ turns: [calls({ name: "write_file", args: { path: "app.txt", content: "colour = green\n" } }), say("green")] });
    const b = await startIn(env.id, "Make it green");

    const wt = (id: string) => kit.opened.repos.environments.worktrees({ sessionId: id });
    const [wa] = wt(a.sessionId);
    const [wb] = wt(b.sessionId);
    expect(wa && wb).toBeTruthy();
    expect(wa!.path).not.toBe(wb!.path);
    expect(insideWorktrees(kit.dir, wa!.path)).toBe(true);
    expect(wa!.branch).toMatch(/^cairn\/make-it-blue-[0-9a-z]{6}$/);
    expect(readFileSync(join(wa!.path, "app.txt"), "utf8")).toBe("colour = blue\n");
    expect(readFileSync(join(wb!.path, "app.txt"), "utf8")).toBe("colour = green\n");
    // The person's checkout: the same bytes, the same commit, nothing uncommitted.
    expect(snapshot(repo)).toEqual(before);
    expect(run(["rev-parse", "HEAD"], repo).trim()).toBe(head);
    expect(run(["status", "--porcelain"], repo).trim()).toBe("");
    // The session's first event names the worktree in the place of the folder.
    const created = kit.opened.events.read(a.sessionId)[0]!;
    expect((created.payload as { folders: string[] }).folders).toEqual([wa!.path]);

    // Guards: A reads B's worktree and the original checkout by absolute path → refused; its own → allowed.
    fake.load({
      turns: [
        calls(
          { name: "read_file", args: { path: join(wb!.path, "app.txt") } },
          { name: "read_file", args: { path: join(repo, "app.txt") } },
          { name: "write_file", args: { path: join(repo, "app.txt"), content: "colour = red\n" } },
          { name: "read_file", args: { path: join(wa!.path, "app.txt") } },
        ),
        say("checked"),
      ],
    });
    const events: StoredEvent[] = [];
    await kit.agent.run({ action: "send", sessionId: a.sessionId, text: "look around" }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
    const refused = events.filter((e) => e.type === "guard.refused").map((e) => (e.payload as { guard: string }).guard);
    expect(refused).toEqual(["confinement", "confinement", "confinement"]);
    const results = events.filter((e) => e.type === "tool.result").map((e) => (e.payload as { ok: boolean; output: string }));
    expect(results.at(-1)!.ok).toBe(true);
    expect(results.at(-1)!.output).toContain("colour = blue");
    expect(readFileSync(join(repo, "app.txt"), "utf8")).toBe("colour = grey\n");
    // And the other way: B cannot reach A's worktree.
    fake.load({ turns: [calls({ name: "write_file", args: { path: join(wa!.path, "app.txt"), content: "colour = pink\n" } }), say("tried")] });
    const evB: StoredEvent[] = [];
    await kit.agent.run({ action: "send", sessionId: b.sessionId, text: "try A" }, { onQuestion: "stop", onEvent: (e) => evB.push(e) });
    expect(evB.some((e) => e.type === "guard.refused")).toBe(true);
    expect(readFileSync(join(wa!.path, "app.txt"), "utf8")).toBe("colour = blue\n");
  });

  it("reuses a worktree when the session runs again, and makes it again from its branch if it was removed", async () => {
    const env = await kit.environments.save({ name: "Demo", runsIn: "local", folders: [{ path: repo, worktree: true }], set: [], unset: [] });
    fake.load({ turns: [calls({ name: "write_file", args: { path: "app.txt", content: "colour = blue\n" } }), say("blue")] });
    const a = await startIn(env.id, "Make it blue");
    const [w] = kit.opened.repos.environments.worktrees({ sessionId: a.sessionId });
    run(["add", "."], w!.path);
    run(["commit", "-q", "-m", "blue"], w!.path);
    // Removed because the person asked: the branch has a commit of the session, so it is kept.
    const report = await kit.environments.removeSessionWorktrees(a.sessionId);
    expect(report.keptBranches).toEqual([w!.branch]);
    expect(existsSync(w!.path)).toBe(false);
    // The session runs again: the same place, the same branch, its commit there.
    fake.load({ turns: [calls({ name: "read_file", args: { path: "app.txt" } }), say("still blue")] });
    await kit.agent.run({ action: "send", sessionId: a.sessionId, text: "again" }, { onQuestion: "stop" });
    expect(readFileSync(join(w!.path, "app.txt"), "utf8")).toBe("colour = blue\n");
    expect(run(["rev-parse", "--abbrev-ref", "HEAD"], w!.path).trim()).toBe(w!.branch);
    expect(kit.opened.repos.environments.worktrees({ sessionId: a.sessionId })).toHaveLength(1);
  });

  it("proof 2: removing the environment leaves no worktree, no variable and the person's folder byte for byte", async () => {
    const plain = mkdtempSync(join(tmpdir(), "cairn-p11-docs-"));
    writeFileSync(join(plain, "notes.md"), "# Notes\n");
    try {
      const env = await kit.environments.save({ name: "Two", runsIn: "local", folders: [{ path: repo, worktree: true }, { path: plain, worktree: false }], set: [{ name: "DEMO_TOKEN", value: "placeholder-value-for-p11-removal" }], unset: [] });
      fake.load({ turns: [calls({ name: "write_file", args: { path: "app.txt", content: "colour = blue\n" } }), say("blue")] });
      const a = await startIn(env.id, "Make it blue");
      fake.load({ turns: [say("hello")] });
      await startIn(env.id, "Say hello");
      const paths = kit.opened.repos.environments.worktrees({ environmentId: env.id }).map((w) => w.path);
      expect(paths).toHaveLength(2);
      const repoBefore = snapshot(repo);
      const plainBefore = snapshot(plain);
      const plan = await kit.environments.removalPlan(env.id);
      expect(plan.goes.join("\n")).toMatch(/1 variable \(DEMO_TOKEN\)/);
      expect(plan.goes.join("\n")).toMatch(/1 uncommitted change/);
      expect(plan.stays.join("\n")).toContain(`Your folder ${plain}`);
      expect(plan.blocked).toBeUndefined();

      const report = await kit.environments.remove(env.id);
      expect(report.problems).toEqual([]);
      expect(report.removedVariables).toBe(1);
      expect(report.keptBranches).toEqual([]);
      for (const p of paths) expect(existsSync(p)).toBe(false);
      const list = run(["worktree", "list", "--porcelain"], repo);
      expect(list.match(/^worktree /gm)).toHaveLength(1);
      expect(run(["branch", "--list", "cairn/*"], repo).trim()).toBe("");
      expect(kit.opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM secrets WHERE name LIKE ?", `env:${env.id}:%`)?.n).toBe(0);
      expect(kit.opened.repos.environments.get(env.id)).toBeUndefined();
      expect(kit.opened.repos.environments.worktrees({ environmentId: env.id })).toEqual([]);
      expect(snapshot(repo)).toEqual(repoBefore);
      expect(snapshot(plain)).toEqual(plainBefore);
      // The session's history stays; running it again is refused in plain words (its worktree is gone).
      expect(kit.opened.events.read(a.sessionId).length).toBeGreaterThan(0);
      await expect(kit.agent.run({ action: "send", sessionId: a.sessionId, text: "again" }, { onQuestion: "stop" })).rejects.toThrow(/environment was removed/);
      expect(existsSync(paths[0]!)).toBe(false);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe("variables", () => {
  const MARKER = "placeholder-marker-7Q2v-not-a-real-secret";

  it("are stored as ciphertext, listed by name, revealed on request, removed with unset", async () => {
    const env = await kit.environments.save({ name: "V", runsIn: "local", folders: [{ path: repo, worktree: false }], set: [{ name: "DEMO_TOKEN", value: MARKER }, { name: "PORT_X", value: "7311" }], unset: [] });
    expect(env.variables).toEqual(["DEMO_TOKEN", "PORT_X"]);
    expect(JSON.stringify(env)).not.toContain(MARKER);
    expect(kit.environments.reveal(env.id, "DEMO_TOKEN")).toBe(MARKER);
    const row = kit.opened.db.get("SELECT ciphertext FROM secrets WHERE name = ?", variableSecretRef(env.id, "DEMO_TOKEN"));
    expect(Buffer.from(row!["ciphertext"] as Uint8Array).includes(Buffer.from(MARKER))).toBe(false);
    const after = await kit.environments.save({ id: env.id, name: "V", runsIn: "local", folders: [{ path: repo, worktree: false }], set: [], unset: ["PORT_X"] });
    expect(after.variables).toEqual(["DEMO_TOKEN"]);
    await expect(kit.environments.save({ name: "Bad", runsIn: "local", folders: [{ path: repo, worktree: false }], set: [{ name: "CAIRN_X", value: "x" }], unset: [] })).rejects.toThrow(/cannot be a variable name/);
  });

  it("mask a value split across streamed chunks", () => {
    const m = new Masker({ T: "abcdefgh" });
    const a = m.streamed("xx abcd");
    const b = m.streamed(a.held + "efgh yy");
    expect(a.now + b.now + b.held).toBe("xx [value of T hidden] yy");
    expect(new Masker({ S: "ab" }).mask("ab")).toBe("ab");
  });

  it("proof 3: a value reaches the command, and is in no event, log, export, database file, stored output or provider request", async () => {
    const env = await kit.environments.save({ name: "V", runsIn: "local", folders: [{ path: repo, worktree: true }], set: [{ name: "DEMO_TOKEN", value: MARKER }], unset: [] });
    fake.load({ turns: [calls({ name: "run_command", args: { command: "node show.js" } }), say("ran it")] });
    const events: StoredEvent[] = [];
    const { sessionId } = await startIn(env.id, "Use the token", (e) => events.push(e));
    const sha = createHash("sha256").update(MARKER).digest("hex");
    const all = JSON.stringify(kit.opened.events.read(sessionId));
    // The command received it: it printed the value's hash, which only the value gives.
    expect(all).toContain(`sha:${sha}`);
    expect(all).toContain("raw:[value of DEMO_TOKEN hidden]");
    // …and the value is nowhere.
    expect(all.includes(MARKER)).toBe(false);
    expect(JSON.stringify(events).includes(MARKER)).toBe(false);
    expect(kit.logLines.join("\n").includes(MARKER)).toBe(false);
    expect(exportSessionEventsJsonl(kit.opened.db, sessionId).includes(MARKER)).toBe(false);
    expect(exportSessionChatJsonl(kit.opened.db, sessionId).includes(MARKER)).toBe(false);
    expect(JSON.stringify(bodies(fake)).includes(MARKER)).toBe(false);
    expect(JSON.stringify(bodies(fake))).toContain(`sha:${sha}`);
    kit.opened.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const needle = Buffer.from(MARKER, "utf8");
    const files = readdirSync(kit.dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => join(d.parentPath, d.name));
    for (const file of files.filter((f) => !f.includes(`${join(kit.dir, "worktrees")}`))) expect(readFileSync(file).includes(needle), file).toBe(false);
  });
});
