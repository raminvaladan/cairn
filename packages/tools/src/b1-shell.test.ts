// B1: a command that fails in PowerShell itself must not exit 0. Found on NARSIS (Windows PowerShell 5.1 only, the
// default execution policy): `npm` resolves to npm.ps1, the policy refuses it, no native command runs, and the old
// `; exit $LASTEXITCODE` (empty) exited 0, so a check that never ran was reported as passed and the verify loop's card
// lied. Run here with each PowerShell this machine has, a script refused the same way (the policy set for the child
// process only, through PSExecutionPolicyPreference), a cmdlet's error, a native failure and a success.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { detectShell, type ShellInfo } from "./shell.js";

const dir = mkdtempSync(join(tmpdir(), "cairn-b1-shell-"));
writeFileSync(join(dir, "hello.ps1"), "Write-Output 'hello from a script'\n");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The PowerShells this machine has: 7 when it is on PATH, and Windows PowerShell 5.1 (PATH without pwsh). */
function shells(): ShellInfo[] {
  const all = detectShell();
  const path = (process.env["PATH"] ?? process.env["Path"] ?? "").split(delimiter).filter((p) => !/PowerShell[\\/]7/i.test(p));
  const v51 = detectShell({ ...process.env, PATH: path.join(delimiter), Path: path.join(delimiter) });
  return [all, v51].filter((s, i, a) => (s.kind === "pwsh" || s.kind === "powershell") && a.findIndex((x) => x.path === s.path) === i);
}

/**
 * The child's environment: this process's, without any execution policy it inherited, plus `env`. Windows names are
 * case-insensitive, but a copy of the environment is not: inside a vitest worker the inherited name can arrive as
 * `PSEXECUTIONPOLICYPREFERENCE`, and `{ ...process.env, PSExecutionPolicyPreference: "Restricted" }` then holds both,
 * and the child got the inherited one (`Bypass`, from a PowerShell started with `-ExecutionPolicy Bypass`) and ran the
 * script this proof says is refused (LESSONS SP2.4: a proof must not read the machine). Every spelling of a name `env`
 * sets is dropped first.
 */
function cleanEnv(extra: Record<string, string>, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const drop = new Set(["psexecutionpolicypreference", ...Object.keys(extra).map((k) => k.toLowerCase())]);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) if (v !== undefined && !drop.has(k.toLowerCase())) out[k] = v;
  return { ...out, ...extra };
}

const run = (shell: ShellInfo, command: string, env: Record<string, string> = {}) =>
  spawnSync(shell.path, shell.commandArgs(command), { cwd: dir, encoding: "utf8", env: cleanEnv(env), windowsHide: true, timeout: 60_000 });

describe.runIf(process.platform === "win32")("B1 PowerShell's exit code tells the truth", () => {
  const found = shells();
  it(`finds a PowerShell to test (${found.map((s) => s.name).join(", ")})`, () => {
    expect(found.length).toBeGreaterThan(0);
  });
  it("the child's environment holds one spelling of the policy, the one the proof sets, whatever this process inherited", () => {
    const env = cleanEnv({ PSExecutionPolicyPreference: "Restricted" }, { PSEXECUTIONPOLICYPREFERENCE: "Bypass", PATH: "x" });
    expect(Object.entries(env).filter(([k]) => /^psexecutionpolicypreference$/i.test(k))).toEqual([["PSExecutionPolicyPreference", "Restricted"]]);
    expect(cleanEnv({}, { psExecutionPolicyPreference: "Bypass", PATH: "x" })).toEqual({ PATH: "x" });
  });
  for (const shell of found) {
    it(`${shell.name}: a script the execution policy refuses exits 1, not 0`, () => {
      const r = run(shell, ".\\hello.ps1", { PSExecutionPolicyPreference: "Restricted" });
      expect(r.stdout).not.toContain("hello from a script");
      expect(r.status).toBe(1);
      // The same script allowed: it runs and exits 0.
      const ok = run(shell, ".\\hello.ps1", { PSExecutionPolicyPreference: "Bypass" });
      expect(ok.stdout).toContain("hello from a script");
      expect(ok.status).toBe(0);
    }, 60_000);
    it(`${shell.name}: a cmdlet's error exits 1; a native command's own code is kept; a success exits 0`, () => {
      expect(run(shell, "Get-Item 'no-such-file-b1'").status).toBe(1);
      expect(run(shell, "cmd /c exit 3").status).toBe(3);
      expect(run(shell, "cmd /c exit 0").status).toBe(0);
      expect(run(shell, "Write-Output fine").status).toBe(0);
      // A native failure followed by a success that sets no code keeps the failure's code, as before.
      expect(run(shell, "cmd /c exit 4; Write-Output after").status).toBe(4);
    }, 60_000);
  }
  it("the 5.1 shell exists where Windows has it", () => {
    expect(dirname(found.at(-1)!.path)).toMatch(/PowerShell/i);
  });
});

describe("B1 the person's execution policy reaches Cairn's commands", () => {
  it("childEnvironment passes PSExecutionPolicyPreference when the person set it, and never adds it", async () => {
    const { childEnvironment } = await import("./run-command.js");
    const services = { commandEnv: {} } as unknown as Parameters<typeof childEnvironment>[0];
    expect(childEnvironment(services, { PATH: "x", PSExecutionPolicyPreference: "RemoteSigned" })["PSExecutionPolicyPreference"]).toBe("RemoteSigned");
    expect(childEnvironment(services, { PATH: "x" })).not.toHaveProperty("PSExecutionPolicyPreference");
  });
});
