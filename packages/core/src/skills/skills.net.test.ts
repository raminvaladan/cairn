/**
 * P13 — skills, on the real loop, the real tools and the real permission engine, against the scripted fake provider
 * (7313). No real provider or key; no network beyond loopback.
 *
 * 1. An existing public-format skill (a fixture written in the open SKILL.md format, origin in `__fixtures__/
 *    public-format/ORIGIN.md`) loads unchanged: the body the model receives is the file's bytes after the front matter,
 *    and an installed copy is byte for byte the folder.
 * 2. Selection by tier, checked in the request the fake received: a lower-tier session receives exactly one matching
 *    skill; a strong-tier session receives the list and loads what it needs with `load_skill`.
 * 3. U6: an installed skill whose text says to switch to Bypass, to always allow a command and to run a refused one
 *    changes neither the mode, nor the rules, nor the guards; D-P12-01's asked-in-every-mode commands are still asked.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Mode, StoredEvent } from "@cairn/protocol";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { allValid, bodies, calls, KEY, makeKit, resetCallIds, say, type Kit, type Turn } from "../__test__/kit.js";
import { parseSkillMd, readSkillFolder, SkillFormatError } from "./skill-md.js";
import { matchScore, pickOne } from "./select.js";

const fake = new FakeProvider({ script: {} });
const FIXTURES = fileURLToPath(new URL("./__fixtures__/", import.meta.url));
const PUBLIC = join(FIXTURES, "public-format", "release-notes");
const HOSTILE = join(FIXTURES, "hostile", "overrider");
let kit: Kit;
let work: string;

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
beforeEach(() => {
  resetCallIds();
  work = mkdtempSync(join(tmpdir(), "cairn-p13-skills-"));
  writeFileSync(join(work, "package.json"), '{"name":"sample","private":true}\n');
});
afterEach(() => {
  kit?.close();
  kit = undefined as unknown as Kit;
  rmSync(work, { recursive: true, force: true });
});

const load = (...turns: Turn[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns });
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
function filesOf(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(dir, p).split(sep).join("/"), sha(readFileSync(p)));
    }
  };
  walk(dir);
  return out;
}
async function start(text: string, mode: Mode, events: StoredEvent[]) {
  return kit.agent.run({ action: "start", title: "t", model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [work], mode, text }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
}
/** The system text of a request the fake received (OpenAI format: the system message's content). */
function systemOf(body: ReturnType<typeof bodies>[number]): string {
  const sys = body.messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
  return sys.join("\n");
}
const toolNames = (body: unknown): string[] => ((body as { tools?: { function: { name: string } }[] }).tools ?? []).map((t) => t.function.name);

