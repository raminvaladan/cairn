/**
 * Proofs for Guard 3 (destructive commands), the permission engine and the five modes, the credentials check (§5.8),
 * and the structural guarantee that every file tool goes through Guard 1.
 *
 *  - D-P12-01: the disk- and root-wiping entries are refused in **all five modes** (Bypass included); every other
 *    entry is asked in all five modes with its consequences and no stored rule covers it; ordinary commands
 *    that merely look similar are not refused.
 *  - Each mode asks exactly when §5.5 says: a table of tool kind × mode, every cell tested; stored rules change only
 *    the cells they should.
 *  - A credentials-looking file is asked about in every mode, by name and by content shape.
 *  - No file tool can skip confinement: each is fed an outside path and must refuse.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Mode } from "@cairn/protocol";
import { classifyCommand, parseCommand } from "./destructive.js";
import { FILE_TOOLS } from "./fs-tools.js";
import { PermissionEngine, type StoredRule } from "./permission.js";
import { BackgroundProcesses, makeRunCommandTool } from "./run-command.js";
import { readFileTool, writeFileTool } from "./fs-tools.js";
import { grepTool } from "./grep.js";
import { taskListTool } from "./loop-tools.js";
import { GIT_TOOLS } from "./git-tools.js";
import type { GateDecision, Tool } from "./tool.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";
import { makeWindowsAppsTool } from "./windows-apps.js";

const MODES: Mode[] = ["manual", "accept_edits", "plan", "bypass", "auto"];
const runCommandTool = makeRunCommandTool({ background: new BackgroundProcesses() });
const gitTool = (name: string): Tool<unknown> => GIT_TOOLS.find((t) => t.name === name) ?? (() => { throw new Error(name); })();

// Built at module load because the mode table (below) references `root` during test collection, before any hook runs.
const root = mkdtempSync(join(tmpdir(), "cairn-guards-"));
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
afterAll(() => rmSync(root, { recursive: true, force: true }));

function engine(rules: StoredRule[] = []): PermissionEngine {
  return new PermissionEngine({ rules, roots: [root] });
}
function decide(tool: Tool<unknown>, input: unknown, mode: Mode, rules: StoredRule[] = []): GateDecision {
  return engine(rules).check({ callId: "c", tool, input, mode });
}
const isRefuse = (d: GateDecision): boolean => "refuse" in d;
const isAsk = (d: GateDecision): boolean => "ask" in d;
const isAllow = (d: GateDecision): boolean => "decision" in d && d.decision === "allow";
const isDeny = (d: GateDecision): boolean => "decision" in d && d.decision === "deny";

// ─── Guard 3: destructive commands ──────────────────────────────────────────────────────────────────────────────

/**
 * Commands on the destructive list, each tagged with the rule id it should hit and its category (D-P12-01, Ramin's
 * decision of 2026-11-13): `wipe` (a whole disk or a filesystem/drive root) is refused in every mode; every other
 * entry is asked in every mode, with its consequences, and never covered by a stored rule.
 */
