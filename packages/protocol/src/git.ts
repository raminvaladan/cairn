/**
 * Git and GitHub (brief §12 P12). What the window sees of a session's repository (status, diff, log, branches), of the
 * GitHub account (signed in or not, the login: never the token) and of a pull request (state, checks, commits).
 *
 * The GitHub token crosses no part of this protocol. It is made in the core (device flow), kept in secure storage, and
 * leaves the core only in the Authorization header of a request to GitHub, or in a git child's environment for a push
 * to the GitHub host (D-P12-05).
 */
import { z } from "zod";

const path = z.string().min(1).max(4096);

/** Where a git op runs: a session's folder (its worktree when it has one), or an environment's first folder. */
export const GitTarget = z.union([z.strictObject({ sessionId: z.string().min(1).max(64) }), z.strictObject({ environmentId: z.string().min(1).max(64) })]);
export type GitTarget = z.infer<typeof GitTarget>;

/** One changed file, from `git status --porcelain=v2`. `index`/`worktree` are git's one-letter codes (`M`, `A`, `D`, `R`, `.`). */
export const GitFile = z.strictObject({
  path,
  /** The old path of a rename or copy. */
  from: path.optional(),
  index: z.string().length(1),
  worktree: z.string().length(1),
  staged: z.boolean(),
  unstaged: z.boolean(),
  untracked: z.boolean(),
  conflicted: z.boolean(),
});
export type GitFile = z.infer<typeof GitFile>;

export const GitCommit = z.strictObject({
  sha: z.string().regex(/^[0-9a-f]{40,64}$/),
  short: z.string().max(16),
  author: z.string().max(400),
  date: z.string().max(40),
  subject: z.string().max(2000),
});
export type GitCommit = z.infer<typeof GitCommit>;

export const GitStatus = z.strictObject({
  /** False when the folder is not a git repository (then only `folder` and `why` are meaningful). */
  repo: z.boolean(),
  why: z.string().max(500).optional(),
  folder: path,
  /** The current branch, or null when detached or when there is no repository. */
  branch: z.string().max(400).nullable(),
  /** `abc1234` when HEAD is detached; null otherwise. */
  detachedAt: z.string().max(16).nullable(),
  /** No commit yet on this branch. */
  unborn: z.boolean(),
  upstream: z.string().max(400).nullable(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  files: z.array(GitFile).max(5000),
  /** More files changed than are listed. */
  truncated: z.boolean(),
  branches: z.array(z.string().max(400)).max(2000),
  /** The remote a push goes to (`origin`, or the only remote), with the GitHub repository it maps to when it does. */
  remote: z.strictObject({ name: z.string().max(200), url: z.string().max(2000), github: z.string().max(400).nullable() }).nullable(),
  /** Whether the folder is one of Cairn's worktrees (P11), not the person's own checkout. */
  worktree: z.boolean(),
});
export type GitStatus = z.infer<typeof GitStatus>;

/** The result of a git action from the window: plain words, and the status after it. */
export const GitActionResult = z.strictObject({ ok: z.boolean(), message: z.string().max(4000), status: GitStatus });
export type GitActionResult = z.infer<typeof GitActionResult>;

export const GitHubAccount = z.strictObject({
  /** Whether this build can sign in at all (a GitHub OAuth app's client id is configured, D-P12-04). */
  configured: z.boolean(),
  signedIn: z.boolean(),
  login: z.string().max(200).nullable(),
  /** The GitHub site signed in to (`github.com`, or the recorded stand-in in tests). */
  host: z.string().max(400),
});
export type GitHubAccount = z.infer<typeof GitHubAccount>;

/** What the person needs to finish a device-flow sign-in: a code to type at a page of GitHub's. */
export const DeviceFlowStart = z.strictObject({
  flowId: z.string().max(64),
  userCode: z.string().max(64),
  verificationUri: z.string().max(2000),
  expiresIn: z.number().int().positive(),
  interval: z.number().int().positive(),
});
export type DeviceFlowStart = z.infer<typeof DeviceFlowStart>;

export const DeviceFlowPoll = z.strictObject({
  state: z.enum(["pending", "done", "expired", "denied", "failed"]),
  /** Seconds to wait before the next poll (GitHub may ask for slower). */
  interval: z.number().int().positive(),
  message: z.string().max(1000).optional(),
  account: GitHubAccount.optional(),
});
export type DeviceFlowPoll = z.infer<typeof DeviceFlowPoll>;

export const CheckRun = z.strictObject({
  name: z.string().max(400),
  status: z.string().max(40),
  conclusion: z.string().max(40).nullable(),
});

export type CheckRun = z.infer<typeof CheckRun>;

export const PullRequest = z.strictObject({
  number: z.number().int().positive(),
  url: z.string().max(2000),
  state: z.enum(["open", "closed", "merged"]),
  draft: z.boolean(),
  title: z.string().max(1000),
  body: z.string().max(65_536),
  base: z.string().max(400),
  head: z.string().max(400),
  headSha: z.string().max(64),
  checks: z.strictObject({
    total: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    runs: z.array(CheckRun).max(200),
  }),
  /** The branch's commits not on the base, newest first, from the local repository. */
  commits: z.array(GitCommit).max(250),
});
export type PullRequest = z.infer<typeof PullRequest>;

/** The pull request side of a branch: what is known, and why nothing is when it is not. */
export const PullRequestView = z.strictObject({
  github: z.string().max(400).nullable(),
  branch: z.string().max(400).nullable(),
  pr: PullRequest.nullable(),
  /** Plain words when there is no PR to show: not signed in, no GitHub remote, not pushed, GitHub unreachable. */
  why: z.string().max(1000).optional(),
  /** The branch's commits not on the base (shown before a PR exists). */
  commits: z.array(GitCommit).max(250),
  /** The base a new PR would target: the repository's default branch as the remote names it. */
  base: z.string().max(400).nullable(),
});
export type PullRequestView = z.infer<typeof PullRequestView>;

export const PullRequestDraft = z.strictObject({ title: z.string().max(1000), body: z.string().max(65_536), modelId: z.string().max(200) });
export type PullRequestDraft = z.infer<typeof PullRequestDraft>;

/** owner/name, as GitHub lists it. */
export const RepoFullName = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).max(200);

