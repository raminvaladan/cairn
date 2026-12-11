/**
 * The permission engine (brief §5.5) and the five modes, built on the gate hook of P5 (D-P5-12). Code decides, not
 * the prompt (§5.2): a mode and the stored rules together answer allow / ask / deny for each tool, and **no mode and
 * no rule can switch off the three guards** (§5.6) — that is enforced here, structurally, and proven by a test:
 *
 *  - Guard 3 (destructive commands) is checked first, for every mode including Bypass, and returns a refusal that the
 *    loop records as `guard.refused`. A stored rule is never consulted for it.
 *  - The credentials check (§5.8) is checked next, for `read_file`, in every mode: a credentials-looking file is not
 *    sent to the model until the person says so.
 *  - Only then do stored rules and the mode decide the rest.
 *
 * (Guard 1, confinement, is enforced inside the file tools at the moment of use, because the real guarantee is on the
 * opened path, not on the gate's view of the text — see `confine.ts`.)
 *
 * A permission question is one plain sentence saying what will happen, with the exact command or diff beneath it and a
 * risk colour (brief §5.5). The sentences are written for a person and tested for each tool.
 */
import type { Mode, Risk } from "@cairn/protocol";
import { Confiner, underRoot } from "./confine.js";
import { REWRITE_PUSH_CONSEQUENCE, classifyCommand } from "./destructive.js";
import { looksLikeCredentials } from "./secrets.js";
import { REQUEST_FOLDER_ACCESS, folderAccessAsk } from "./folder-access.js";
import { isLocalAddress } from "./browser-tools.js";
import type { GateAsk, GateDecision, GateRequest, PermissionGate, Tool } from "./tool.js";
import { closeSync, fstatSync, readSync } from "node:fs";

export interface StoredRule {
  id: string;
  tool: string;
  pattern: string;
  decision: "allow" | "deny";
}

export interface PermissionEngineOptions {
  rules?: readonly StoredRule[];
  /** The environment's folders, for the credentials content scan and for a readable path in a question. */
  roots?: readonly string[];
  /** Additional roots used only to preserve content-based credential checks for authorized read-only folders. */
  readRoots?: readonly string[];
  /**
   * Where the session's browser pane is now (P10), read from main before a browser tool is gated: a click or a typed
   * text acts on this page, so the question names it and Auto mode allows it only on this machine's own pages.
   */
  paneUrl?: string | undefined;
  /** The session folder's current git branch (P12), so a push question and its rule name the branch it pushes. */
  gitBranch?: string | undefined;
}

const WIN = process.platform === "win32";

export class PermissionEngine implements PermissionGate {
  readonly #rules: readonly StoredRule[];
  readonly #confiner: Confiner;
  readonly #readConfiner: Confiner;
  readonly #paneUrl: string | undefined;
  readonly #gitBranch: string | undefined;

  constructor(options: PermissionEngineOptions = {}) {
    this.#rules = options.rules ?? [];
    this.#paneUrl = options.paneUrl;
    this.#gitBranch = options.gitBranch;
    this.#confiner = new Confiner(options.roots ?? []);
    this.#readConfiner = new Confiner([...(options.roots ?? []), ...(options.readRoots ?? [])]);
  }

