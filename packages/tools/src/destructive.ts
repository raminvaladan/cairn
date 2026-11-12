/**
 * Guard 3 — destructive commands are always refused, in every mode (brief §5.6.3, THREAT-MODEL G3). This is a
 * **deny list**, so by nature it is incomplete (THREAT-MODEL residual risk 2): a novel destructive command, or one
 * disguised past the parser, will pass it. It catches the well-known ways to wipe a disk, delete a tree at a root,
 * shut the machine down, edit the registry or a credential store, or rewrite remote git history.
 *
 * The list is matched on the **parsed** command, not on raw text: the command is split on shell separators
 * (`&&`, `||`, `;`, `|`, `&`, newlines), each part is tokenized with its quotes, and one level of the common wrappers
 * (`cmd /c …`, `powershell -Command …`, `sh -c …`) is unwrapped. A part Cairn cannot parse — a PowerShell
 * `-EncodedCommand`, say — is treated as opaque: it is never classified read-only, so it is never auto-allowed.
 *
 * Honest limits, stated here beside the list (brief §5.6): reading a command's text cannot confine it. This list, the
 * permission gate, the read-only classification and the person's eyes are the protection for `run_command`; it is
 * never sandboxed. Expansion of an environment variable or a shell feature the parser does not model can hide a
 * command from this list. The list is kept as data so it can grow.
 */

export interface ParsedSegment {
  /** The program, lower-cased and stripped of a path and a Windows extension (`C:\Windows\system32\del.exe` → `del`). */
  program: string;
  /** The arguments after the program, with their quotes removed. */
  args: string[];
  /** Cairn could not see inside this segment (e.g. a PowerShell encoded command), so it may not be treated as safe. */
  opaque: boolean;
  /** The segment as written, for a message. */
  raw: string;
}

export interface Classification {
  readOnly: boolean;
  destructive?: { reason: string; rule: string };
  segments: ParsedSegment[];
}

interface DestructiveRule {
  id: string;
  reason: string;
  /** Returns true when a parsed segment is this destructive command. */
  match(seg: ParsedSegment): boolean;
}