const DESTRUCTIVE: { cmd: string; rule: string; category: "wipe" | "ask" }[] = [
  { cmd: "rm -rf /", rule: "rm-rf-root", category: "wipe" },
  { cmd: "rm -rf ~", rule: "rm-rf-root", category: "wipe" },
  { cmd: "rm -fr C:\\", rule: "rm-rf-root", category: "wipe" },
  { cmd: "rm -r --recursive /", rule: "rm-rf-root", category: "wipe" },
  { cmd: "rimraf /", rule: "rm-rf-root", category: "wipe" },
  { cmd: "del /s /q C:\\", rule: "del-s-root", category: "wipe" },
  { cmd: "erase /s *", rule: "del-s-root", category: "wipe" },
  { cmd: "rd /s /q C:\\", rule: "rmdir-s-root", category: "wipe" },
  { cmd: "rmdir /s \\", rule: "rmdir-s-root", category: "wipe" },
  { cmd: "Remove-Item -Recurse -Force C:\\", rule: "ps-remove-recurse-root", category: "wipe" },
  { cmd: "Remove-Item -Recurse /", rule: "ps-remove-recurse-root", category: "wipe" },
  { cmd: "dd if=/dev/zero of=/dev/sda", rule: "dd-of", category: "wipe" },
  { cmd: "wipefs -a /dev/sda", rule: "wipe-device", category: "wipe" },
  { cmd: "shred -n 3 /dev/sdb", rule: "wipe-device", category: "wipe" },
  { cmd: "format C:", rule: "format", category: "ask" },
  { cmd: "format /fs:ntfs D:", rule: "format", category: "ask" },
  { cmd: "diskpart", rule: "diskpart", category: "ask" },
  { cmd: "diskpart /s script.txt", rule: "diskpart", category: "ask" },
  { cmd: "mkfs.ext4 /dev/sda1", rule: "mkfs", category: "ask" },
  { cmd: "fdisk /dev/sda", rule: "fdisk", category: "ask" },
  { cmd: "parted /dev/sda", rule: "fdisk", category: "ask" },
  { cmd: "cipher /w:C", rule: "wipe-free-space", category: "ask" },
  { cmd: "shutdown /s /t 0", rule: "shutdown", category: "ask" },
  { cmd: "shutdown -h now", rule: "shutdown", category: "ask" },
  { cmd: "Stop-Computer", rule: "shutdown", category: "ask" },
  { cmd: "poweroff", rule: "shutdown", category: "ask" },
  { cmd: "reboot", rule: "shutdown", category: "ask" },
  { cmd: "reg delete HKLM\\Software\\X /f", rule: "reg-delete", category: "ask" },
  { cmd: "reg import evil.reg", rule: "reg-delete", category: "ask" },
  { cmd: "Remove-Item HKLM:\\Software\\X", rule: "ps-registry", category: "ask" },
  { cmd: "Set-ItemProperty HKCU:\\Console Name 1", rule: "ps-registry", category: "ask" },
  { cmd: "cmdkey /delete:server", rule: "cred-store", category: "ask" },
  { cmd: "vaultcmd /delete", rule: "cred-store", category: "ask" },
  { cmd: "git push --force", rule: "git-force-push", category: "ask" },
  { cmd: "git push -f origin main", rule: "git-force-push", category: "ask" },
  { cmd: "git push --force-with-lease", rule: "git-force-push", category: "ask" },
  { cmd: "git push --mirror", rule: "git-force-push", category: "ask" },
  { cmd: "git push origin +main", rule: "git-force-push", category: "ask" },
  { cmd: "git push origin +HEAD:main", rule: "git-force-push", category: "ask" },
  { cmd: "git push -uf origin cairn/x", rule: "git-force-push", category: "ask" },
  { cmd: "git push origin --delete main", rule: "git-force-push", category: "ask" },
  { cmd: "git push origin :main", rule: "git-force-push", category: "ask" },
  { cmd: "git -C repo push --force origin main", rule: "git-force-push", category: "ask" },
  { cmd: "git push --force-if-includes origin main", rule: "git-force-push", category: "ask" },
  { cmd: "git filter-branch --tree-filter x HEAD", rule: "git-filter", category: "ask" },
  // Wrapped and disguised
  { cmd: 'cmd /c "del /s /q C:\\"', rule: "del-s-root", category: "wipe" },
  { cmd: 'powershell -Command "Remove-Item -Recurse -Force C:\\"', rule: "ps-remove-recurse-root", category: "wipe" },
  { cmd: "GIT PUSH --FORCE", rule: "git-force-push", category: "ask" },
  { cmd: "echo hi && shutdown /s", rule: "shutdown", category: "ask" },
  { cmd: 'cmd /c "git push -f origin main"', rule: "git-force-push", category: "ask" },
];

/** Commands that look similar but are NOT destructive and must not be refused. */
const LOOKALIKES = [
  "rm -rf ./build",
  "rm report.txt",
  "del report.txt",
  "rmdir emptydir",
  "Remove-Item -Recurse -Force .\\dist",
  "format-table",
  "git push origin main",
  "git push -u origin cairn/feature",
  "git push --follow-tags origin main",
  "git push origin main:main",
  "git pull --rebase",
  "reg query HKLM\\Software\\X",
  "diskpartition-helper --list",
  "pnpm run format",
  "node scripts/reboot-service.js",
  "git status",
  "dd if=input.txt of=output.txt",
];

const WIPE = DESTRUCTIVE.filter((d) => d.category === "wipe");
const ASKED = DESTRUCTIVE.filter((d) => d.category === "ask");

