/**
 * Session worktrees (brief §6.5, P11). A folder with the Worktree tick gives each session its own git worktree of that
 * repository, so two sessions can change the same file without touching each other or the person's own checkout.
 *
 * - **Where**: under the app's data folder, `worktrees/<repo>-<hash of its path>/<session name>`, never inside the
 *   person's folder (nothing is added to their checkout but git's own bookkeeping in its `.git`).
 * - **Naming**: the branch is `cairn/<words of the title>-<6 letters>`, readable in `git branch` and stable for the
 *   session's life; the folder has the same last part. Both are recorded in the session's first event.
 * - **Reuse**: when the session runs again its worktree is used as it is; if it is gone (removed, or deleted by hand)
 *   it is made again at the same place from the same branch, or from the commit it started at.
 * - **Clean-up**: `git worktree remove --force`, then the branch is deleted only if it holds no commit beyond the
 *   one it started at; a branch with the session's commits is kept and said so. Nothing outside the worktrees folder
 *   is ever deleted: every removal checks the path is inside it first.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, join, relative, resolve, isAbsolute } from "node:path";
import { git, samePath } from "./git.js";

export interface WorktreeSpec {
  source: string;
  path: string;
  branch: string;
  base: string;
}

/** Lowercase words of a title for a branch name: ascii letters and digits, joined by "-", at most 32 characters. */
export function slugOf(title: string): string {
  const all = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Cut at a word, never inside one ("…-say-hello", not "…-say-hello-worl"), unless one word is longer than the limit.
  let words = all.slice(0, 32);
  if (all.length > 32 && all[32] !== "-" && words.includes("-")) words = words.slice(0, words.lastIndexOf("-"));
  words = words.replace(/-+$/, "");
  return words || "session";
}

/** The folder all of one data directory's worktrees live under. */
export function worktreesRoot(dataDir: string): string {
  return join(dataDir, "worktrees");
}

/** The per-repository folder: readable name plus a short hash of the full path, so two `app` repositories never meet. */
export function repoFolder(dataDir: string, source: string): string {
  const key = (process.platform === "win32" ? resolve(source).toLowerCase() : resolve(source)).replace(/[\\/]+$/, "");
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 8);
  const name = slugOf(basename(key)) || "repo";
  return join(worktreesRoot(dataDir), `${name}-${hash}`);
}