/** One repository of the signed-in account, for the window's list (no URL with credentials, nothing secret). */
export const GitHubRepo = z.strictObject({
  fullName: RepoFullName,
  name: z.string().max(200),
  private: z.boolean(),
  defaultBranch: z.string().max(200),
  description: z.string().max(400),
  updatedAt: z.string().max(40),
  cloneUrl: z.string().max(500),
});
export type GitHubRepo = z.infer<typeof GitHubRepo>;

/** The git and GitHub ops of the window (P12); answered asynchronously by the core. */
export const GitOps = [
  z.strictObject({ op: z.literal("git.status"), target: GitTarget }),
  z.strictObject({ op: z.literal("git.diff"), target: GitTarget, path: path.optional(), staged: z.boolean() }),
  z.strictObject({ op: z.literal("git.log"), target: GitTarget, max: z.number().int().positive().max(500).optional() }),
  z.strictObject({ op: z.literal("git.stage"), target: GitTarget, paths: z.array(path).min(1).max(5000) }),
  z.strictObject({ op: z.literal("git.unstage"), target: GitTarget, paths: z.array(path).min(1).max(5000) }),
  z.strictObject({ op: z.literal("git.commit"), target: GitTarget, message: z.string().trim().min(1).max(20_000) }),
  z.strictObject({ op: z.literal("git.branch"), target: GitTarget, action: z.enum(["create", "switch"]), name: z.string().trim().min(1).max(250) }),
  z.strictObject({ op: z.literal("git.push"), target: GitTarget }),
  z.strictObject({ op: z.literal("github.account") }),
  z.strictObject({ op: z.literal("github.signin.start") }),
  z.strictObject({ op: z.literal("github.signin.poll"), flowId: z.string().min(1).max(64) }),
  z.strictObject({ op: z.literal("github.signout") }),
  z.strictObject({ op: z.literal("github.pr"), target: GitTarget }),
  z.strictObject({ op: z.literal("github.pr.draft"), sessionId: z.string().min(1).max(64) }),
  z.strictObject({ op: z.literal("github.pr.open"), target: GitTarget, title: z.string().trim().min(1).max(1000), body: z.string().max(65_536), base: z.string().trim().min(1).max(400) }),
  z.strictObject({ op: z.literal("github.pr.update"), target: GitTarget, number: z.number().int().positive(), title: z.string().trim().min(1).max(1000).optional(), body: z.string().max(65_536).optional(), base: z.string().trim().min(1).max(400).optional() }),
  z.strictObject({ op: z.literal("github.repos"), query: z.string().trim().max(200).optional() }),
  z.strictObject({ op: z.literal("github.clone"), fullName: RepoFullName, parent: z.string().min(1).max(32768) }),
] as const;

export const GitOpResults = [
  z.strictObject({ op: z.literal("git.status"), status: GitStatus }),
  z.strictObject({ op: z.literal("git.diff"), text: z.string().max(2_000_000), truncated: z.boolean() }),
  z.strictObject({ op: z.literal("git.log"), commits: z.array(GitCommit).max(500) }),
  z.strictObject({ op: z.literal("git.stage"), result: GitActionResult }),
  z.strictObject({ op: z.literal("git.unstage"), result: GitActionResult }),
  z.strictObject({ op: z.literal("git.commit"), result: GitActionResult }),
  z.strictObject({ op: z.literal("git.branch"), result: GitActionResult }),
  z.strictObject({ op: z.literal("git.push"), result: GitActionResult }),
  z.strictObject({ op: z.literal("github.account"), account: GitHubAccount }),
  z.strictObject({ op: z.literal("github.signin.start"), flow: DeviceFlowStart }),
  z.strictObject({ op: z.literal("github.signin.poll"), poll: DeviceFlowPoll }),
  z.strictObject({ op: z.literal("github.signout"), account: GitHubAccount }),
  z.strictObject({ op: z.literal("github.pr"), view: PullRequestView }),
  z.strictObject({ op: z.literal("github.pr.draft"), draft: PullRequestDraft }),
  z.strictObject({ op: z.literal("github.pr.open"), view: PullRequestView }),
  z.strictObject({ op: z.literal("github.pr.update"), view: PullRequestView }),
  z.strictObject({ op: z.literal("github.repos"), repos: z.array(GitHubRepo).max(300) }),
  z.strictObject({ op: z.literal("github.clone"), path: z.string().max(32768) }),
] as const;
