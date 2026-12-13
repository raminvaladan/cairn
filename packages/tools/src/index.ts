/** `@cairn/tools`: the tools the model calls, and the three guards and the permission engine (brief §5.4–§5.8). Node only. */
export * from "./tool.js";
export * from "./loop-tools.js";
export * from "./ask.js";
export * from "./shell.js";
export * from "./confine.js";
export * from "./fs-tools.js";
export * from "./grep.js";
export * from "./run-command.js";
export * from "./fetch-url.js";
export * from "./destructive.js";
export * from "./secrets.js";
export * from "./permission.js";
export * from "./line-diff.js";
export * from "./browser-tools.js";
export * from "./git-tools.js";
export * from "./skill-tool.js";
export * from "./memory-tool.js";
export * from "./know-tools.js";
export * from "./facts.js";
export * from "./timing.js";
export * from "./folder-access.js";
export * from "./windows-apps.js";

import { BROWSER_TOOLS } from "./browser-tools.js";
import { requestFolderAccessTool } from "./folder-access.js";
import { makeWindowsAppRunner, makeWindowsAppsTool } from "./windows-apps.js";
import { GIT_TOOLS } from "./git-tools.js";
import { fetchUrlTool } from "./fetch-url.js";
import { FILE_TOOLS, FILE_TOOL_NAMES } from "./fs-tools.js";
import { grepTool } from "./grep.js";
import { KNOW_TOOLS } from "./know-tools.js";
import { BackgroundProcesses, makeRunCommandTool } from "./run-command.js";
import type { Tool } from "./tool.js";

export interface ToolSetOptions {
  /** Running background commands, so the session can end them on cancel. One per agent. */
  background: BackgroundProcesses;
  /** Overridable native Windows action runner for app discovery and control. */
  windowsAppRunner?: import("./windows-apps.js").WindowsAppRunner;
}

/**
 * The tools of the first release that are not the loop's own three (those are added by the loop): the file tools,
 * `grep`, `run_command` and `fetch_url`, and the browser pane's tools (P10). The loop registers these with the permission engine and the guards.
 */
export function createDefaultTools(options: ToolSetOptions): Tool<unknown>[] {
  const windowsApps = process.platform === "win32" ? [makeWindowsAppsTool(options.windowsAppRunner ?? makeWindowsAppRunner())] : [];
  return [...FILE_TOOLS, grepTool, makeRunCommandTool({ background: options.background }), ...windowsApps, fetchUrlTool, ...BROWSER_TOOLS, ...GIT_TOOLS, ...KNOW_TOOLS, requestFolderAccessTool];
}

/** The file tools only (for the confinement structural test and for callers that want nothing else). */
export { FILE_TOOLS, FILE_TOOL_NAMES };

/**
 * Which tools a model is shown (brief §5.4: "a small model is shown only the tools relevant to the task"). The choice
 * is by **code**, from the model's tier and the session's first message, and is stable for the session (so it never
 * breaks the prompt cache, D-P5): a strong or frontier model is shown every tool; a `fast` or `unknown` model is shown
 * a core set, plus `fetch_url` only when the task mentions the web (D-P6). Returns the names to keep, sorted.
 */
export function relevantToolNames(allNames: readonly string[], context: { tier: "frontier" | "strong" | "fast" | "unknown"; firstMessage: string }): string[] {
  if (context.tier === "frontier" || context.tier === "strong") return [...allNames].sort();
  // M2: find_definition for a lower tier too (the agent removes it when Cairn does not know the project here).
  // SP2: `criteria` for every tier: a change waits for it where checks define done, so a model without it could not work.
  const core = new Set(["read_file", "list_dir", "glob", "grep", "edit_file", "write_file", "run_command", "task_list", "ask_user", "read_output", "find_definition", "criteria", "request_folder_access", "memory_search", "memory_open", "work_get_state"]);
  const mentionsWeb = /\b(https?:\/\/|www\.|fetch|download|web ?page|url|website)\b/i.test(context.firstMessage);
  if (mentionsWeb) core.add("fetch_url");
  if (/\b(apps?|windows|desktop|close|focus|open|window)\b/i.test(context.firstMessage) || /برنامه|پنجره|ویندوز|ببند/u.test(context.firstMessage)) core.add("desktop_app");
  // The pane's tools (P10) only when the task is about a page the model should look at.
  if (/\b(browser|localhost|127\.0\.0\.1|web ?page|page|screenshot|console|click)\b/i.test(context.firstMessage)) for (const n of ["browser_open", "browser_read", "browser_click", "browser_type", "browser_console", "browser_network", "browser_screenshot"]) core.add(n);
  // Git and GitHub (P12) only when the task is about them.
  if (/\b(git|commit|branch|push|pull request|PR|github|stage|diff)\b/i.test(context.firstMessage)) for (const n of ["git_status", "git_diff", "git_log", "git_stage", "git_unstage", "git_commit", "git_branch", "git_push", "github_pr_view", "github_pr_open", "github_pr_update"]) core.add(n);
  // Other repositories of the account (P19 follow-up), in English or Persian.
  if (/\b(github|repos?|repository|repositories)\b/i.test(context.firstMessage) || /گیت[‌ -]?هاب|ریپو|مخزن/u.test(context.firstMessage)) for (const n of ["github_repos", "github_repo_tree", "github_repo_file", "github_search_code"]) core.add(n);
  return allNames.filter((n) => core.has(n)).sort();
}
