/**
 * Git operations on one folder (P12): status, diff, log, stage, unstage, commit, branch and push. Every call goes
 * through the P11 runner (`environments/git.ts`): no shell, prompts and editors off, bounded in time. Arguments are an
 * array, and every path or name the model or the person gives is put after `--` or checked by git itself
 * (`check-ref-format`), so nothing they type is read as an option.
 *
 * The environment's variables reach these git commands the way they reach any command (P11), and every word that
 * comes back is masked with them and with the GitHub token (`Masker`) before it is shown, logged or given to a model.
 */
import type { GitCommit, GitFile, GitStatus } from "@cairn/protocol";
import { git, type GitResult } from "../environments/git.js";
import { Masker } from "../environments/mask.js";

export const MAX_FILES = 5000;
export const MAX_DIFF_CHARS = 1_500_000;

export interface RepoOptions {
  /** The folder the session works in: its worktree when it has one. */
  folder: string;
  /** The environment's variables (P11), handed to git like to any command. */
  env?: Readonly<Record<string, string>>;
  /** Extra environment for a push to the GitHub host only (the token's header, D-P12-05). Never logged. */
  pushEnv?: (remoteUrl: string) => Readonly<Record<string, string>>;
  /** Values to hide in every output besides the variables (the GitHub token). */
  secrets?: readonly string[];
  /** Whether this folder is a Cairn worktree (P11). */
  worktree?: boolean;
  /** The GitHub web host remotes are matched against (`github.com`, or the stand-in in tests). */
  githubHost?: string;
}

export interface ActionOutcome {
  ok: boolean;
  message: string;
}

/** Whether `name` looks like the branch name git would take, checked by git itself. */
export async function validBranchName(name: string, folder: string): Promise<boolean> {
  if (!name || name.startsWith("-")) return false;
  const r = await git(["check-ref-format", "--branch", name], folder, 10_000);
  return r.ok;
}

export class GitRepo {
  readonly folder: string;
  readonly #o: RepoOptions;
  readonly #masker: Masker;

  constructor(options: RepoOptions) {
    this.folder = options.folder;
    this.#o = options;
    const masks: Record<string, string> = { ...(options.env ?? {}) };
    (options.secrets ?? []).forEach((s, i) => {
      if (s) masks[i === 0 ? "the GitHub token" : `secret ${i}`] = s;
    });
    this.#masker = new Masker(masks);
  }

  mask(text: string): string {
    return this.#masker.mask(text);
  }