  check(req: GateRequest): GateDecision {
    const { tool, input, mode } = req;

    if (tool.name === "desktop_shutdown") {
      if (mode === "plan") return { decision: "deny", by: "mode", reason: "Switch out of Plan mode to request shutdown." };
      const after = (input as { when?: unknown } | null)?.when === "after_success";
      return { ask: dangerousAsk(
        after ? "Shut down this computer when this task succeeds?" : "Shut down this computer now?",
        // Ramin, 2026-12-08: three minutes, so the model can still send its whole final message before Windows closes.
        "Cairn allows 3 minutes to cancel. Windows may ask you to save open work.",
        after ? "After successful completion" : "3 minutes after approval",
      ) };
    }

    // Native Windows reads are available in every mode. A state change is always a conscious desktop action: Plan
    // refuses it; Manual, Auto and Bypass all ask before changing app state.
    if (tool.name === "desktop_app") {
      const action = (input as { action?: unknown } | null)?.action;
      if (action === "list" || action === "inspect") return { decision: "allow", by: "mode" };
      if (mode === "plan") return { decision: "deny", by: "mode", reason: "Plan mode is read-only. Switch mode to act on a Windows app." };
      const name = (input as { name?: unknown } | null)?.name;
      const executable = (input as { executable?: unknown } | null)?.executable;
      const identity = (input as { identity?: { pid?: unknown } } | null)?.identity;
      const target = typeof name === "string" ? name : typeof executable === "string" ? executable : identity?.pid ? `process ${identity.pid}` : "the displayed app windows";
      const verb = action === "focus" ? "focus" : action === "invoke" ? "invoke a control in" : action === "close" ? "close" : action === "closeAll" ? "close all displayed eligible" : action === "open" ? "open" : "change";
      return { ask: { sentence: `Cairn wants to ${verb} ${target}.`, detail: JSON.stringify(input).slice(0, 4000), risk: "high", remember: false } };
    }

    // ── Guard 3: destructive commands are refused in every mode, before rules or mode (§5.6). ──
    if (tool.kind === "command") {
      const command = commandOf(input);
      if (command !== undefined) {
        const cls = classifyCommand(command);
        if (cls.destructive) {
          // D-P12-01: only wiping a disk or a root is refused; every other entry is asked in every mode, with its
          // consequences, never covered by a stored rule and never offered "always".
          if (cls.destructive.category === "wipe") return { refuse: { guard: "destructive", reason: `${cls.destructive.reason} Cairn refuses this command in every mode.` } };
          return { ask: dangerousAsk(cls.destructive.reason, cls.destructive.consequence, command) };
        }
      }
    }
    // A git tool whose own input rewrites history (P12's `git_push` with `force`) is the same case.
    if (tool.kind === "git") {
      const danger = gitDanger(tool.name, input, this.#gitBranch);
      if (danger) return { ask: dangerousAsk(danger.reason, danger.consequence, danger.detail) };
    }

    // ── D-P19-12: a folder outside the project is the person's to open, in every mode, never by a stored rule. ──
    if (tool.name === REQUEST_FOLDER_ACCESS) return { ask: folderAccessAsk(input) };

    // ── P9: an MCP tool's level (the MCP page), before any stored rule or mode, so neither can loosen it. ──
    if (tool.kind === "mcp") return mcpDecision(tool, input, mode);

    // ── Credentials check (§5.8): a credentials-looking file is asked about in every mode, before mode logic. ──
    if (tool.name === "read_file") {
      const finding = this.#credentialCheck(input);
      if (finding.secret) {
        const ruled = this.#ruleFor(tool, input);
        if (ruled?.decision === "allow") return { decision: "allow", by: "rule", ruleId: ruled.id };
        const path = this.#display(input);
        return { ask: { sentence: `Cairn wants to read ${path}, which looks like ${finding.what}. If you allow it, its contents are sent to the model.`, detail: path, risk: "high", remember: true } };
      }
    }

    // ── A stored rule for this environment decides, if one matches. ──
    const rule = this.#ruleFor(tool, input);
    if (rule) {
      if (rule.decision === "allow") return { decision: "allow", by: "rule", ruleId: rule.id };
      return { decision: "deny", by: "rule", ruleId: rule.id, reason: `a saved rule does not allow ${tool.name} here` };
    }

    // ── The mode decides the rest. ──
    return this.#byMode(tool, input, mode);
  }

  #byMode(tool: Tool<unknown>, input: unknown, mode: Mode): GateDecision {
    switch (tool.kind) {
      case "loop":
      case "read":
        return { decision: "allow", by: "mode" };
      case "write":
        return this.#writeByMode(tool, input, mode);
      case "command":
        return this.#commandByMode(tool, input, mode);
      case "browser":
        return this.#browserByMode(tool, input, mode);
      case "git":
        return this.#gitByMode(tool, input, mode);
      case "mcp":
        return mcpDecision(tool, input, mode);
    }
  }

