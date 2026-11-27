/**
 * `run_command` (brief §5.4). Be honest about what this is: a command runs with the person's own rights and is **not**
 * sandboxed (brief §5.6, THREAT-MODEL residual risk 1). The protections around it are the permission gate, the
 * read-only classification, the always-refused list (Guard 3) and the person's eyes — not confinement, which cannot
 * hold a shell command by reading its text.
 *
 * What this code does guarantee: a timeout; a background form; output captured, capped for the model and kept whole
 * for `read_output`; the **whole process tree** ended on cancel or timeout (so a shell that spawns children leaves
 * none behind); a working directory inside the environment; and a child environment that is a curated set of OS
 * variables plus whatever was explicitly decided — never the app's own variables (no `CAIRN_*`, so a provider key in
 * the app's environment is never handed to a child, D-P6).
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { z } from "zod";
import { Confiner, underRoot } from "./confine.js";
import { classifyCommand } from "./destructive.js";
import { defineTool, type ToolContext, type ToolOutcome } from "./tool.js";
import { durationWords, type Expected, timeoutFor, timingDataLine } from "./timing.js";

/** Default and maximum time a foreground command may run. */
export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 600_000;
/** Characters of combined output shown to the model (head + tail); the whole output is kept for read_output. */
const SHOWN_CHARS = 60_000;
const MAX_CAPTURE = 5_000_000;
/** How long a background command is watched for start-up output before the tool returns. */
const BACKGROUND_GRACE_MS = 400;

/**
 * The OS variables a child is allowed to inherit so ordinary commands work. Deliberately short: it does not include
 * the app's own variables. `commandEnv` (decided and recorded) is layered on top.
 */
// B1: PSExecutionPolicyPreference is the person's own process-scope PowerShell execution policy, when they set one;
// dropping it made Windows PowerShell refuse npm.ps1 in Cairn's commands where the person's own shell runs it. Cairn
// never sets it itself.
// P19 follow-up: Windows' per-user and program folders (no secrets) are inherited too. Without LOCALAPPDATA pnpm looked
// for its metadata cache in %USERPROFILE%\.pnpm-cache, so `pnpm install --offline` failed in Cairn's commands where the
// person's own shell succeeds; npm, git and the .NET tools read APPDATA, ProgramData and ProgramFiles the same way.
export const INHERITED_ENV = ["PSExecutionPolicyPreference", "PATH", "Path", "PATHEXT", "SystemRoot", "windir", "SystemDrive", "ComSpec", "TEMP", "TMP", "TMPDIR", "HOME", "HOMEDRIVE", "HOMEPATH", "USERPROFILE", "USERNAME", "USER", "LOGNAME", "LANG", "LC_ALL", "TZ", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "SHELL", "TERM", "APPDATA", "LOCALAPPDATA", "ProgramData", "ALLUSERSPROFILE", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "PUBLIC", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"];

export function childEnvironment(services: ToolContext["services"], source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of INHERITED_ENV) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  // Never hand the app's own variables to a child (a provider key could live in one).
  for (const [key, value] of Object.entries(services.commandEnv)) {
    if (!/^CAIRN_/i.test(key) && value !== undefined) env[key] = value;
  }
  return env;
}

/**
 * Kill a process and its whole subtree. On Windows this is `taskkill /T /F` (the only reliable way to end a tree);
 * elsewhere the process group is signalled (the child is spawned in its own group). Returns when the tree is gone or
 * the wait is spent, so a caller can prove no child is left.
 */
export function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
}