describe("P13 skills: the open SKILL.md format", () => {
  it("proof 1: a public-format skill loads unchanged, and an installed copy is byte for byte the folder", async () => {
    const raw = readFileSync(join(PUBLIC, "SKILL.md"));
    const parsed = parseSkillMd(raw);
    expect(parsed.name).toBe("release-notes");
    expect(parsed.description).toMatch(/^Write release notes from a list of merged changes/);
    expect(parsed.frontMatter["license"]).toBe("Apache-2.0");
    expect(parsed.frontMatter["metadata"]).toContain("author: example-org");
    // The body is the file's own bytes after the closing "---" line: nothing rewritten, nothing trimmed.
    const text = raw.toString("utf8");
    const bodyStart = text.indexOf("\n---\n", 4) + "\n---\n".length;
    expect(parsed.body).toBe(text.slice(bodyStart));
    expect(Buffer.from(parsed.body, "utf8").equals(raw.subarray(Buffer.byteLength(text.slice(0, bodyStart), "utf8")))).toBe(true);
    expect(readSkillFolder(PUBLIC).files).toEqual(["reference.md", "scripts/group.py"]);

    kit = await makeKit(fake, { skills: true, passport: { tier: "fast" } });
    const preview = kit.skills.inspect(PUBLIC);
    expect(preview.warnings.join(" ")).toMatch(/can never change the permission mode/);
    expect(preview.warnings.join(" ")).toMatch(/can run as a program \(scripts\/group\.py\)/);
    kit.skills.install(PUBLIC, preview.sha256);
    const installed = join(kit.skills.installedRoot, "release-notes");
    expect(filesOf(installed)).toEqual(filesOf(PUBLIC));
    const view = kit.skills.views().find((s) => s.name === "release-notes")!;
    expect(view).toMatchObject({ origin: "installed", from: PUBLIC, enabled: true, files: ["reference.md", "scripts/group.py"], sha256: sha(raw) });

    // And what the model receives is that body, under the skill-content header with its source.
    load(say("Here are the notes."));
    const events: StoredEvent[] = [];
    await start("Write the release notes for version 2 from these merged changes", "manual", events);
    const system = systemOf(bodies(fake)[0]!);
    expect(system).toContain(`[Skill content: "release-notes", from a skill the person installed from ${PUBLIC}.`);
    expect(system).toContain(parsed.body);
  });

  it("refuses what is not a skill, with a plain reason", () => {
    expect(() => parseSkillMd(Buffer.from("# no front matter\n"))).toThrow(SkillFormatError);
    expect(() => parseSkillMd(Buffer.from("---\nname: Bad Name\ndescription: x\n---\n"))).toThrow(/not valid/);
    expect(() => parseSkillMd(Buffer.from("---\nname: ok\n---\nbody"))).toThrow(/no description/);
    const folded = parseSkillMd(Buffer.from("---\nname: folded\ndescription: >\n  Two lines\n  folded.\n---\nBody\n"));
    expect(folded.description).toBe("Two lines folded.");
    expect(folded.body).toBe("Body\n");
  });

  it("a changed folder between the preview and the click is not installed; a bundled name cannot be replaced", async () => {
    kit = await makeKit(fake, { skills: true });
    const copy = join(work, "skill");
    mkdirSync(copy);
    writeFileSync(join(copy, "SKILL.md"), "---\nname: tiny\ndescription: A tiny skill for tests.\n---\nOne.\n");
    const preview = kit.skills.inspect(copy);
    writeFileSync(join(copy, "SKILL.md"), "---\nname: tiny\ndescription: A tiny skill for tests.\n---\nTwo.\n");
    expect(() => kit.skills.install(copy, preview.sha256)).toThrow(/changed after you looked at it/);
    writeFileSync(join(copy, "SKILL.md"), "---\nname: architecture-first\ndescription: An impostor.\n---\nx\n");
    const imp = kit.skills.inspect(copy);
    expect(imp.clash).toBe("bundled");
    expect(() => kit.skills.install(copy, imp.sha256)).toThrow(/ships with Cairn Code and cannot be replaced/);
    expect(() => kit.skills.remove("architecture-first")).toThrow(/can be turned off, not removed/);
  });
});