  /**
   * Git and GitHub (P12, D-P12-03): reading (status, diff, log, a pull request) never asks; staging, committing and
   * branching follow the mode's write rules (they change only the session's own checkout or worktree, and a commit can
   * be undone); pushing and opening or updating a pull request leave the machine, so they ask in every mode but
   * Bypass, and Plan mode refuses them. A history-rewriting push was decided above, before this, in every mode.
   */
  #gitByMode(tool: Tool<unknown>, input: unknown, mode: Mode): GateDecision {
    const effect = GIT_EFFECT[tool.name] ?? "remote";
    if (effect === "read") return { decision: "allow", by: "mode" };
    if (effect === "local") {
      switch (mode) {
        case "accept_edits":
        case "auto":
        case "bypass":
          return { decision: "allow", by: "mode" };
        case "plan":
          return { decision: "deny", by: "mode", reason: "Plan mode is read-only. Switch to Manual, Accept edits or Auto to let Cairn stage, commit or switch branches." };
        case "manual":
          return { ask: gitAsk(tool.name, input, this.#gitBranch) };
      }
    }
    switch (mode) {
      case "bypass":
        return { decision: "allow", by: "mode" };
      case "plan":
        return { decision: "deny", by: "mode", reason: "Plan mode only reads. Pushing or opening a pull request sends your work off this computer: switch mode to do it." };
      default:
        return { ask: gitAsk(tool.name, input, this.#gitBranch) };
    }
  }

  /**
   * Acting in the browser pane (P10, D-P10-04): opening an address, clicking, typing. A page can be signed in to
   * anything the person uses in that environment, so a click is treated like a command, not like a read:
   * Manual and Accept edits ask; Plan opens pages but never clicks or types; Auto acts without asking only on this
   * machine's own pages (localhost, 127.x, ::1); Bypass acts. Reading the page, its console, its requests and a
   * screenshot are reads and never ask.
   */
  #browserByMode(tool: Tool<unknown>, input: unknown, mode: Mode): GateDecision {
    const target = tool.name === "browser_open" ? (input as { url?: string }).url : this.#paneUrl;
    switch (mode) {
      case "bypass":
        return { decision: "allow", by: "mode" };
      case "plan":
        return tool.name === "browser_open" ? { decision: "allow", by: "mode" } : { decision: "deny", by: "mode", reason: "Plan mode only reads. It can open and read pages but not click or type. Switch mode to act on the page." };
      case "auto":
        return isLocalAddress(target) ? { decision: "allow", by: "mode" } : { ask: this.#browserAsk(tool, input, target) };
      case "accept_edits":
      case "manual":
        return { ask: this.#browserAsk(tool, input, target) };
    }
  }

  #browserAsk(tool: Tool<unknown>, input: unknown, target: string | undefined): { sentence: string; detail: string; risk: Risk; remember: boolean } {
    const where = siteOf(target);
    const local = isLocalAddress(target);
    const risk: Risk = local ? "low" : "medium";
    if (tool.name === "browser_open") return { sentence: `Cairn wants to open ${where} in the browser pane.`, detail: (input as { url?: string }).url ?? "", risk, remember: true };
    const ref = (input as { ref?: number }).ref ?? 0;
    if (tool.name === "browser_type") {
      const i = input as { text?: string; submit?: boolean };
      return { sentence: `Cairn wants to type into field [${ref}] on ${where}${i.submit ? " and press Enter" : ""}.`, detail: (i.text ?? "").slice(0, 4000), risk, remember: true };
    }
    return { sentence: `Cairn wants to click element [${ref}] on ${where}.`, detail: target ?? "", risk, remember: true };
  }

  #writeByMode(tool: Tool<unknown>, input: unknown, mode: Mode): GateDecision {
    switch (mode) {
      case "accept_edits":
      case "auto":
      case "bypass":
        return { decision: "allow", by: "mode" };
      case "plan":
        return { decision: "deny", by: "mode", reason: "Plan mode is read-only. Switch to Manual, Accept edits or Auto to let Cairn change files." };
      case "manual":
        return { ask: this.#writeAsk(tool, input) };
    }
  }

  #commandByMode(tool: Tool<unknown>, input: unknown, mode: Mode): GateDecision {
    const command = commandOf(input) ?? "";
    const readOnly = classifyCommand(command).readOnly;
    switch (mode) {
      case "bypass":
        return { decision: "allow", by: "mode" };
      case "plan":
        return readOnly ? { decision: "allow", by: "mode" } : { decision: "deny", by: "mode", reason: "Plan mode runs only read-only commands. Switch mode to run this." };
      case "auto":
        return readOnly ? { decision: "allow", by: "mode" } : { ask: this.#commandAsk(command, readOnly) };
      case "accept_edits":
      case "manual":
        return { ask: this.#commandAsk(command, readOnly) };
    }
  }

  // ── The question sentences, one per tool kind (tested for each tool). ──

  #writeAsk(tool: Tool<unknown>, input: unknown): { sentence: string; detail: string; risk: Risk; remember: boolean } {
    const path = this.#display(input);
    if (tool.name === "edit_file") {
      const i = input as { old?: string; new?: string };
      return { sentence: `Cairn wants to change ${path}.`, detail: diffPreview(i.old ?? "", i.new ?? ""), risk: "medium", remember: true };
    }
    const content = (input as { content?: string }).content ?? "";
    return { sentence: `Cairn wants to write ${path} (${Buffer.byteLength(content, "utf8")} bytes).`, detail: preview(content), risk: "medium", remember: true };
  }

  #commandAsk(command: string, readOnly: boolean): { sentence: string; detail: string; risk: Risk; remember: boolean } {
    return {
      sentence: readOnly ? `Cairn wants to run a read-only command.` : `Cairn wants to run a command, which runs with your account's full rights.`,
      detail: command.length > 4000 ? `${command.slice(0, 4000)}\n[…]` : command,
      risk: readOnly ? "low" : "high",
      remember: true,
    };
  }

  // ── Stored-rule matching ──

  #ruleFor(tool: Tool<unknown>, input: unknown): StoredRule | undefined {
    const subject = subjectOf(tool, input, this.#paneUrl, this.#gitBranch);
    if (subject === undefined) return undefined;
    for (const rule of this.#rules) {
      if (rule.tool !== tool.name) continue;
      if (matchPattern(rule.pattern, subject)) return rule;
    }
    return undefined;
  }

  // ── The credentials content scan ──

  #credentialCheck(input: unknown): { secret: boolean; what?: string } {
    const raw = (input as { path?: unknown }).path;
    if (typeof raw !== "string") return { secret: false };
    const resolved = this.#readConfiner.resolve(raw);
    const basename = (resolved.ok ? resolved.real : raw).replace(/\\/g, "/").split("/").pop() ?? raw;
    const byName = looksLikeCredentials(basename);
    if (byName.secret) return byName;
    if (!resolved.ok || !resolved.existed) return { secret: false };
    const prefix = this.#readPrefix(raw);
    return prefix === null ? { secret: false } : looksLikeCredentials(basename, prefix);
  }

  #readPrefix(path: string): string | null {
    const opened = this.#readConfiner.open(path, "r");
    if (!opened.ok) return null;
    try {
      const st = fstatSync(opened.fd);
      if (st.isDirectory()) return null;
      const n = Math.min(st.size, 8192);
      const buf = Buffer.alloc(n);
      readSync(opened.fd, buf, 0, n, 0);
      return buf.toString("utf8");
    } catch {
      return null;
    } finally {
      closeSync(opened.fd);
    }
  }