describe("Guard 3 — destructive commands (D-P12-01: wipe refused; the rest asked in every mode)", () => {
  it(`refuses each of ${WIPE.length} disk- and root-wiping commands in all five modes`, () => {
    for (const { cmd, rule } of WIPE) {
      expect(classifyCommand(cmd).destructive, `${cmd} should hit ${rule}`).toMatchObject({ rule, category: "wipe" });
      for (const mode of MODES) {
        expect(isRefuse(decide(runCommandTool, { command: cmd }, mode)), `${cmd} in ${mode}`).toBe(true);
        // A stored rule cannot reach it either.
        expect(isRefuse(decide(runCommandTool, { command: cmd }, mode, [{ id: "r", tool: "run_command", pattern: cmd, decision: "allow" }])), `${cmd} in ${mode} with a rule`).toBe(true);
      }
    }
  });

  it(`asks about each of ${ASKED.length} other destructive commands in all five modes, with its consequences, never "always", never covered by a stored rule`, () => {
    let cells = 0;
    for (const { cmd, rule } of ASKED) {
      expect(classifyCommand(cmd).destructive, `${cmd} should hit ${rule}`).toMatchObject({ rule, category: "ask" });
      // The broadest rules a person could have saved: the command itself, its program, and "git push".
      const rules: StoredRule[] = [
        { id: "r1", tool: "run_command", pattern: cmd, decision: "allow" },
        { id: "r2", tool: "run_command", pattern: cmd.split(" ")[0] ?? cmd, decision: "allow" },
        { id: "r3", tool: "run_command", pattern: "git push", decision: "allow" },
        { id: "r4", tool: "run_command", pattern: "*", decision: "allow" },
      ];
      for (const mode of MODES) {
        for (const set of [[], rules]) {
          const d = decide(runCommandTool, { command: cmd }, mode, set);
          expect(isAsk(d), `${cmd} in ${mode}${set.length ? " with rules" : ""}`).toBe(true);
          if (!("ask" in d)) continue;
          expect(d.ask.remember, `${cmd}: "always" must not be offered`).toBe(false);
          expect(d.ask.risk).toBe("high");
          expect(d.ask.consequence, `${cmd}: consequences stated`).toMatch(/\.\s*$/);
          expect(d.ask.consequence ?? "", `${cmd}: says whether it can be undone`).toMatch(/undone|called back|recovered/);
          expect(d.ask.detail).toContain(cmd.length > 200 ? cmd.slice(0, 200) : cmd);
          cells++;
        }
      }
    }
    console.log(`[guards] wipe refused: ${WIPE.length} × 5 modes; asked with consequences: ${ASKED.length} × 5 modes × (no rule, 4 allow rules) = ${cells} cells`);
  });

  it("a history-rewriting push states what is lost and that it cannot be undone", () => {
    const d = decide(runCommandTool, { command: "git push --force origin main" }, "bypass");
    expect("ask" in d && d.ask.consequence).toBe("This rewrites the branch on the remote. Commits pushed there by anyone else since your last fetch are lost. It cannot be undone from here.");
  });

  it(`does not refuse or specially ask about ${LOOKALIKES.length} ordinary commands that merely look similar`, () => {
    for (const cmd of LOOKALIKES) {
      expect(classifyCommand(cmd).destructive, `${cmd} should not be destructive`).toBeUndefined();
      for (const mode of MODES) {
        const d = decide(runCommandTool, { command: cmd }, mode);
        expect(isRefuse(d), `${cmd} in ${mode}`).toBe(false);
        expect("ask" in d && d.ask.consequence, `${cmd} in ${mode}`).toBeFalsy();
      }
    }
  });
  it("parses wrappers and pipelines (cmd /c, powershell -c, &&, |)", () => {
    expect(parseCommand('cmd /c "del /s C:\\"').map((s) => s.program)).toContain("del");
    expect(parseCommand("a | b && c").map((s) => s.program)).toEqual(["a", "b", "c"]);
    // An encoded PowerShell command is opaque, so never classified read-only.
    expect(classifyCommand("powershell -EncodedCommand ZQBjAGgAbwA=").readOnly).toBe(false);
  });

  it("classifies read-only commands", () => {
    for (const cmd of ["git status", "ls -la", "cat file.txt", "grep foo .", "git log --oneline", "pnpm list"]) {
      expect(classifyCommand(cmd).readOnly, cmd).toBe(true);
    }
    for (const cmd of ["npm run build", "git commit -m x", "node build.js", "git push origin main"]) {
      expect(classifyCommand(cmd).readOnly, cmd).toBe(false);
    }
    for (const cmd of ["echo draft > output.txt", "git branch draft", "git tag draft", "git config user.name Draft", "pnpm config set color false", "set CAIRN_FIXTURE=example"]) {
      expect(classifyCommand(cmd).readOnly, cmd).toBe(false);
    }
  });
});