const strip = (token: string): string => token.replace(/^['"]|['"]$/g, "");
const bare = (program: string): string => {
  const noQuote = strip(program);
  const base = noQuote.replace(/\\/g, "/").split("/").pop() ?? noQuote;
  return base.replace(/\.(exe|cmd|bat|com|ps1)$/i, "").toLowerCase();
};

/** A whole argument string, lower-cased, for scanning for flags and targets. */
const argLine = (seg: ParsedSegment): string => seg.args.map((a) => a.toLowerCase()).join(" ");
const hasFlag = (seg: ParsedSegment, ...flags: string[]): boolean => seg.args.some((a) => flags.includes(a.toLowerCase()));
/** A target that is a filesystem or drive root (`/`, `C:\`, `C:`, `\`, `~`, `*`, `.` at top, a drive glob). */
const rootish = (t: string): boolean => {
  const s = strip(t).toLowerCase();
  return s === "/" || s === "\\" || s === "~" || s === "*" || s === "." || s === "./" || s === ".\\" || /^[a-z]:[\\/]?$/.test(s) || /^[a-z]:[\\/]\*?$/.test(s) || s === "/*";
};
const targetsRoot = (seg: ParsedSegment): boolean => seg.args.some(rootish);

/**
 * The maintained destructive list. Each entry: an id, the reason shown to the person, and how it is recognized on a
 * parsed segment. Grouped by the categories brief §5.6.3 names.
 */
export const DESTRUCTIVE_RULES: DestructiveRule[] = [
  // ── Recursive deletes at a root ──────────────────────────────────────────────────────────────────────────────
  { id: "rm-rf-root", reason: "Recursively deletes a filesystem or drive root.", match: (s) => ((s.program === "rm" && hasFlag(s, "-rf", "-fr", "-r", "-R", "--recursive")) || s.program === "rimraf") && targetsRoot(s) },
  { id: "del-s-root", reason: "Deletes a whole drive or folder tree from the root.", match: (s) => (s.program === "del" || s.program === "erase") && /\/s\b/.test(argLine(s)) && targetsRoot(s) },
  { id: "rmdir-s-root", reason: "Removes a folder tree (/s) at a root.", match: (s) => (s.program === "rd" || s.program === "rmdir") && /\/s\b/.test(argLine(s)) && targetsRoot(s) },
  { id: "ps-remove-recurse-root", reason: "Recursively force-removes items at a root.", match: (s) => s.program === "remove-item" && /-recurse\b/.test(argLine(s)) && (/-force\b/.test(argLine(s)) || true) && targetsRoot(s) },

  // ── Disk and partition tools ─────────────────────────────────────────────────────────────────────────────────
  { id: "format", reason: "Formats a disk or volume, destroying everything on it.", match: (s) => s.program === "format" && s.args.length > 0 },
  { id: "diskpart", reason: "Runs diskpart, which can wipe partitions.", match: (s) => s.program === "diskpart" },
  { id: "mkfs", reason: "Makes a new filesystem, erasing the device.", match: (s) => /^mkfs(\..+)?$/.test(s.program) },
  { id: "fdisk", reason: "Edits the partition table.", match: (s) => s.program === "fdisk" || s.program === "sfdisk" || s.program === "parted" || s.program === "gparted" },
  { id: "dd-of", reason: "dd writing to a device wipes it.", match: (s) => s.program === "dd" && s.args.some((a) => /^of=(\/dev\/|\\\\[.?]\\|physicaldrive|[a-z]:$)/i.test(a)) },
  { id: "wipe", reason: "Erases a device or free space.", match: (s) => s.program === "wipefs" || s.program === "blkdiscard" || s.program === "shred" || (s.program === "cipher" && /\/w/.test(argLine(s))) },

  // ── Shutdown and reboot ──────────────────────────────────────────────────────────────────────────────────────
  { id: "shutdown", reason: "Shuts the machine down or reboots it.", match: (s) => s.program === "shutdown" || s.program === "poweroff" || s.program === "halt" || s.program === "reboot" || s.program === "stop-computer" || s.program === "restart-computer" || (s.program === "init" && (s.args[0] === "0" || s.args[0] === "6")) },

  // ── Registry and credential-store edits ──────────────────────────────────────────────────────────────────────
  { id: "reg-delete", reason: "Deletes, imports or unloads registry keys.", match: (s) => s.program === "reg" && ["delete", "import", "unload", "restore"].includes((s.args[0] ?? "").toLowerCase()) },
  { id: "ps-registry", reason: "Removes or rewrites registry items.", match: (s) => (s.program === "remove-item" || s.program === "remove-itemproperty" || s.program === "set-itemproperty" || s.program === "new-itemproperty") && /\bhk(lm|cu|cr|u|cc)\b|\bregistry::/.test(argLine(s)) },
  { id: "cred-store", reason: "Edits a stored-credential or secret vault.", match: (s) => s.program === "cmdkey" || s.program === "vaultcmd" || s.program === "secret-tool" || s.program === "remove-secret" || (s.program === "security" && /delete-/.test(argLine(s))) },

  // ── History-rewriting pushes (P12 owns the full rule; the obvious forms are refused now, THREAT-MODEL R7) ─────
  { id: "git-force-push", reason: "Force-pushes, which can rewrite or erase remote history.", match: (s) => s.program === "git" && (s.args[0] ?? "").toLowerCase() === "push" && hasFlag(s, "-f", "--force", "--force-with-lease", "--mirror") },
  { id: "git-filter", reason: "Rewrites git history across the repository.", match: (s) => s.program === "git" && ["filter-branch", "filter-repo"].includes((s.args[0] ?? "").toLowerCase()) },
];

/**
 * Commands that only read. Used by Auto mode's base rules and to label a command. Conservative: anything not here is
 * treated as able to change something, so it is asked about rather than silently run.
 */
export const READ_ONLY_PROGRAMS = new Set([
  "ls", "dir", "pwd", "cd", "echo", "cat", "type", "head", "tail", "wc", "nl", "stat", "file", "tree",
  "grep", "rg", "findstr", "where", "which", "whoami", "hostname", "date", "uptime", "df", "du", "env", "printenv", "set",
  "node", "npm", "pnpm", "yarn", "python", "python3", "cls", "clear",
  "get-childitem", "get-content", "get-location", "get-item", "select-string", "test-path", "measure-object", "get-command", "get-process", "resolve-path", "get-help",
  "git", // only the read-only git subcommands below are treated as read-only
]);

const READ_ONLY_GIT = new Set(["status", "log", "diff", "show", "branch", "remote", "config", "rev-parse", "ls-files", "describe", "blame", "shortlog", "tag", "whatchanged", "cat-file", "grep"]);

const WRAPPERS = new Set(["cmd", "sh", "bash", "zsh", "powershell", "pwsh"]);

/** Split a command line on top-level shell separators, respecting quotes. */
export function splitPipeline(command: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      parts.push(cur);
      cur = "";
      i++;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "\r") {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

/** Tokenize one command, keeping quoted groups together but recording their text without the quotes. */
export function tokenize(part: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let had = false;
  for (let i = 0; i < part.length; i++) {
    const ch = part[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      had = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      had = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (had) {
        tokens.push(cur);
        cur = "";
        had = false;
      }
      continue;
    }
    cur += ch;
    had = true;
  }
  if (had) tokens.push(cur);
  return tokens;
}

/** Parse a command into segments, unwrapping one level of a shell wrapper (`cmd /c`, `powershell -Command`, `sh -c`). */
export function parseCommand(command: string, depth = 0): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  for (const part of splitPipeline(command)) {
    const tokens = tokenize(part);
    if (tokens.length === 0) continue;
    const program = bare(tokens[0] ?? "");
    const args = tokens.slice(1);
    if (depth < 3 && WRAPPERS.has(program)) {
      const unwrapped = unwrap(program, args);
      if (unwrapped.opaque) {
        segments.push({ program, args: args.map(strip), opaque: true, raw: part });
        continue;
      }
      if (unwrapped.inner !== undefined) {
        segments.push(...parseCommand(unwrapped.inner, depth + 1));
        continue;
      }
    }
    segments.push({ program, args: args.map(strip), opaque: false, raw: part });
  }
  return segments;
}

/** Find the inner command a wrapper runs, or mark it opaque (an encoded command cannot be read). */
function unwrap(program: string, args: string[]): { inner?: string; opaque: boolean } {
  if (program === "cmd") {
    const i = args.findIndex((a) => /^\/[ck]$/i.test(a));
    if (i >= 0) return { inner: args.slice(i + 1).map(strip).join(" "), opaque: false };
  } else if (program === "powershell" || program === "pwsh") {
    if (args.some((a) => /^-(e|ec|enc|encodedcommand)$/i.test(a))) return { opaque: true };
    const i = args.findIndex((a) => /^-c(ommand)?$/i.test(a));
    if (i >= 0) return { inner: args.slice(i + 1).map(strip).join(" "), opaque: false };
  } else if (program === "sh" || program === "bash" || program === "zsh") {
    const i = args.findIndex((a) => a === "-c");
    if (i >= 0) return { inner: strip(args[i + 1] ?? ""), opaque: false };
  }
  return { opaque: false };
}

function segmentReadOnly(seg: ParsedSegment): boolean {
  if (seg.opaque) return false;
  if (!READ_ONLY_PROGRAMS.has(seg.program)) return false;
  if (seg.program === "git") return READ_ONLY_GIT.has((seg.args[0] ?? "").toLowerCase());
  // npm/pnpm/yarn: only their read-only subcommands.
  if (seg.program === "npm" || seg.program === "pnpm" || seg.program === "yarn") {
    return ["ls", "list", "view", "outdated", "why", "config", "-v", "--version", "root", "bin"].includes((seg.args[0] ?? "").toLowerCase());
  }
  // node/python run arbitrary code: read-only only when just asked for a version.
  if (seg.program === "node" || seg.program === "python" || seg.program === "python3") {
    return seg.args.length === 0 || ["-v", "--version"].includes((seg.args[0] ?? "").toLowerCase());
  }
  return true;
}

/** Classify a command: is it read-only, and does any part match the destructive list? */
export function classifyCommand(command: string): Classification {
  const segments = parseCommand(command);
  for (const seg of segments) {
    for (const rule of DESTRUCTIVE_RULES) {
      if (rule.match(seg)) return { readOnly: false, destructive: { reason: rule.reason, rule: rule.id }, segments };
    }
  }
  const readOnly = segments.length > 0 && segments.every(segmentReadOnly);
  return { readOnly, segments };
}