  #display(input: unknown): string {
    const raw = (input as { path?: unknown }).path;
    if (typeof raw !== "string") return "a file";
    const resolved = this.#confiner.resolve(raw);
    return resolved.ok ? underRoot(resolved.real, this.#confiner.roots) || resolved.real : raw;
  }
}

/** What each git tool does, for the mode table (D-P12-03). A git tool not listed is treated as leaving the machine. */
export const GIT_EFFECT: Readonly<Record<string, "read" | "local" | "remote">> = {
  git_status: "read",
  git_diff: "read",
  git_log: "read",
  github_pr_view: "read",
  github_repos: "read",
  github_repo_tree: "read",
  github_repo_file: "read",
  github_search_code: "read",
  git_stage: "local",
  git_unstage: "local",
  git_commit: "local",
  git_branch: "local",
  git_push: "remote",
  github_pr_open: "remote",
  github_pr_update: "remote",
};

/** The question for a git tool, one plain sentence with the exact subject beneath (brief §5.5). */
function gitAsk(name: string, input: unknown, current?: string): GateAsk {
  const i = (input ?? {}) as Record<string, unknown>;
  const str = (k: string): string => (typeof i[k] === "string" ? (i[k] as string) : "");
  const paths = Array.isArray(i["paths"]) ? (i["paths"] as unknown[]).filter((p): p is string => typeof p === "string") : [];
  const n = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
  switch (name) {
    case "git_stage":
      return { sentence: `Cairn wants to stage ${n(paths.length, "file")} for the next commit.`, detail: paths.join("\n"), risk: "low", remember: true };
    case "git_unstage":
      return { sentence: `Cairn wants to unstage ${n(paths.length, "file")}.`, detail: paths.join("\n"), risk: "low", remember: true };
    case "git_commit":
      return { sentence: "Cairn wants to commit the staged changes with this message.", detail: str("message").slice(0, 4000), risk: "low", remember: true };
    case "git_branch":
      return str("action") === "switch"
        ? { sentence: `Cairn wants to switch to the branch ${str("name")}.`, detail: `git switch ${str("name")}`, risk: "low", remember: true }
        : { sentence: `Cairn wants to create the branch ${str("name")} and switch to it.`, detail: `git switch -c ${str("name")}`, risk: "low", remember: true };
    case "git_push": {
      const remote = str("remote") || "origin";
      const branch = str("branch") || current || "the session's branch";
      return { sentence: `Cairn wants to push ${branch} to ${remote}, which sends its commits off this computer.`, detail: `git push ${remote} ${branch}`, risk: "medium", remember: true };
    }
    case "github_pr_open":
      return { sentence: "Cairn wants to open a pull request on GitHub with this title and description.", detail: `Title: ${str("title")}\nBase: ${str("base") || "the repository's default branch"}\n\n${str("body")}`.slice(0, 8000), risk: "medium", remember: false };
    case "github_pr_update":
      return { sentence: typeof i["number"] === "number" ? `Cairn wants to update pull request #${i["number"]} on GitHub.` : `Cairn wants to update the pull request of ${current ?? "this branch"} on GitHub.`, detail: [str("title") && `Title: ${str("title")}`, str("base") && `Base: ${str("base")}`, str("body") && `\n${str("body")}`].filter(Boolean).join("\n").slice(0, 8000), risk: "medium", remember: false };
    default:
      return { sentence: `Cairn wants to run ${name}.`, detail: JSON.stringify(input).slice(0, 4000), risk: "medium", remember: false };
  }
}

