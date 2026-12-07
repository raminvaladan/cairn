/**
 * Running one check (P8): the confirmed command, in the project's first folder, through the session's shell, with the
 * same short inherited environment as `run_command` plus what package managers need to start (their config folders).
 * `CI=1` keeps test runners out of watch mode and `NO_COLOR` keeps colour codes out of the counts. The whole process
 * tree is ended when the person stops the run or the time limit passes, and that is recorded, never shown as a pass.
 */
import { spawn } from "node:child_process";
import type { ShellInfo } from "@cairn/tools";
import { childEnvironment, killTree } from "@cairn/tools";

/** A check that runs longer than this is stopped (D-P8-03): ten minutes covers a cold build on this laptop. */
export const CHECK_TIMEOUT_MS = 600_000;
/** The setting the loop is built with: the fallback, not a limit someone chose. */
export const DEFAULT_CHECK_TIMEOUT = CHECK_TIMEOUT_MS;
const MAX_CAPTURE = 5_000_000;
/** The longest a check may ever run, whatever its measured time. */
export const CHECK_TIMEOUT_CEILING_MS = 60 * 60_000;

/**
 * The limit for one run of a check (P19 follow-up): ten minutes, or three times what this command took here before,
 * up to an hour. This repository's whole Vitest run takes close to ten minutes on a busy laptop and was killed at the
 * flat limit, mid-run, reported as a failed test run. An explicit limit (tests) wins.
 *
 * The loop passes the setting it was built with, which is {@link DEFAULT_CHECK_TIMEOUT}. Handing that fallback in must
 * not cancel the growth, or a suite of over 200 s is always stopped at ten minutes however often it is measured
 * (found 2026-12-07: Cairn's own `pnpm test` took 674 s and was killed at 600 s). A limit someone really chose is
 * kept as it is.
 */
export function checkTimeoutFor(expectedMs: number | undefined, override?: number): number {
  if (override !== undefined && override !== DEFAULT_CHECK_TIMEOUT) return override;
  if (expectedMs === undefined || !Number.isFinite(expectedMs)) return CHECK_TIMEOUT_MS;
  return Math.min(CHECK_TIMEOUT_CEILING_MS, Math.max(CHECK_TIMEOUT_MS, Math.round(expectedMs * 3)));
}

/** The line a check stopped at its time limit starts with, so nobody reads it as a failing test. */
export function timeoutWords(limitMs: number): string {
  return `[This check was stopped by Cairn after ${Math.round(limitMs / 60_000)} min, its time limit: this is not a test failure. The output below ends where it was stopped.]`;
}

/** Beyond `run_command`'s list: where npm, pnpm and yarn keep their own config and caches on Windows. */
const EXTRA_ENV = ["APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"];

export interface CheckRun {
  exitCode: number;
  output: string;
  durationMs: number;
  stopped?: "cancelled" | "timeout";
}

export function checkEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  // Only `commandEnv` is read: the app's own variables are never handed to a check either.
  const env = childEnvironment({ commandEnv: {} } as unknown as Parameters<typeof childEnvironment>[0], source);
  for (const key of EXTRA_ENV) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  env["CI"] = "1";
  env["NO_COLOR"] = "1";
  env["FORCE_COLOR"] = "0";
  return env;
}

export function runCheck(o: { command: string; cwd: string; shell: ShellInfo; signal: AbortSignal; timeoutMs?: number; env?: Record<string, string>; onOutput?: (text: string) => void }): Promise<CheckRun> {
  const started = performance.now();
  // An explicit limit wins; the unchanged fallback still grows to three times a measured time (see checkTimeoutFor).
  const timeoutMs = checkTimeoutFor(undefined, o.timeoutMs);
  return new Promise<CheckRun>((resolve) => {
    if (o.signal.aborted) {
      resolve({ exitCode: -1, output: "", durationMs: 0, stopped: "cancelled" });
      return;
    }
    const child = spawn(o.shell.path, o.shell.commandArgs(o.command), { cwd: o.cwd, env: o.env ?? checkEnvironment(), windowsHide: true, detached: process.platform !== "win32" });
    let output = "";
    const append = (b: Buffer): void => {
      const text = b.toString("utf8");
      o.onOutput?.(text);
      if (output.length < MAX_CAPTURE) output += text;
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    let stopped: CheckRun["stopped"];
    const timer = setTimeout(() => {
      stopped = "timeout";
      killTree(child);
    }, timeoutMs);
    const onAbort = (): void => {
      stopped = "cancelled";
      killTree(child);
    };
    o.signal.addEventListener("abort", onAbort, { once: true });
    const done = (exitCode: number, extra = ""): void => {
      clearTimeout(timer);
      o.signal.removeEventListener("abort", onAbort);
      resolve({ exitCode, output: output + extra, durationMs: Math.round(performance.now() - started), ...(stopped ? { stopped } : {}) });
    };
    child.once("error", (e) => done(-1, `\nThe check could not start: ${e.message}`));
    child.once("exit", (code) => done(code ?? -1));
  });
}