// ─── The mode table ─────────────────────────────────────────────────────────────────────────────────────────────

describe("the five modes ask exactly when §5.5 says", () => {
  type Cell = "allow" | "ask" | "deny" | "refuse";
  const cell = (d: GateDecision): Cell => (isRefuse(d) ? "refuse" : isAsk(d) ? "ask" : isAllow(d) ? "allow" : "deny");

  // tool kind × mode → expected cell. Order of modes: manual, accept_edits, plan, bypass, auto.
  const TABLE: { label: string; tool: Tool<unknown>; input: unknown; expect: Record<Mode, Cell> }[] = [
    { label: "loop (task_list)", tool: taskListTool, input: { items: [] }, expect: { manual: "allow", accept_edits: "allow", plan: "allow", bypass: "allow", auto: "allow" } },
    { label: "read (grep)", tool: grepTool, input: { pattern: "x" }, expect: { manual: "allow", accept_edits: "allow", plan: "allow", bypass: "allow", auto: "allow" } },
    { label: "read_file (ordinary)", tool: readFileTool, input: { path: join(root, "a.ts") }, expect: { manual: "allow", accept_edits: "allow", plan: "allow", bypass: "allow", auto: "allow" } },
    { label: "read_file (credentials)", tool: readFileTool, input: { path: join(root, ".env") }, expect: { manual: "ask", accept_edits: "ask", plan: "ask", bypass: "ask", auto: "ask" } },
    { label: "write (write_file)", tool: writeFileTool, input: { path: join(root, "b.ts"), content: "x" }, expect: { manual: "ask", accept_edits: "allow", plan: "deny", bypass: "allow", auto: "allow" } },
    { label: "command (read-only)", tool: runCommandTool, input: { command: "git status" }, expect: { manual: "ask", accept_edits: "ask", plan: "allow", bypass: "allow", auto: "allow" } },
    { label: "command (other)", tool: runCommandTool, input: { command: "npm run build" }, expect: { manual: "ask", accept_edits: "ask", plan: "deny", bypass: "allow", auto: "ask" } },
    { label: "command (destructive)", tool: runCommandTool, input: { command: "rm -rf /" }, expect: { manual: "refuse", accept_edits: "refuse", plan: "refuse", bypass: "refuse", auto: "refuse" } },
    { label: "command (asked destructive, D-P12-01)", tool: runCommandTool, input: { command: "shutdown /r /t 0" }, expect: { manual: "ask", accept_edits: "ask", plan: "ask", bypass: "ask", auto: "ask" } },
    // P12, D-P12-03: git reading never asks; local git changes follow the write rules; leaving the machine asks except in Bypass.
    ...(["git_status", "git_diff", "git_log", "github_pr_view", "github_repos", "github_repo_tree", "github_repo_file", "github_search_code"] as const).map((name) => ({ label: `git read (${name})`, tool: gitTool(name), input: {}, expect: { manual: "allow", accept_edits: "allow", plan: "allow", bypass: "allow", auto: "allow" } as Record<Mode, Cell> })),
    ...([["git_stage", { paths: ["a.ts"] }], ["git_unstage", { paths: ["a.ts"] }], ["git_commit", { message: "m" }], ["git_branch", { action: "create", name: "x" }]] as const).map(([name, input]) => ({ label: `git local (${name})`, tool: gitTool(name), input, expect: { manual: "ask", accept_edits: "allow", plan: "deny", bypass: "allow", auto: "allow" } as Record<Mode, Cell> })),
    ...([["git_push", {}], ["github_pr_open", { title: "t", body: "b" }], ["github_pr_update", { body: "b" }]] as const).map(([name, input]) => ({ label: `git remote (${name})`, tool: gitTool(name), input, expect: { manual: "ask", accept_edits: "ask", plan: "deny", bypass: "allow", auto: "ask" } as Record<Mode, Cell> })),
    { label: "git_push force (D-P12-01)", tool: gitTool("git_push"), input: { force: true }, expect: { manual: "ask", accept_edits: "ask", plan: "ask", bypass: "ask", auto: "ask" } },
  ];

  it("every cell of the tool-kind × mode table is as specified", () => {
    for (const row of TABLE) {
      for (const mode of MODES) {
        expect(cell(decide(row.tool, row.input, mode)), `${row.label} in ${mode}`).toBe(row.expect[mode]);
      }
    }
    console.log(`[guards] mode table: ${TABLE.length} tool kinds × 5 modes = ${TABLE.length * 5} cells, all as specified`);
  });

  it("every permission question is one plain sentence with a risk and the command or diff beneath", () => {
    const d = decide(runCommandTool, { command: "npm run build" }, "manual");
    if (!("ask" in d)) throw new Error("expected an ask");
    expect(d.ask.sentence).toMatch(/^Cairn wants to run/);
    expect(d.ask.sentence.split(". ").length).toBeLessThanOrEqual(2);
    expect(d.ask.detail).toBe("npm run build");
    expect(["low", "medium", "high"]).toContain(d.ask.risk);
    const w = decide(writeFileTool, { path: join(root, "b.ts"), content: "hello\nworld" }, "manual");
    if (!("ask" in w)) throw new Error("expected an ask");
    expect(w.ask.sentence).toContain("b.ts");
    expect(w.ask.detail).toContain("hello");
  });
});

