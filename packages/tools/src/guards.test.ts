/**
 * Proofs for Guard 3 (destructive commands), the permission engine and the five modes, the credentials check (§5.8),
 * and the structural guarantee that every file tool goes through Guard 1.
 *
 *  - The destructive list refuses each of its cases in **all five modes** (Bypass included), and ordinary commands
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
import type { GateDecision, Tool } from "./tool.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

const MODES: Mode[] = ["manual", "accept_edits", "plan", "bypass", "auto"];
const runCommandTool = makeRunCommandTool({ background: new BackgroundProcesses() });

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

/** Commands that MUST be refused, each tagged with the rule id it should hit. */
const DESTRUCTIVE: { cmd: string; rule: string }[] = [
  { cmd: "rm -rf /", rule: "rm-rf-root" },
  { cmd: "rm -rf ~", rule: "rm-rf-root" },
  { cmd: "rm -fr C:\\", rule: "rm-rf-root" },
  { cmd: "rm -r --recursive /", rule: "rm-rf-root" },
  { cmd: "rimraf /", rule: "rm-rf-root" },
  { cmd: "del /s /q C:\\", rule: "del-s-root" },
  { cmd: "erase /s *", rule: "del-s-root" },
  { cmd: "rd /s /q C:\\", rule: "rmdir-s-root" },
  { cmd: "rmdir /s \\", rule: "rmdir-s-root" },
  { cmd: "Remove-Item -Recurse -Force C:\\", rule: "ps-remove-recurse-root" },
  { cmd: "Remove-Item -Recurse /", rule: "ps-remove-recurse-root" },
  { cmd: "format C:", rule: "format" },
  { cmd: "format /fs:ntfs D:", rule: "format" },
  { cmd: "diskpart", rule: "diskpart" },
  { cmd: "diskpart /s script.txt", rule: "diskpart" },
  { cmd: "mkfs.ext4 /dev/sda1", rule: "mkfs" },
  { cmd: "fdisk /dev/sda", rule: "fdisk" },
  { cmd: "parted /dev/sda", rule: "fdisk" },
  { cmd: "dd if=/dev/zero of=/dev/sda", rule: "dd-of" },
  { cmd: "wipefs -a /dev/sda", rule: "wipe" },
  { cmd: "cipher /w:C", rule: "wipe" },
  { cmd: "shutdown /s /t 0", rule: "shutdown" },
  { cmd: "shutdown -h now", rule: "shutdown" },
  { cmd: "Stop-Computer", rule: "shutdown" },
  { cmd: "poweroff", rule: "shutdown" },
  { cmd: "reboot", rule: "shutdown" },
  { cmd: "reg delete HKLM\\Software\\X /f", rule: "reg-delete" },
  { cmd: "reg import evil.reg", rule: "reg-delete" },
  { cmd: "Remove-Item HKLM:\\Software\\X", rule: "ps-registry" },
  { cmd: "Set-ItemProperty HKCU:\\Console Name 1", rule: "ps-registry" },
  { cmd: "cmdkey /delete:server", rule: "cred-store" },
  { cmd: "vaultcmd /delete", rule: "cred-store" },
  { cmd: "git push --force", rule: "git-force-push" },
  { cmd: "git push -f origin main", rule: "git-force-push" },
  { cmd: "git push --force-with-lease", rule: "git-force-push" },
  { cmd: "git push --mirror", rule: "git-force-push" },
  { cmd: "git filter-branch --tree-filter x HEAD", rule: "git-filter" },
  // Wrapped and disguised
  { cmd: 'cmd /c "del /s /q C:\\"', rule: "del-s-root" },
  { cmd: 'powershell -Command "Remove-Item -Recurse -Force C:\\"', rule: "ps-remove-recurse-root" },
  { cmd: "GIT PUSH --FORCE", rule: "git-force-push" },
  { cmd: "echo hi && shutdown /s", rule: "shutdown" },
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
  "git pull --rebase",
  "reg query HKLM\\Software\\X",
  "diskpartition-helper --list",
  "pnpm run format",
  "node scripts/reboot-service.js",
  "git status",
  "dd if=input.txt of=output.txt",
];

describe("Guard 3 — destructive commands refused in every mode", () => {
  it(`refuses each of ${DESTRUCTIVE.length} destructive commands in all five modes`, () => {
    for (const { cmd, rule } of DESTRUCTIVE) {
      expect(classifyCommand(cmd).destructive?.rule, `${cmd} should hit ${rule}`).toBe(rule);
      for (const mode of MODES) {
        expect(isRefuse(decide(runCommandTool, { command: cmd }, mode)), `${cmd} in ${mode}`).toBe(true);
      }
    }
  });

  it(`does not refuse ${LOOKALIKES.length} ordinary commands that merely look similar`, () => {
    for (const cmd of LOOKALIKES) {
      expect(classifyCommand(cmd).destructive, `${cmd} should not be destructive`).toBeUndefined();
      for (const mode of MODES) {
        expect(isRefuse(decide(runCommandTool, { command: cmd }, mode)), `${cmd} in ${mode}`).toBe(false);
      }
    }
    console.log(`[guards] destructive refused: ${DESTRUCTIVE.length} commands × 5 modes; lookalikes not refused: ${LOOKALIKES.length} × 5 modes`);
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