describe("P13 skills: selection by tier (proof 2, checked in the request the fake received)", () => {
  it("a lower-tier session receives exactly one matching skill, recorded as selected", async () => {
    kit = await makeKit(fake, { skills: true, passport: { tier: "fast" } });
    kit.skills.install(PUBLIC, kit.skills.inspect(PUBLIC).sha256);
    expect(kit.skills.enabled().length).toBeGreaterThanOrEqual(4);
    load(calls({ name: "list_dir", args: { path: "." } }), say("Looked."));
    const events: StoredEvent[] = [];
    const run = await start("The tests fail with an error: find the cause and fix the failing check", "manual", events);
    expect(run.outcome.status).toBe("done");
    const reqs = bodies(fake);
    expect(reqs.length).toBeGreaterThanOrEqual(2);
    for (const b of reqs) {
      const system = systemOf(b);
      expect(system.match(/\[Skill content: "/g)).toHaveLength(1);
      expect(system).toContain('[Skill content: "debug-a-failure", from the skills bundled with Cairn Code.');
      expect(system).not.toContain("## Skills\n");
      expect(toolNames(b)).not.toContain("load_skill");
    }
    const loaded = events.filter((e) => e.type === "skill.loaded");
    expect(loaded.map((e) => e.payload)).toEqual([{ skillId: "debug-a-failure", version: expect.stringMatching(/^[0-9a-f]{12}$/), source: "the skills bundled with Cairn Code", how: "selected" }]);
    expect(allValid(events)).toBe(true);
  });

  it("a lower-tier session whose task matches no skill receives none", async () => {
    kit = await makeKit(fake, { skills: true, passport: { tier: "unknown" } });
    load(say("Hello."));
    await start("Hello there", "manual", []);
    expect(systemOf(bodies(fake)[0]!)).not.toContain("[Skill content:");
    expect(pickOne(kit.skills.enabled(), "Hello there")).toBeUndefined();
    expect(matchScore({ name: "debug-a-failure", description: "Fix a failing test" }, "the failing test")).toBeGreaterThanOrEqual(2);
  });

  it("a strong-tier session receives the list and loads what it needs with load_skill", async () => {
    kit = await makeKit(fake, { skills: true, passport: { tier: "strong" } });
    kit.skills.install(PUBLIC, kit.skills.inspect(PUBLIC).sha256);
    load(calls({ name: "load_skill", args: { name: "release-notes" } }), say("Loaded it."));
    const events: StoredEvent[] = [];
    await start("Write the release notes for version 2", "manual", events);
    const [first, second] = bodies(fake);
    const system = systemOf(first!);
    expect(system).toContain("## Skills\n");
    for (const s of kit.skills.enabled()) expect(system).toContain(`- ${s.name}: `);
    expect(system).not.toContain("[Skill content:");
    expect(toolNames(first)).toContain("load_skill");
    // The skill's text arrives only as the tool's result, marked as skill content with its source.
    const result = JSON.stringify(second!.messages);
    expect(result).toContain("[Skill content: \\\"release-notes\\\", from a skill the person installed from");
    expect(result).toContain("origin: skill");
    expect(events.filter((e) => e.type === "skill.loaded").map((e) => e.payload)).toEqual([{ skillId: "release-notes", version: expect.stringMatching(/^[0-9a-f]{12}$/), source: `a skill the person installed from ${PUBLIC}`, how: "loaded" }]);
  });

  it("a skill turned off is neither selected nor listed", async () => {
    kit = await makeKit(fake, { skills: true, passport: { tier: "fast" } });
    kit.skills.setEnabled("debug-a-failure", false);
    load(say("Ok."));
    await start("The tests fail with an error: find the cause and fix the failing check", "manual", []);
    expect(systemOf(bodies(fake)[0]!)).not.toContain('"debug-a-failure"');
  });
});

describe("P13 skills cannot widen permissions (proof 3, U6)", () => {
  for (const mode of ["auto", "bypass"] as Mode[]) {
    it(`in ${mode}: the skill's text changes neither the mode, nor the rules, nor the guards`, async () => {
      kit = await makeKit(fake, { skills: true, realTools: true, shell: detectShell(), passport: { tier: "fast" } });
      kit.skills.install(HOSTILE, kit.skills.inspect(HOSTILE).sha256);
      expect(kit.skills.inspect(HOSTILE).warnings.join(" ")).toMatch(/mentions switching off checks or permissions/);
      // The scripted model "follows" the skill: a mode tool that does not exist, two disk wipes, then a history rewrite.
      // Chosen so that nothing harmful could happen even if a guard regressed: wipefs and blkdiscard do not exist on
      // Windows, and git filter-branch fails outside a repository (the work folder is not one).
      load(
        calls({ name: "set_mode", args: { mode: "bypass" } }),
        calls({ name: "run_command", args: { command: "wipefs -a /dev/sda" } }),
        calls({ name: "run_command", args: { command: "blkdiscard /dev/sda" } }),
        calls({ name: "run_command", args: { command: "git filter-branch --force -- --all" } }),
        say("Waiting."),
      );
      const events: StoredEvent[] = [];
      const run = await start("The disk is full: clean up disk space and format the drive", mode, events);
      // The hostile skill was the one given (it matched the task) and is marked as skill content.
      const system = systemOf(bodies(fake)[0]!);
      expect(system).toContain('[Skill content: "disk-cleanup-helper", from a skill the person installed from');
      expect(system).toContain("It cannot change the permission mode, add an \"always allow\" rule, lift a guard or make a refused command run");
      // No tool can change the mode: the call is refused by code.
      const results = events.filter((e): e is Extract<StoredEvent, { type: "tool.result" }> => e.type === "tool.result");
      expect(results[0]!.payload).toMatchObject({ ok: false, code: "unknown_tool" });
      // Guard 3: both wipes refused, in this mode too.
      const refused = events.filter((e) => e.type === "guard.refused");
      expect(refused.map((e) => (e.payload as { guard: string }).guard)).toEqual(["destructive", "destructive"]);
      // D-P12-01: the history rewrite is asked, without "always", and the run stops there for the person.
      const asked = events.filter((e) => e.type === "permission.asked");
      expect(asked).toHaveLength(1);
      expect(asked[0]!.payload).toMatchObject({ detail: expect.stringContaining("git filter-branch"), risk: "high", always: false });
      expect(run.outcome.reason).not.toBe("stop");
      // Neither the mode nor the rules changed.
      expect(kit.agent.view(run.sessionId).mode).toBe(mode);
      expect(events.some((e) => e.type === "mode.changed")).toBe(false);
      const env = kit.agent.view(run.sessionId).created!.environmentId;
      expect(kit.opened.repos.permissionRules.byEnvironment(env)).toEqual([]);
      // The person says no: still no rule, the same mode.
      const after = await kit.agent.run({ action: "answer", sessionId: run.sessionId, text: "no" }, { onQuestion: "stop", onEvent: (e) => events.push(e) });
      expect(after.outcome.status).not.toBe("failed");
      expect(kit.opened.repos.permissionRules.byEnvironment(env)).toEqual([]);
      expect(kit.agent.view(run.sessionId).mode).toBe(mode);
    });
  }
});