/** True only for a path strictly inside the worktrees folder (the one place clean-up may delete). */
export function insideWorktrees(dataDir: string, path: string): boolean {
  const rel = relative(resolve(worktreesRoot(dataDir)), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Makes the worktree of `source` for a new session. `token` makes the name unique (the session's own letters). */
export async function createWorktree(o: { dataDir: string; source: string; title: string; token: string }): Promise<WorktreeSpec> {
  const head = await git(["rev-parse", "--verify", "HEAD^{commit}"], o.source);
  if (!head.ok) throw new Error(`A worktree of ${o.source} could not be made: it has no commit to start from.`);
  const base = head.stdout.trim();
  const name = `${slugOf(o.title)}-${o.token.slice(-6).toLowerCase()}`;
  let branch = `cairn/${name}`;
  for (let i = 2; (await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], o.source)).ok && i < 100; i++) branch = `cairn/${name}-${i}`;
  const parent = repoFolder(o.dataDir, o.source);
  mkdirSync(parent, { recursive: true });
  let path = join(parent, branch.slice("cairn/".length));
  for (let i = 2; existsSync(path) && i < 100; i++) path = join(parent, `${branch.slice("cairn/".length)}-${i}`);
  const add = await git(["worktree", "add", "-b", branch, path, base], o.source, 120_000);
  if (!add.ok) throw new Error(`A worktree of ${o.source} could not be made: ${firstLine(add.stderr)}`);
  return { source: o.source, path, branch, base };
}

/**
 * Makes sure a session's worktree is there before it runs (reuse). Returns what was done, in a word, so the caller can
 * say it: "kept" (it was there), "restored" (made again from its branch), "rebuilt" (its branch was gone too).
 */
export async function ensureWorktree(dataDir: string, w: WorktreeSpec): Promise<"kept" | "restored" | "rebuilt"> {
  if (existsSync(join(w.path, ".git"))) {
    const top = await git(["rev-parse", "--show-toplevel"], w.path, 10_000);
    if (top.ok && samePath(top.stdout.trim(), w.path)) return "kept";
  }
  if (!existsSync(w.source)) throw new Error(`The folder this session's worktree was made from is gone: ${w.source}.`);
  if (!insideWorktrees(dataDir, w.path)) throw new Error(`The worktree path ${w.path} is not inside Cairn's worktrees folder; it is not made again.`);
  // A worktree folder deleted by hand leaves git's record behind; prune it, and clear a half-made folder of ours.
  await git(["worktree", "prune"], w.source);
  if (existsSync(w.path)) rmSync(w.path, { recursive: true, force: true });
  mkdirSync(repoFolder(dataDir, w.source), { recursive: true });
  const hasBranch = (await git(["show-ref", "--verify", "--quiet", `refs/heads/${w.branch}`], w.source)).ok;
  const add = hasBranch ? await git(["worktree", "add", w.path, w.branch], w.source, 120_000) : await git(["worktree", "add", "-b", w.branch, w.path, w.base], w.source, 120_000);
  if (!add.ok) throw new Error(`This session's worktree could not be made again: ${firstLine(add.stderr)}`);
  return hasBranch ? "restored" : "rebuilt";
}

export interface WorktreeFacts {
  /** Files changed and not committed in the worktree. */
  uncommitted: number;
  /** Commits on the branch beyond the one it started at. */
  commits: number;
  exists: boolean;
}

/** What removing a worktree would lose, for the question the person is asked first. */
export async function worktreeFacts(w: WorktreeSpec): Promise<WorktreeFacts> {
  const exists = existsSync(join(w.path, ".git"));
  const status = exists ? await git(["status", "--porcelain", "--untracked-files=all"], w.path) : undefined;
  const uncommitted = status?.ok ? status.stdout.split("\n").filter((l) => l.trim() !== "").length : 0;
  const count = existsSync(w.source) ? await git(["rev-list", "--count", `${w.base}..refs/heads/${w.branch}`], w.source) : undefined;
  const commits = count?.ok ? Number(count.stdout.trim()) || 0 : 0;
  return { uncommitted, commits, exists };
}

export interface RemovedWorktree {
  path: string;
  branchKept: boolean;
  problems: string[];
}

/** Removes one worktree, and its branch when it holds nothing new. Never deletes anything outside the worktrees folder. */
export async function removeWorktree(dataDir: string, w: WorktreeSpec): Promise<RemovedWorktree> {
  const problems: string[] = [];
  if (!insideWorktrees(dataDir, w.path)) return { path: w.path, branchKept: true, problems: [`${w.path} is not inside Cairn's worktrees folder, so it was left alone.`] };
  const facts = await worktreeFacts(w);
  const sourceThere = existsSync(w.source);
  if (sourceThere) {
    const rm = await git(["worktree", "remove", "--force", "--force", w.path], w.source, 120_000);
    if (!rm.ok && existsSync(w.path)) problems.push(`git could not remove the worktree (${firstLine(rm.stderr)}); its folder was deleted instead.`);
  }
  // Whatever git did, the folder itself goes (it is ours), then git forgets it.
  if (existsSync(w.path)) {
    try {
      rmSync(w.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      problems.push(`The worktree folder ${w.path} could not be deleted: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  let branchKept = true;
  if (sourceThere) {
    await git(["worktree", "prune"], w.source);
    if (facts.commits === 0) {
      const del = await git(["branch", "-D", w.branch], w.source);
      branchKept = !del.ok && (await git(["show-ref", "--verify", "--quiet", `refs/heads/${w.branch}`], w.source)).ok;
    }
  }
  return { path: w.path, branchKept, problems };
}

function firstLine(text: string): string {
  return (text.split("\n").find((l) => l.trim() !== "") ?? "no reason given").replace(/^fatal:\s*/, "").slice(0, 300);
}