/** The subject a stored rule for a git tool matches: the push's target, or the tool's action. None for a pull request. */
function gitSubject(name: string, input: unknown, current?: string): string | undefined {
  const i = (input ?? {}) as Record<string, unknown>;
  const s = (k: string): string => (typeof i[k] === "string" ? (i[k] as string) : "");
  switch (name) {
    case "git_push":
      return `push ${s("remote") || "origin"} ${s("branch") || current || "HEAD"}`;
    case "git_branch":
      return `${s("action") || "create"} ${s("name")}`;
    case "git_stage":
    case "git_unstage":
    case "git_commit":
      return name.replace("git_", "");
    default:
      return undefined;
  }
}

/** The question for a destructive entry asked in every mode (D-P12-01): high risk, its consequence, no "always". */
function dangerousAsk(reason: string, consequence: string, detail: string): GateAsk {
  return {
    sentence: `Cairn wants to run something that cannot be undone: ${reason.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())}.`,
    detail: detail.length > 4000 ? `${detail.slice(0, 4000)}\n[…]` : detail,
    risk: "high",
    remember: false,
    consequence,
  };
}

/** A git tool call that rewrites history on the remote: `git_push` with `force` (D-P12-01). */
export function gitDanger(toolName: string, input: unknown, current?: string): { reason: string; consequence: string; detail: string } | undefined {
  if (toolName !== "git_push") return undefined;
  const i = input as { force?: unknown; remote?: unknown; branch?: unknown };
  if (i.force !== true) return undefined;
  const remote = typeof i.remote === "string" && i.remote ? i.remote : "origin";
  const branch = typeof i.branch === "string" && i.branch ? i.branch : current || "the session's branch";
  return {
    reason: "A push that can rewrite or erase history on the remote.",
    consequence: REWRITE_PUSH_CONSEQUENCE.replace("the branch", `${branch}`),
    detail: `git push --force-with-lease ${remote} ${branch}`,
  };
}

/**
 * The subject a stored rule matches against: the command for a command tool, the path for a file tool, and for a
 * browser action the site it acts on (the address's origin), so "always" allows that one site and no other.
 */
