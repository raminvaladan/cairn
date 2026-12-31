/**
 * Git as a child process, for worktrees (P11). Arguments are passed as an array (no shell, nothing parsed from a
 * string), the child gets a short environment with prompts turned off (a credential or editor prompt can never hang
 * the core), and every call is bounded in time.
 */
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
}

const KEEP = ["PATH", "Path", "PATHEXT", "SystemRoot", "windir", "SystemDrive", "ComSpec", "TEMP", "TMP", "HOME", "HOMEDRIVE", "HOMEPATH", "USERPROFILE", "USERNAME", "LANG", "LC_ALL"];

function gitEnv(extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  // P12: an environment's variables reach a git command the way they reach any command (never a CAIRN_* one); the
  // prompt and editor switches below are set after them, so no variable can turn a prompt back on.
  for (const [k, v] of Object.entries(extra)) if (!/^CAIRN_/i.test(k)) env[k] = v;
  for (const k of KEEP) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  env["GIT_TERMINAL_PROMPT"] = "0";
  env["GIT_ASKPASS"] = "";
  env["GCM_INTERACTIVE"] = "never";
  env["GIT_EDITOR"] = "true";
  env["LC_ALL"] = "C";
  return env;
}

/** Runs `git <args>` in `cwd`. Never throws: a missing git or a timeout is an `ok: false` result with plain words. */
export function git(args: readonly string[], cwd: string, timeoutMs = 30_000, extraEnv?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile("git", [...args], { cwd, env: gitEnv(extraEnv), windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
      const err = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
      if (err && err.code === "ENOENT") {
        resolve({ ok: false, stdout: "", stderr: "Git is not installed or not on the PATH.", code: null });
        return;
      }
      resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr).trim(), code: err ? (typeof err.code === "number" ? err.code : null) : 0 });
    });
  });
}

/** A folder path compared the way the platform does (case-insensitively, one separator, on Windows). */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    let r = p;
    try {
      r = realpathSync.native(p);
    } catch {
      // keep as given
    }
    r = r.replace(/[\\/]+/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

export interface RepoProbe {
  git: boolean;
  /** Plain words when a worktree cannot be made from this folder. */
  why?: string;
}

/** A failed Git process alone is not evidence that a branch is unborn. Confirm a failed
 * read once before reporting it, without repeating any worktree mutation. */
export async function readHead(folder: string, run = git): Promise<{ commit: string } | { why: string }> {
  const args = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
  const first = await run(args, folder, 10_000);
  const head = first.ok ? first : await run(args, folder, 10_000);
  if (head.ok && head.stdout.trim()) return { commit: head.stdout.trim() };
  if (first.code === 1 && head.code === 1 && !first.stderr && !head.stderr) {
    return { why: "This repository has no commit yet. Make a first commit, then a worktree can start from it." };
  }
  return { why: "Git could not verify the current commit. Check the repository and try again." };
}

/** Whether a worktree can be made from `folder`: it must be a git repository's top folder with at least one commit. */
export async function probeRepo(folder: string): Promise<RepoProbe> {
  const top = await git(["rev-parse", "--show-toplevel"], folder, 10_000);
  if (!top.ok) {
    if (/not installed/.test(top.stderr)) return { git: false, why: "Git is not installed on this computer, so a worktree cannot be made." };
    return { git: false, why: "This folder is not a git repository, so a session cannot have a worktree of it." };
  }
  if (!samePath(top.stdout.trim(), folder)) return { git: false, why: `This folder is inside a git repository whose top folder is ${top.stdout.trim()}. Add that folder to use a worktree.` };
  const head = await readHead(folder);
  return "why" in head ? { git: false, why: head.why } : { git: true };
}
