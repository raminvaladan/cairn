/**
 * Git and GitHub as model tools (P12), behind the permission gate (`permission.ts`, D-P12-03):
 *  - reading — `git_status`, `git_diff`, `git_log`, `github_pr_view`, and the repository readers `github_repos`,
 *    `github_repo_tree`, `github_repo_file`, `github_search_code` (any repository the account reaches) — never asks;
 *  - `git_stage`, `git_unstage`, `git_commit`, `git_branch` follow the mode's write rules;
 *  - `git_push`, `github_pr_open`, `github_pr_update` leave the machine: they ask in every mode but Bypass;
 *  - `git_push` with `force` rewrites history on the remote: asked in every mode, Bypass included, with its
 *    consequences, never covered by a stored rule (D-P12-01).
 *
 * They work in the session's folder (its worktree when it has one) and push the session's branch. The core runs git
 * with no shell; nothing here builds a command string. Descriptions are written for the weakest tier.
 */
import { z } from "zod";
import { defineTool, type Tool, type ToolContext, type ToolOutcome } from "./tool.js";

const pathList = z.array(z.string().min(1).max(4096)).min(1).max(500);

async function viaHost(name: string, input: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  const host = ctx.services.git;
  if (!host) return { kind: "result", ok: false, output: "Git is not available in this session." };
  const r = await host.call(name, input, ctx.signal);
  return { kind: "result", ok: r.ok, output: r.output };
}

const make = <I>(name: string, description: string, input: z.ZodType<I>): Tool<unknown> =>
  defineTool<I>({ name, description, input, kind: "git", origin: "command", run: (i, ctx) => viaHost(name, i, ctx) });

export const GIT_TOOLS: readonly Tool<unknown>[] = [
  make("git_status", "Show the git status of the session's folder: the branch, how far it is ahead of or behind its remote, and which files are changed, staged or new. Use it before committing.", z.strictObject({})),
  make(
    "git_diff",
    "Show the changes as a git diff. staged=false (default) shows changes not yet staged, including new files; staged=true shows what the next commit will contain. Give path to see one file.",
    z.strictObject({ staged: z.boolean().optional(), path: z.string().min(1).max(4096).optional() }),
  ),
  make("git_log", "Show the latest commits of the current branch (newest first): short id, author, date, subject. max is how many (default 20).", z.strictObject({ max: z.number().int().positive().max(200).optional() })),
  make("git_stage", "Stage files for the next commit (git add). paths are relative to the session's folder. A deleted file is staged as deleted.", z.strictObject({ paths: pathList })),
  make("git_unstage", "Take files out of the next commit (they keep their changes on disk).", z.strictObject({ paths: pathList })),
  make("git_commit", "Commit the staged changes with a message. The first line is a short summary; a blank line, then details if useful. Stage first with git_stage.", z.strictObject({ message: z.string().trim().min(1).max(20_000) })),
  make("git_branch", "Create a branch and switch to it (action=create), or switch to an existing branch (action=switch).", z.strictObject({ action: z.enum(["create", "switch"]), name: z.string().trim().min(1).max(250) })),
  make(
    "git_push",
    "Push the session's current branch to its remote (origin by default) and set it as upstream. The person is asked first. Never set force unless the person asked for it: force rewrites history on the remote and can erase other people's commits.",
    z.strictObject({ remote: z.string().min(1).max(200).optional(), force: z.boolean().optional() }),
  ),
  make(
    "github_repos",
    "List the GitHub repositories the person's Cairn GitHub account can open (their own, ones shared with them, and their organisations'), newest first. The first line says which account is signed in to Cairn. query keeps only names that contain it. Use it to find another repository, such as a site or service this project works with.",
    z.strictObject({ query: z.string().trim().min(1).max(200).optional(), max: z.number().int().positive().max(300).optional() }),
  ),
  make(
    "github_repo_tree",
    "List the files and folders of any repository from github_repos, read on GitHub (nothing is downloaded). repo is owner/name. ref is a branch, tag or commit (default: the repository's default branch). path lists only that folder.",
    z.strictObject({ repo: z.string().trim().min(3).max(200), ref: z.string().trim().min(1).max(250).optional(), path: z.string().trim().min(1).max(1000).optional() }),
  ),
  make(
    "github_repo_file",
    "Read one text file of any repository from github_repos, on GitHub. repo is owner/name, path is the file's path in it (as github_repo_tree shows), ref is a branch, tag or commit (default: the default branch).",
    z.strictObject({ repo: z.string().trim().min(3).max(200), path: z.string().trim().min(1).max(1000), ref: z.string().trim().min(1).max(250).optional() }),
  ),
  make(
    "github_search_code",
    "Search code on GitHub and list the files that match. Give repo (owner/name) to search one repository; without it the search covers what the account can see.",
    z.strictObject({ query: z.string().trim().min(1).max(256), repo: z.string().trim().min(3).max(200).optional() }),
  ),
  make("github_pr_view", "Show the GitHub pull request of the current branch, or the one with this number: its state, title, description, checks and commits.", z.strictObject({ number: z.number().int().positive().optional() })),
  make(
    "github_pr_open",
    "Open a GitHub pull request from the current branch (push it first). Write a clear title (under 70 characters) and a description of what changed and why. base is the branch to merge into (default: the repository's default branch). The person is asked first and sees your title and description.",
    z.strictObject({ title: z.string().trim().min(1).max(1000), body: z.string().max(65_536), base: z.string().trim().min(1).max(400).optional() }),
  ),
  make(
    "github_pr_update",
    "Change the title, description or base of the current branch's pull request (or the one with this number). Push new commits with git_push; they appear in the pull request by themselves.",
    z.strictObject({ number: z.number().int().positive().optional(), title: z.string().trim().min(1).max(1000).optional(), body: z.string().max(65_536).optional(), base: z.string().trim().min(1).max(400).optional() }),
  ),
];