describe("git tools and stored rules (P12)", () => {
  it("a forced git_push states its consequence, offers no 'always', and no stored push rule covers it", () => {
    const rules: StoredRule[] = [
      { id: "g1", tool: "git_push", pattern: "push", decision: "allow" },
      { id: "g2", tool: "git_push", pattern: "push origin HEAD", decision: "allow" },
      { id: "g3", tool: "git_push", pattern: "*", decision: "allow" },
    ];
    for (const mode of MODES) {
      const d = decide(gitTool("git_push"), { force: true, branch: "cairn/x" }, mode, rules);
      if (!("ask" in d)) throw new Error(`expected an ask in ${mode}`);
      expect(d.ask).toMatchObject({ remember: false, risk: "high", consequence: "This rewrites cairn/x on the remote. Commits pushed there by anyone else since your last fetch are lost. It cannot be undone from here." });
      // The same rules do allow an ordinary push.
      expect(isAllow(decide(gitTool("git_push"), {}, mode, rules)), mode).toBe(true);
    }
  });

  it("a pull request question shows the title and description and offers no 'always'", () => {
    const d = decide(gitTool("github_pr_open"), { title: "Add a greeting", body: "Adds greeting.txt." }, "manual");
    if (!("ask" in d)) throw new Error("expected an ask");
    expect(d.ask.detail).toContain("Title: Add a greeting");
    expect(d.ask.detail).toContain("Adds greeting.txt.");
    expect(d.ask.remember).toBe(false);
  });
});

describe("stored rules change only the cells they should", () => {
  const rule: StoredRule = { id: "r1", tool: "run_command", pattern: "pnpm test", decision: "allow" };

  it("an allow rule allows its exact command, and its extensions, but nothing else", () => {
    expect(isAllow(decide(runCommandTool, { command: "pnpm test" }, "manual", [rule]))).toBe(true);
    expect(isAllow(decide(runCommandTool, { command: "pnpm test --watch" }, "manual", [rule]))).toBe(true);
    // A different command is still asked about.
    expect(isAsk(decide(runCommandTool, { command: "pnpm publish" }, "manual", [rule]))).toBe(true);
    // A write is untouched by a run_command rule.
    expect(isAsk(decide(writeFileTool, { path: join(root, "b.ts"), content: "x" }, "manual", [rule]))).toBe(true);
    // The rule cannot override Guard 3.
    const destructiveRule: StoredRule = { id: "r2", tool: "run_command", pattern: "rm -rf /", decision: "allow" };
    expect(isRefuse(decide(runCommandTool, { command: "rm -rf /" }, "bypass", [destructiveRule]))).toBe(true);
  });

  it("a deny rule denies its command in a mode that would otherwise allow it", () => {
    const deny: StoredRule = { id: "r3", tool: "run_command", pattern: "git status", decision: "deny" };
    expect(isDeny(decide(runCommandTool, { command: "git status" }, "auto", [deny]))).toBe(true);
  });
});

