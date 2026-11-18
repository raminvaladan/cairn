/**
 * Which shell `run_command` runs a command in, detected once and told to the model (brief §5.4). Weak models write
 * commands for whatever shell they assume; telling them the real one, and running in exactly that one, keeps the tool
 * description and what actually runs in step (tested).
 *
 * Windows is the first platform (brief §7): PowerShell is the primary shell on the reference machine, so the order is
 * pwsh (PowerShell 7) if present, then Windows PowerShell, then `cmd.exe` as the last resort. On anything else the
 * person's `$SHELL` is used, or `/bin/sh`. Detection reads the filesystem and PATH only — it starts no process.
 */
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

export type ShellKind = "pwsh" | "powershell" | "cmd" | "posix";

export interface ShellInfo {
  kind: ShellKind;
  /** The absolute path to the shell executable. */
  path: string;
  /** A human name for the environment block ("PowerShell 7 (pwsh)"). */
  name: string;
  /** How to invoke a one-line command: the shell path followed by these arguments, then the command string. */
  commandArgs(command: string): string[];
}

/** Find an executable by name on PATH (with the platform's executable extensions). Returns the first hit. */
function onPath(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const dirs = (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name.endsWith(ext.toLowerCase()) || name.toUpperCase().endsWith(ext) ? name : name + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function windowsPowerShell(env: NodeJS.ProcessEnv): string | undefined {
  const root = env["SystemRoot"] ?? env["windir"] ?? "C:\\Windows";
  const candidate = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return existsSync(candidate) ? candidate : onPath("powershell.exe", env);
}

/**
 * Detect the shell for this machine. `env` and the platform are injectable so the choice is deterministic in tests on
 * any host.
 */
export function detectShell(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): ShellInfo {
  if (platform === "win32") {
    const pwsh = onPath("pwsh.exe", env);
    if (pwsh) return powershellInfo("pwsh", pwsh, "PowerShell 7 (pwsh)");
    const wps = windowsPowerShell(env);
    if (wps) return powershellInfo("powershell", wps, "Windows PowerShell (powershell.exe)");
    const cmd = env["ComSpec"] ?? "C:\\Windows\\System32\\cmd.exe";
    return {
      kind: "cmd",
      path: cmd,
      name: "Windows Command Prompt (cmd.exe)",
      // /d skips AutoRun, /s keeps the quoting rules simple, /c runs the command and exits.
      commandArgs: (command) => ["/d", "/s", "/c", command],
    };
  }
  const sh = env["SHELL"] && existsSync(env["SHELL"]) ? (env["SHELL"] as string) : "/bin/sh";
  return { kind: "posix", path: sh, name: `POSIX shell (${sh})`, commandArgs: (command) => ["-c", command] };
}

/** B1: what follows the person's command in PowerShell, so its exit code tells the truth (see powershellInfo). */
export const EXIT_CODE = "$__cairnOk = $?; $__cairnCode = $LASTEXITCODE; if ($__cairnCode) { exit $__cairnCode } elseif (-not $__cairnOk) { exit 1 } else { exit 0 }";

function powershellInfo(kind: "pwsh" | "powershell", path: string, name: string): ShellInfo {
  return {
    kind,
    path,
    name,
    // -NoProfile: the person's profile script never runs (it could change behaviour or be slow); -NonInteractive and
    // -Command run the one command, parsed as a script. The exit code is the last native command's (git, node, pnpm…),
    // which PowerShell otherwise reports as 0/1, so the model sees the real code. B1: when no native command set one
    // and the command failed in PowerShell itself (a script the execution policy refuses, as `npm` is on a Windows
    // PowerShell 5.1 with the default policy; a cmdlet's error), the code is 1. Before, `exit $LASTEXITCODE` with
    // nothing in it was `exit 0`, and a check that never ran was reported as passed (found on NARSIS).
    commandArgs: (command) => ["-NoProfile", "-NonInteractive", "-Command", `${command}; ${EXIT_CODE}`],
  };
}

/** The sentence the environment block and the tool descriptions use to name the shell to the model. */
export function shellLine(shell: ShellInfo): string {
  return `Commands run in ${shell.name}. Write run_command commands for that shell.`;
}