  async #git(args: readonly string[], timeoutMs = 30_000, extra?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<GitResult> {
    const r = await git(args, this.folder, timeoutMs, { ...(this.#o.env ?? {}), ...(extra ?? {}) }, signal);
    return { ...r, stdout: this.mask(r.stdout), stderr: this.mask(r.stderr) };
  }

  /** Plain words for a failed git call: its own message, without git's "hint:" lines. */
  #words(r: GitResult, what: string): string {
    const text = (r.stderr || r.stdout).split(/\r?\n/).filter((l) => l && !/^hint:/.test(l)).join("\n").trim();
    if (/Author identity unknown|Please tell me who you are/i.test(text)) return `Git does not know who you are in this repository, so it cannot ${what}. Set user.name and user.email in git, then try again.`;
    return `Git could not ${what}: ${text.slice(0, 1500) || `it stopped with code ${r.code ?? "unknown"}`}`;
  }

  async status(): Promise<GitStatus> {
    const empty = (why: string): GitStatus => ({ repo: false, why, folder: this.folder, branch: null, detachedAt: null, unborn: false, upstream: null, ahead: 0, behind: 0, files: [], truncated: false, branches: [], remote: null, worktree: this.#o.worktree ?? false });
    const r = await this.#git(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], 30_000);
    if (!r.ok) {
      if (/not installed/.test(r.stderr)) return empty("Git is not installed on this computer.");
      return empty("This folder is not a git repository.");
    }
    const parsed = parseStatus(r.stdout);
    const [branches, remote] = await Promise.all([this.branches(), this.remote()]);
    return {
      repo: true,
      folder: this.folder,
      branch: parsed.detached ? null : parsed.head,
      detachedAt: parsed.detached && parsed.oid ? parsed.oid.slice(0, 7) : null,
      unborn: parsed.oid === null,
      upstream: parsed.upstream,
      ahead: parsed.ahead,
      behind: parsed.behind,
      files: parsed.files.slice(0, MAX_FILES),
      truncated: parsed.files.length > MAX_FILES,
      branches,
      remote,
      worktree: this.#o.worktree ?? false,
    };
  }

  async branches(): Promise<string[]> {
    const r = await this.#git(["for-each-ref", "--format=%(refname:short)", "refs/heads"], 15_000);
    return r.ok ? r.stdout.split(/\r?\n/).filter(Boolean).slice(0, 2000) : [];
  }

  /** The remote a push goes to: `origin`, else the only remote. With the GitHub repository it maps to (D-P12-06). */
  async remote(): Promise<GitStatus["remote"]> {
    const list = await this.#git(["remote"], 10_000);
    if (!list.ok) return null;
    const names = list.stdout.split(/\r?\n/).filter(Boolean);
    const name = names.includes("origin") ? "origin" : names.length === 1 ? names[0]! : undefined;
    if (!name) return null;
    const url = (await this.#git(["remote", "get-url", name], 10_000)).stdout.trim();
    const mapped = (await this.#git(["config", "--get", "cairn.githubRepo"], 10_000)).stdout.trim();
    const github = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(mapped) ? mapped : githubRepoOf(url, this.#o.githubHost ?? "github.com");
    return { name, url: stripCredentials(url), github };
  }

  async diff(staged: boolean, path?: string): Promise<{ text: string; truncated: boolean }> {
    const args = ["diff", "--no-color", "--no-ext-diff", ...(staged ? ["--cached"] : []), ...(path ? ["--", path] : [])];
    const r = await this.#git(args, 30_000);
    if (!r.ok) return { text: this.#words(r, "show the diff"), truncated: false };
    let text = r.stdout;
    // Untracked files have no diff in git; show them as new files so the person and the model see them.
    if (!staged) {
      const untracked = await this.#git(["ls-files", "--others", "--exclude-standard", "-z", ...(path ? ["--", path] : [])], 15_000);
      for (const f of untracked.stdout.split("\u0000").filter(Boolean).slice(0, 200)) {
        const nd = await this.#git(["diff", "--no-color", "--no-ext-diff", "--no-index", "--", nullDevice(), f], 15_000);
        text += nd.stdout;
      }
    }
    return text.length > MAX_DIFF_CHARS ? { text: `${text.slice(0, MAX_DIFF_CHARS)}\n[… diff cut at ${MAX_DIFF_CHARS} characters …]`, truncated: true } : { text, truncated: false };
  }

  async log(max = 30, range?: string): Promise<GitCommit[]> {
    const r = await this.#git(["log", `-n${Math.min(Math.max(1, max), 500)}`, "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e", ...(range ? [range, "--"] : [])], 30_000);
    if (!r.ok) return [];
    return r.stdout
      .split("\u001e")
      .map((s) => s.replace(/^\r?\n/, ""))
      .filter(Boolean)
      .map((line) => {
        const [sha = "", short = "", author = "", date = "", subject = ""] = line.split("\u001f");
        return { sha, short, author: author.slice(0, 400), date, subject: subject.slice(0, 2000) };
      })
      .filter((c) => /^[0-9a-f]{40,64}$/.test(c.sha));
  }

  async stage(paths: readonly string[]): Promise<ActionOutcome> {
    if (paths.length === 0) return { ok: false, message: "Nothing to stage." };
    const r = await this.#git(["add", "-A", "--", ...paths], 60_000);
    return r.ok ? { ok: true, message: `Staged ${count(paths.length, "file")}.` } : { ok: false, message: this.#words(r, "stage those files") };
  }

  async unstage(paths: readonly string[]): Promise<ActionOutcome> {
    if (paths.length === 0) return { ok: false, message: "Nothing to unstage." };
    const head = await this.#git(["rev-parse", "--verify", "--quiet", "HEAD"], 10_000);
    const r = head.ok ? await this.#git(["restore", "--staged", "--", ...paths], 60_000) : await this.#git(["rm", "--cached", "-r", "-q", "--", ...paths], 60_000);
    return r.ok ? { ok: true, message: `Unstaged ${count(paths.length, "file")}.` } : { ok: false, message: this.#words(r, "unstage those files") };
  }

  async commit(message: string): Promise<ActionOutcome & { sha?: string }> {
    const text = message.trim();
    if (!text) return { ok: false, message: "A commit needs a message." };
    const staged = await this.#git(["diff", "--cached", "--quiet"], 15_000);
    if (staged.ok) return { ok: false, message: "Nothing is staged, so there is nothing to commit. Stage the changes to commit first." };
    // The message goes in as an argument (no editor, no shell); git's own hooks run as they would for the person.
    const r = await this.#git(["commit", "-m", text], 120_000);
    if (!r.ok) return { ok: false, message: this.#words(r, "commit") };
    const sha = (await this.#git(["rev-parse", "HEAD"], 10_000)).stdout.trim();
    return { ok: true, message: `Committed ${sha.slice(0, 7)}: ${text.split(/\r?\n/)[0]!.slice(0, 200)}`, sha };
  }

  async branch(action: "create" | "switch", name: string): Promise<ActionOutcome> {
    if (!(await validBranchName(name, this.folder))) return { ok: false, message: `"${name.slice(0, 200)}" is not a name git accepts for a branch.` };
    // In a worktree (P11), a branch another worktree holds is refused by git itself, in its own words.
    const r = action === "create" ? await this.#git(["switch", "-c", name], 30_000) : await this.#git(["switch", name], 30_000);
    if (!r.ok) return { ok: false, message: this.#words(r, action === "create" ? `create the branch ${name}` : `switch to ${name}`) };
    return { ok: true, message: action === "create" ? `Created the branch ${name} and switched to it.` : `Switched to ${name}.` };
  }

  /**
   * Pushes the current branch to its remote and sets the upstream. `force` uses `--force-with-lease` (never a bare
   * `--force`): it still rewrites history, so the permission gate asks for it in every mode with its consequences
   * (D-P12-01), and it is only reached after a yes.
   */
  async push(options: { remote?: string; branch?: string; force?: boolean; signal?: AbortSignal } = {}): Promise<ActionOutcome> {
    const st = await this.status();
    if (!st.repo) return { ok: false, message: st.why ?? "This folder is not a git repository." };
    const branch = options.branch ?? st.branch;
    if (!branch) return { ok: false, message: "HEAD is not on a branch, so there is nothing to push. Create or switch to a branch first." };
    if (st.unborn) return { ok: false, message: "This branch has no commit yet. Commit first, then push." };
    if (!(await validBranchName(branch, this.folder))) return { ok: false, message: `"${branch.slice(0, 200)}" is not a branch name git accepts.` };
    const remote = options.remote ?? st.remote?.name;
    if (!remote) return { ok: false, message: "This repository has no remote to push to." };
    if (!/^[A-Za-z0-9_.\-/]+$/.test(remote) || remote.startsWith("-")) return { ok: false, message: `"${remote.slice(0, 200)}" is not a remote name.` };
    const url = (await this.#git(["remote", "get-url", remote], 10_000)).stdout.trim();
    if (!url) return { ok: false, message: `This repository has no remote called ${remote}.` };
    const extra = this.#o.pushEnv?.(url) ?? {};
    const args = ["push", "--porcelain", "-u", ...(options.force ? ["--force-with-lease"] : []), remote, `refs/heads/${branch}:refs/heads/${branch}`];
    const r = await this.#git(args, 180_000, extra, options.signal);
    if (!r.ok) {
      if (/rejected|non-fast-forward|fetch first/i.test(`${r.stdout}\n${r.stderr}`)) return { ok: false, message: `The remote has commits this branch does not, so git refused the push (it would have lost them). Pull or rebase first. ${this.#words(r, "push").slice(0, 600)}` };
      return { ok: false, message: this.#words(r, `push ${branch} to ${remote}`) };
    }
    return { ok: true, message: `${options.force ? "Force-pushed" : "Pushed"} ${branch} to ${remote}.` };
  }

  /** The commit HEAD points at, or null. */
  async head(): Promise<string | null> {
    const r = await this.#git(["rev-parse", "--verify", "--quiet", "HEAD"], 10_000);
    return r.ok ? r.stdout.trim() : null;
  }

  /** The remote's default branch as the remote names it (`origin/HEAD` → `main`), or the first of main/master that exists. */
  async defaultBase(remote: string): Promise<string | null> {
    const sym = await this.#git(["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`], 10_000);
    if (sym.ok && sym.stdout.trim()) return sym.stdout.trim().replace(`${remote}/`, "");
    for (const b of ["main", "master"]) {
      const r = await this.#git(["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${b}`], 10_000);
      if (r.ok) return b;
    }
    for (const b of ["main", "master"]) {
      const r = await this.#git(["rev-parse", "--verify", "--quiet", `refs/heads/${b}`], 10_000);
      if (r.ok) return b;
    }
    return null;
  }

  /** `git diff --stat base...HEAD` (remote-tracking base first), for a pull request's draft. */
  async diffStat(base: string, remote: string | undefined): Promise<string> {
    for (const ref of [remote ? `refs/remotes/${remote}/${base}` : undefined, `refs/heads/${base}`]) {
      if (!ref) continue;
      const ok = await this.#git(["rev-parse", "--verify", "--quiet", ref], 10_000);
      if (ok.ok) return (await this.#git(["diff", "--stat", "--no-color", `${ref}...HEAD`, "--"], 30_000)).stdout;
    }
    return "";
  }

  /** The branch's commits not on `base` (remote-tracking first, else the local branch), newest first. */
  async commitsSince(base: string, remote: string | undefined): Promise<GitCommit[]> {
    for (const ref of [remote ? `refs/remotes/${remote}/${base}` : undefined, `refs/heads/${base}`]) {
      if (!ref) continue;
      const ok = await this.#git(["rev-parse", "--verify", "--quiet", ref], 10_000);
      if (ok.ok) return this.log(250, `${ref}..HEAD`);
    }
    return this.log(50);
  }
}

function count(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

function nullDevice(): string {
  return process.platform === "win32" ? "NUL" : "/dev/null";
}

/** `https://user:secret@host/x` → `https://host/x`: a remote URL is shown, never a credential written into it. */
export function stripCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]+@/i, "$1");
}

/** The GitHub `owner/repo` a remote URL points at on `host`, or null (D-P12-06). */
export function githubRepoOf(url: string, host: string): string | null {
  const h = host.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const esc = h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m =
    new RegExp(`^(?:https?|ssh|git)://(?:[^@/]+@)?${esc}(?::\\d+)?/([^/]+)/([^/]+?)(?:\\.git)?/?$`, "i").exec(url) ??
    new RegExp(`^(?:[^@/]+@)?${esc}:([^/]+)/([^/]+?)(?:\\.git)?/?$`, "i").exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
}

interface ParsedStatus {
  oid: string | null;
  head: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFile[];
}

/** Parses `git status --porcelain=v2 --branch -z`. */
export function parseStatus(raw: string): ParsedStatus {
  const out: ParsedStatus = { oid: null, head: null, detached: false, upstream: null, ahead: 0, behind: 0, files: [] };
  const parts = raw.split("\u0000");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (!p) continue;
    if (p.startsWith("# ")) {
      const [, key, ...rest] = p.split(" ");
      const value = rest.join(" ");
      if (key === "branch.oid") out.oid = value === "(initial)" ? null : value;
      else if (key === "branch.head") {
        out.detached = value === "(detached)";
        out.head = out.detached ? null : value;
      } else if (key === "branch.upstream") out.upstream = value;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) {
          out.ahead = Number(m[1]);
          out.behind = Number(m[2]);
        }
      }
      continue;
    }
    const kind = p[0];
    if (kind === "?") {
      out.files.push({ path: p.slice(2), index: "?", worktree: "?", staged: false, unstaged: true, untracked: true, conflicted: false });
      continue;
    }
    if (kind === "!") continue;
    const fields = p.split(" ");
    const xy = fields[1] ?? "..";
    const index = xy[0] ?? ".";
    const worktree = xy[1] ?? ".";
    if (kind === "1") {
      out.files.push({ path: fields.slice(8).join(" "), index, worktree, staged: index !== ".", unstaged: worktree !== ".", untracked: false, conflicted: false });
    } else if (kind === "2") {
      const from = parts[i + 1] ?? "";
      i++;
      out.files.push({ path: fields.slice(9).join(" "), from, index, worktree, staged: index !== ".", unstaged: worktree !== ".", untracked: false, conflicted: false });
    } else if (kind === "u") {
      out.files.push({ path: fields.slice(10).join(" "), index, worktree, staged: false, unstaged: true, untracked: false, conflicted: true });
    }
  }
  return out;
}