export function subjectOf(tool: Tool<unknown>, input: unknown, paneUrl?: string, gitBranch?: string): string | undefined {
  if (tool.kind === "command") return commandOf(input);
  if (tool.kind === "git") return gitSubject(tool.name, input, gitBranch);
  if (tool.kind === "browser") {
    const target = tool.name === "browser_open" ? (input as { url?: unknown }).url : paneUrl;
    return typeof target === "string" ? originOrUndefined(target) : undefined;
  }
  const path = (input as { path?: unknown }).path;
  return typeof path === "string" ? path : undefined;
}

/** The pattern Cairn stores when the person says "always allow this": the exact subject, so it cannot over-allow. */
export function rulePatternFor(tool: Tool<unknown>, input: unknown, paneUrl?: string, gitBranch?: string): string | undefined {
  const subject = subjectOf(tool, input, paneUrl, gitBranch);
  return subject === undefined ? undefined : normalize(subject);
}

function originOrUndefined(raw: string): string | undefined {
  try {
    const o = new URL(raw).origin;
    return o === "null" ? undefined : o;
  } catch {
    return undefined;
  }
}

/** "localhost:5173" or "example.com": the site a question names. */
function siteOf(raw: string | undefined): string {
  if (!raw) return "the page in the pane";
  try {
    return new URL(raw).host || raw;
  } catch {
    return raw.slice(0, 200);
  }
}

function commandOf(input: unknown): string | undefined {
  const command = (input as { command?: unknown }).command;
  return typeof command === "string" ? command : undefined;
}

function normalize(s: string): string {
  return s.trim().replace(/\s+/g, " ");
}

/** Match a stored pattern against a subject: `*` is a wildcard; a pattern also matches a longer subject at a word boundary. */
export function matchPattern(pattern: string, subject: string): boolean {
  const subj = normalize(subject);
  const pat = normalize(pattern);
  if ((WIN ? subj.toLowerCase() === pat.toLowerCase() : subj === pat)) return true;
  const body = pat.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  const re = new RegExp(`^${body}(\\s.*)?$`, WIN ? "i" : "");
  return re.test(subj);
}

function preview(content: string): string {
  const lines = content.split("\n");
  const head = lines.slice(0, 40).join("\n");
  return lines.length > 40 ? `${head}\n[… ${lines.length - 40} more lines …]` : head;
}

function diffPreview(oldText: string, newText: string): string {
  const o = oldText.split("\n").slice(0, 20).map((l) => `- ${l}`).join("\n");
  const n = newText.split("\n").slice(0, 20).map((l) => `+ ${l}`).join("\n");
  return `${o}\n${n}`;
}

/**
 * P9 (Ramin's decision of 2026-11-14): an MCP tool's level decides, in every mode, before rules. `block`: refused, as a
 * guard refusal the timeline shows. `ask`: asked every time, Bypass and Auto included, and "always" is never offered
 * (the level is changed on the MCP page, where a lock can forbid it). `allow`: runs. Plan mode refuses a tool that is
 * not read-only whatever its level. A tool without its MCP facts is treated as blocked: never guessed.
 */
export function mcpDecision(tool: Tool<unknown>, input: unknown, mode: Mode): GateDecision {
  const m = tool.mcp;
  if (!m) return { refuse: { guard: "mcp_blocked", reason: `${tool.name} has no permission level, so Cairn does not run it.` } };
  if (m.level === "block") {
    return { refuse: { guard: "mcp_blocked", reason: `${m.title} (${m.serverName}) is blocked on the MCP page, so Cairn refused it. The person can change that in Settings → MCP servers.` } };
  }
  if (mode === "plan" && !m.readOnly) {
    return { decision: "deny", by: "mode", reason: `Plan mode is read-only, and ${m.title} on ${m.serverName} is not a read-only tool.` };
  }
  if (m.level === "ask") {
    const detail = JSON.stringify(input ?? {}, null, 2).slice(0, 8000);
    const what = m.readOnly ? "It only reads." : `It can change or send something on ${m.serverName}.`;
    return {
      ask: {
        sentence: `Cairn wants to call ${m.title} on ${m.serverName}. ${what}${m.lockReason ? ` ${m.lockReason}` : ""}`,
        detail,
        risk: m.readOnly ? "low" : "medium",
        remember: false,
      },
    };
  }
  return { decision: "allow", by: "mode" };
}