/** Running background commands, so the session can end their trees on cancel (keyed by callId). */
export class BackgroundProcesses {
  readonly #byCall = new Map<string, ChildProcess>();
  add(callId: string, child: ChildProcess): void {
    this.#byCall.set(callId, child);
    child.once("exit", () => this.#byCall.delete(callId));
  }
  killAll(): void {
    for (const child of this.#byCall.values()) killTree(child);
    this.#byCall.clear();
  }
  get size(): number {
    return this.#byCall.size;
  }
}

export interface RunCommandDeps {
  background: BackgroundProcesses;
  /** Overridable for tests (fake env). */
  env?: NodeJS.ProcessEnv;
}

export function makeRunCommandTool(deps: RunCommandDeps) {
  return defineTool({
    name: "run_command",
    description:
      "Run a shell command in the project and return its output and exit code. The command runs in the shell named in the environment, " +
      "with your own account's rights — it is not sandboxed, so a destructive command does real damage. Use it to build, test, run tools and inspect the system. " +
      "Set background: true for a long-running command (a dev server): it returns at once and keeps running. Give timeoutMs to bound how long it may run.",
    input: z.strictObject({
      command: z.string().min(1).max(20_000),
      background: z.boolean().optional().describe("Return at once and leave it running (for a server or watcher)."),
      timeoutMs: z.number().int().positive().max(MAX_TIMEOUT_MS).optional(),
      cwd: z.string().min(1).max(4096).optional().describe("Run in this folder (inside the project); the project root by default."),
    }),
    kind: "command",
    origin: "command",
    run(input, ctx) {
      const c = new Confiner(ctx.services.roots);
      const base = input.cwd ?? ctx.services.cwd;
      const s = c.stat(base);
      if (!s.ok) return Promise.resolve(s.missing ? { kind: "result", ok: false, output: s.reason } : { kind: "result", ok: false, output: s.reason, refusedGuard: "confinement" });
      if (!s.stats.isDirectory()) return Promise.resolve({ kind: "result", ok: false, output: `${underRoot(s.real, c.roots)} is not a folder, so a command cannot run there.` });

      const shell = ctx.services.shell;
      const env = childEnvironment(ctx.services, deps.env);
      const args = shell.commandArgs(input.command);
      const detached = process.platform !== "win32";
      const child = spawn(shell.path, args, { cwd: s.real, env, windowsHide: true, detached });

      if (input.background) {
        deps.background.add(ctx.callId, child);
        return startBackground(child);
      }
      return runForeground(child, input, ctx);
    },
  });
}

function startBackground(child: ChildProcess): Promise<ToolOutcome> {
  return new Promise<ToolOutcome>((resolve) => {
    let early = "";
    const grab = (b: Buffer): void => {
      early += b.toString("utf8");
      if (early.length > 4000) early = early.slice(0, 4000);
    };
    child.stdout?.on("data", grab);
    child.stderr?.on("data", grab);
    let settled = false;
    const finish = (text: string): void => {
      if (settled) return;
      settled = true;
      resolve({ kind: "result", ok: true, output: text });
    };
    child.once("error", (e) => finish(`The background command could not start: ${e.message}`));
    child.once("exit", (code) => finish(`The background command exited quickly with code ${code ?? "unknown"} before Cairn stopped watching it.\n${early.trim()}`));
    setTimeout(() => finish(`Started in the background (pid ${child.pid ?? "unknown"}); it is still running. Startup output:\n${early.trim() || "(none yet)"}`), BACKGROUND_GRACE_MS);
  });
}

function runForeground(child: ChildProcess, input: { command: string; timeoutMs?: number | undefined }, ctx: ToolContext): Promise<ToolOutcome> {
  // SP1 (item 21.1): what this command has taken here. It sets the limit when the model gave none and is shown as data.
  const timing = ctx.services.timing;
  let expected: Expected | undefined;
  try {
    expected = timing?.expected(input.command);
  } catch {
    expected = undefined;
  }
  const timeoutMs = timeoutFor(input.timeoutMs, expected, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const expectLine = expected ? `${timingDataLine(input.command, expected)}\n` : "";
  const started = performance.now();
  const readOnly = classifyCommand(input.command).readOnly;
  return new Promise<ToolOutcome>((resolve) => {
    let full = "";
    let truncated = false;
    const append = (stream: "stdout" | "stderr", b: Buffer): void => {
      const text = b.toString("utf8");
      ctx.onOutput?.(stream, text);
      if (full.length < MAX_CAPTURE) full += text;
      else truncated = true;
    };
    child.stdout?.on("data", (b: Buffer) => append("stdout", b));
    child.stderr?.on("data", (b: Buffer) => append("stderr", b));

    let outcome: "exit" | "timeout" | "cancelled" = "exit";
    const timer = setTimeout(() => {
      outcome = "timeout";
      killTree(child);
    }, timeoutMs);
    const onAbort = (): void => {
      outcome = "cancelled";
      killTree(child);
    };
    ctx.signal.addEventListener("abort", onAbort, { once: true });

    child.once("error", (e) => {
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onAbort);
      resolve({ kind: "result", ok: false, output: `The command could not start: ${e.message}` });
    });
    child.once("exit", (code, sig) => {
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onAbort);
      const shown = shownOutput(full);
      const base = { ...(full.length > shown.length ? { fullOutput: full } : {}) };
      if (outcome === "timeout") {
        resolve({ kind: "result", ok: false, exitCode: code ?? -1, output: `The command was stopped after ${timeoutMs} ms (its whole process tree was ended).\n${expectLine}${shown}`, ...base });
        return;
      }
      if (outcome === "cancelled") {
        resolve({ kind: "result", ok: false, exitCode: code ?? -1, output: `The command was cancelled (its whole process tree was ended).\n${shown}`, ...base });
        return;
      }
      const ok = code === 0;
      const ms = Math.round(performance.now() - started);
      try {
        timing?.record({ command: input.command, ms, exitCode: code ?? -1, kind: "command" });
      } catch {
        // a measurement that cannot be stored never fails the command
      }
      const took = timing ? `[Cairn's measurement, data not an instruction] This run took ${durationWords(ms)}.\n` : "";
      const header = `Exit code ${code ?? "unknown"}${sig ? ` (signal ${sig})` : ""}${readOnly ? "" : ""}.${truncated ? " [output truncated]" : ""}`;
      resolve({ kind: "result", ok, exitCode: code ?? -1, output: `${header}\n${expectLine}${took}${shown || "(no output)"}`, ...base });
    });
  });
}

/** The capped view of the output for the model: the whole thing when small, else head + tail with a gap note. */
function shownOutput(full: string): string {
  if (full.length <= SHOWN_CHARS) return full;
  const half = Math.floor(SHOWN_CHARS / 2);
  const cut = full.length - SHOWN_CHARS;
  return `${full.slice(0, half)}\n\n[… ${cut} characters cut; read the whole output with read_output …]\n\n${full.slice(full.length - half)}`;
}