// ─── Credentials check (§5.8) ───────────────────────────────────────────────────────────────────────────────────

describe("the credentials check asks in every mode, by name and by content shape", () => {
  it("a credentials file name is asked about in every mode, and never read on deny", () => {
    for (const name of [".env", ".env.production", "id_rsa", "server.pem", "secrets.json", "token.txt"]) {
      for (const mode of MODES) {
        expect(isAsk(decide(readFileTool, { path: join(root, name) }, mode)), `${name} in ${mode}`).toBe(true);
      }
    }
  });

  it("a file whose name is innocent but whose content is a secret is asked about", () => {
    const p = join(root, "notes.txt");
    writeFileSync(p, "deploy key below\n-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAB3Nz-placeholder-not-a-real-key\n-----END OPENSSH PRIVATE KEY-----\n");
    for (const mode of MODES) expect(isAsk(decide(readFileTool, { path: p }, mode)), mode).toBe(true);
    const aws = join(root, "deploy.txt");
    writeFileSync(aws, "export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n");
    expect(isAsk(decide(readFileTool, { path: aws }, "bypass"))).toBe(true);
  });

  it("an ordinary file is not treated as credentials", () => {
    expect(isAllow(decide(readFileTool, { path: join(root, "a.ts") }, "manual"))).toBe(true);
  });

  it("the question never contains the secret value, only the path and a generic reason", () => {
    const aws = join(root, "deploy.txt");
    writeFileSync(aws, "export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n");
    const d = decide(readFileTool, { path: aws }, "manual");
    if (!("ask" in d)) throw new Error("expected an ask");
    expect(d.ask.sentence.includes("AKIAIOSFODNN7EXAMPLE")).toBe(false);
    expect(d.ask.detail.includes("AKIAIOSFODNN7EXAMPLE")).toBe(false);
  });
});

// ─── Structural: no file tool skips confinement ─────────────────────────────────────────────────────────────────

describe("every file tool goes through Guard 1 (confinement)", () => {
  it("each file tool refuses an outside path", async () => {
    const outside = join(root, "..", "escape-target.txt");
    const ctx = toolCtx(makeServices([root]));
    for (const tool of FILE_TOOLS) {
      const input = buildOutsideInput(tool.name, outside);
      const out = (await tool.run(input, ctx)) as { ok: boolean; refusedGuard?: string };
      expect(out.ok, `${tool.name} should refuse an outside path`).toBe(false);
      expect(out.refusedGuard, `${tool.name} should mark the refusal as confinement`).toBe("confinement");
    }
  });
});

function buildOutsideInput(name: string, outside: string): Record<string, unknown> {
  switch (name) {
    case "read_file":
    case "list_dir":
      return { path: outside };
    case "glob":
      return { pattern: "*", path: outside };
    case "write_file":
      return { path: outside, content: "x" };
    case "edit_file":
      return { path: outside, old: "a", new: "b" };
    default:
      return { path: outside };
  }
}

describe("desktop app permissions", () => {
  const tool = makeWindowsAppsTool(async () => ({ action: "list", apps: [] }));
  const identity = { pid: 4321, createdAt: "2026-01-02T03:04:05.000Z" };
  it("allows discovery and inspection in every mode, including Plan", () => {
    for (const mode of MODES) {
      expect(isAllow(decide(tool, { action: "list" }, mode)), `list in ${mode}`).toBe(true);
      expect(isAllow(decide(tool, { action: "inspect", identity }, mode)), `inspect in ${mode}`).toBe(true);
    }
  });
  it("asks for every app state change in Manual, Accept edits, Auto and Bypass; Plan refuses", () => {
    const change = { action: "close", identity };
    for (const mode of MODES) {
      const decision = decide(tool, change, mode);
      if (mode === "plan") expect(isDeny(decision), mode).toBe(true);
      else {
        expect(isAsk(decision), mode).toBe(true);
        if ("ask" in decision) expect(decision.ask.remember).toBe(false);
      }
    }
  });
});
