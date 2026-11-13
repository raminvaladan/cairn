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
import { classifyCommand } from "./destructive.js";
import { looksLikeCredentials } from "./secrets.js";
import { isLocalAddress } from "./browser-tools.js";
import type { GateDecision, GateRequest, PermissionGate, Tool } from "./tool.js";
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
  /**
   * Where the session's browser pane is now (P10), read from main before a browser tool is gated: a click or a typed
   * text acts on this page, so the question names it and Auto mode allows it only on this machine's own pages.
   */
  paneUrl?: string | undefined;
}

const WIN = process.platform === "win32";

export class PermissionEngine implements PermissionGate {
  readonly #rules: readonly StoredRule[];
  readonly #confiner: Confiner;
  readonly #paneUrl: string | undefined;

  constructor(options: PermissionEngineOptions = {}) {
    this.#rules = options.rules ?? [];
    this.#paneUrl = options.paneUrl;
    this.#confiner = new Confiner(options.roots ?? []);
  }

  check(req: GateRequest): GateDecision {
    const { tool, input, mode } = req;

    // ── Guard 3: destructive commands are refused in every mode, before rules or mode (§5.6). ──
    if (tool.kind === "command") {
      const command = commandOf(input);
      if (command !== undefined) {
        const cls = classifyCommand(command);
        if (cls.destructive) return { refuse: { guard: "destructive", reason: `${cls.destructive.reason} Cairn refuses this command in every mode.` } };
      }
    }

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
    const subject = subjectOf(tool, input, this.#paneUrl);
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
    const resolved = this.#confiner.resolve(raw);
    const basename = (resolved.ok ? resolved.real : raw).replace(/\\/g, "/").split("/").pop() ?? raw;
    const byName = looksLikeCredentials(basename);
    if (byName.secret) return byName;
    if (!resolved.ok || !resolved.existed) return { secret: false };
    const prefix = this.#readPrefix(raw);
    return prefix === null ? { secret: false } : looksLikeCredentials(basename, prefix);
  }

  #readPrefix(path: string): string | null {
    const opened = this.#confiner.open(path, "r");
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

/**
 * The subject a stored rule matches against: the command for a command tool, the path for a file tool, and for a
 * browser action the site it acts on (the address's origin), so "always" allows that one site and no other.
 */
export function subjectOf(tool: Tool<unknown>, input: unknown, paneUrl?: string): string | undefined {
  if (tool.kind === "command") return commandOf(input);
  if (tool.kind === "browser") {
    const target = tool.name === "browser_open" ? (input as { url?: unknown }).url : paneUrl;
    return typeof target === "string" ? originOrUndefined(target) : undefined;
  }
  const path = (input as { path?: unknown }).path;
  return typeof path === "string" ? path : undefined;
}

/** The pattern Cairn stores when the person says "always allow this": the exact subject, so it cannot over-allow. */
export function rulePatternFor(tool: Tool<unknown>, input: unknown, paneUrl?: string): string | undefined {
  const subject = subjectOf(tool, input, paneUrl);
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
