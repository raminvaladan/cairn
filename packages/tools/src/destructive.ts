/**
 * Guard 3 — destructive commands (brief §5.6.3, THREAT-MODEL G3; D-P12-01: wiping a disk or a root is refused in
 * every mode, every other entry is asked in every mode with its consequences). This is a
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
  destructive?: { reason: string; rule: string; category: DestructiveCategory; consequence: string };
  segments: ParsedSegment[];
}

/**
 * Two categories (D-P12-01, Ramin's decision of 2026-11-13, superseding D-P6-04 in part):
 *  - `wipe`: wiping a whole disk or a filesystem/drive root. Refused in every mode, Bypass included. Nothing else is.
 *  - `ask`: every other entry (formatting and partition tools, shutdown and restart, registry and credential-store
 *    edits, history-rewriting pushes, …). **Asked in every mode**, Bypass and Auto included, never covered by a stored
 *    rule, never offered "always", and run only on a yes. The question tells the person, in plain words, what will
 *    happen, what is lost and whether it can be undone (`consequence`).
 */
export type DestructiveCategory = "wipe" | "ask";

interface DestructiveRule {
  id: string;
  category: DestructiveCategory;
  /** For `ask` entries: what happens, what is lost, whether it can be undone. Shown before the person answers. */
  consequence: string;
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

/** A raw device: `/dev/sda`, `\\.\PhysicalDrive0`. */
const isDevice = (t: string): boolean => /^(\/dev\/|\\\\[.?]\\|physicaldrive)/i.test(strip(t));

/**
 * A `git push` that can rewrite or erase history on the remote: a force flag (alone or in a group such as `-uf`), a
 * `+refspec`, a deletion (`--delete`, `-d`, `:branch`, `--prune`) or `--mirror`. Git's own options before the
 * subcommand (`git -C dir push`) are skipped. A plain push cannot rewrite history: git refuses a non-fast-forward.
 */
export function isHistoryRewritingPush(seg: ParsedSegment): boolean {
  if (seg.program !== "git") return false;
  let i = 0;
  while (i < seg.args.length && (seg.args[i] ?? "").startsWith("-")) i += /^-(C|c)$/.test(seg.args[i] ?? "") ? 2 : 1;
  if ((seg.args[i] ?? "").toLowerCase() !== "push") return false;
  return seg.args.slice(i + 1).some((a) => {
    const l = a.toLowerCase();
    if (/^(--force|--force-with-lease(=.*)?|--force-if-includes|--mirror|--delete|--prune)$/.test(l)) return true;
    if (/^-[a-z]+$/.test(l) && (l.includes("f") || l.includes("d"))) return true;
    return l.startsWith("+") || /^:./.test(l) || /^[^:]+:\+/.test(l);
  });
}

/** What a history-rewriting push question says before the person answers (D-P12-01). */
export const REWRITE_PUSH_CONSEQUENCE =
  "This rewrites the branch on the remote. Commits pushed there by anyone else since your last fetch are lost. It cannot be undone from here.";

/**
 * The maintained destructive list. Each entry: an id, its category, the reason shown to the person, the consequence an
 * `ask` entry states before the answer, and how it is recognized on a parsed segment. Grouped by the categories brief
 * §5.6.3 names; D-P12-01 decides which stay refused.
 */
export const DESTRUCTIVE_RULES: DestructiveRule[] = [
  // ── Wiping a filesystem or drive root: refused in every mode ─────────────────────────────────────────────────
  { id: "rm-rf-root", category: "wipe", consequence: "", reason: "Recursively deletes a filesystem or drive root.", match: (s) => ((s.program === "rm" && hasFlag(s, "-rf", "-fr", "-r", "-R", "--recursive")) || s.program === "rimraf") && targetsRoot(s) },
  { id: "del-s-root", category: "wipe", consequence: "", reason: "Deletes a whole drive or folder tree from the root.", match: (s) => (s.program === "del" || s.program === "erase") && /\/s\b/.test(argLine(s)) && targetsRoot(s) },
  { id: "rmdir-s-root", category: "wipe", consequence: "", reason: "Removes a folder tree (/s) at a root.", match: (s) => (s.program === "rd" || s.program === "rmdir") && /\/s\b/.test(argLine(s)) && targetsRoot(s) },
  { id: "ps-remove-recurse-root", category: "wipe", consequence: "", reason: "Recursively removes items at a root.", match: (s) => s.program === "remove-item" && /-recurse\b/.test(argLine(s)) && targetsRoot(s) },

  // ── Wiping a whole disk: refused in every mode ───────────────────────────────────────────────────────────────
  { id: "dd-of", category: "wipe", consequence: "", reason: "dd writing to a device wipes the whole disk.", match: (s) => s.program === "dd" && s.args.some((a) => /^of=(\/dev\/|\\\\[.?]\\|physicaldrive|[a-z]:$)/i.test(a)) },
  { id: "wipe-device", category: "wipe", consequence: "", reason: "Erases a whole disk or device.", match: (s) => s.program === "wipefs" || s.program === "blkdiscard" || s.program === "clear-disk" || (s.program === "shred" && s.args.some(isDevice)) },

  // ── Disk and partition tools: asked in every mode ────────────────────────────────────────────────────────────
  { id: "format", category: "ask", reason: "Formats a disk or volume.", consequence: "This formats a disk or volume. Every file on it is erased. It cannot be undone.", match: (s) => (s.program === "format" || s.program === "format-volume") && s.args.length > 0 },
  { id: "diskpart", category: "ask", reason: "Runs diskpart, which can delete or change partitions.", consequence: "diskpart can delete, shrink or change partitions. Everything on a partition it removes is lost. It cannot be undone from here.", match: (s) => s.program === "diskpart" },
  { id: "mkfs", category: "ask", reason: "Makes a new filesystem on a device.", consequence: "This makes a new filesystem on a device. Every file on that device is erased. It cannot be undone.", match: (s) => /^mkfs(\..+)?$/.test(s.program) },
  { id: "fdisk", category: "ask", reason: "Edits a disk's partition table.", consequence: "This edits a disk's partition table. A partition it removes or resizes can lose everything on it. It cannot be undone from here.", match: (s) => s.program === "fdisk" || s.program === "sfdisk" || s.program === "parted" || s.program === "gparted" },
  { id: "wipe-free-space", category: "ask", reason: "Overwrites a file or free space so it cannot be recovered.", consequence: "This overwrites data so it can never be recovered. Whatever it overwrites is gone, and Cairn's backups do not cover it. It cannot be undone.", match: (s) => (s.program === "shred" && !s.args.some(isDevice)) || (s.program === "cipher" && /\/w/.test(argLine(s))) },

  // ── Shutdown and restart: asked in every mode ────────────────────────────────────────────────────────────────
  { id: "shutdown", category: "ask", reason: "Shuts the computer down or restarts it.", consequence: "This shuts down or restarts this computer. Unsaved work in every open program is lost, and this session stops. It cannot be called back once it starts.", match: (s) => s.program === "shutdown" || s.program === "poweroff" || s.program === "halt" || s.program === "reboot" || s.program === "stop-computer" || s.program === "restart-computer" || (s.program === "init" && (s.args[0] === "0" || s.args[0] === "6")) },

  // ── Registry and credential-store edits: asked in every mode ─────────────────────────────────────────────────
  { id: "reg-delete", category: "ask", reason: "Deletes, imports or unloads registry keys.", consequence: "This deletes or overwrites Windows registry keys. The settings stored there are lost, and Windows or a program may stop working. Cairn keeps no backup of the registry, so it cannot be undone from here.", match: (s) => s.program === "reg" && ["delete", "import", "unload", "restore"].includes((s.args[0] ?? "").toLowerCase()) },
  { id: "ps-registry", category: "ask", reason: "Removes or rewrites registry values.", consequence: "This removes or rewrites Windows registry values. The settings stored there are lost, and Windows or a program may stop working. Cairn keeps no backup of the registry, so it cannot be undone from here.", match: (s) => (s.program === "remove-item" || s.program === "remove-itemproperty" || s.program === "set-itemproperty" || s.program === "new-itemproperty") && /\bhk(lm|cu|cr|u|cc)\b|\bregistry::/.test(argLine(s)) },
  { id: "cred-store", category: "ask", reason: "Edits this computer's stored credentials.", consequence: "This changes the saved passwords and keys in this computer's credential store. A deleted credential is gone, and you would have to sign in again wherever it was used. It cannot be undone from here.", match: (s) => s.program === "cmdkey" || s.program === "vaultcmd" || s.program === "secret-tool" || s.program === "remove-secret" || (s.program === "security" && /delete-/.test(argLine(s))) },

  // ── History-rewriting pushes and rewrites: asked in every mode ───────────────────────────────────────────────
  { id: "git-force-push", category: "ask", reason: "A push that can rewrite or erase history on the remote.", consequence: REWRITE_PUSH_CONSEQUENCE, match: isHistoryRewritingPush },
  { id: "git-filter", category: "ask", reason: "Rewrites git history across the repository.", consequence: "This rewrites every commit of the repository's history. Commit ids change, and anyone who has the old history has to start again from the new one. Cairn's backups do not cover it, so it cannot be undone from here.", match: (s) => s.program === "git" && ["filter-branch", "filter-repo"].includes((s.args[0] ?? "").toLowerCase()) },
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

const READ_ONLY_GIT = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "describe", "blame", "shortlog", "whatchanged", "cat-file", "grep"]);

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
  // The parser strips quotes and does not model shell redirection or expansion. Ask for these forms.
  if (/[<>`]|\$\(|\$\{|%[^%]+%/.test(seg.raw)) return false;
  if (!READ_ONLY_PROGRAMS.has(seg.program)) return false;
  if (seg.program === "git") {
    const [verb, ...args] = seg.args.map((arg) => arg.toLowerCase());
    if (verb === "branch" || verb === "tag" || verb === "remote") return args.length === 0;
    if (verb === "config") return args.length === 1 && ["--list", "-l"].includes(args[0]!);
    if (args.some((arg) => arg.startsWith("--out") || arg === "--ext-diff")) return false;
    return verb !== undefined && READ_ONLY_GIT.has(verb);
  }
  // npm/pnpm/yarn: only their read-only subcommands.
  if (seg.program === "npm" || seg.program === "pnpm" || seg.program === "yarn") {
    const [verb, subcommand, ...args] = seg.args.map((arg) => arg.toLowerCase());
    if (verb === "config") return subcommand === "list" && args.length === 0;
    return verb !== undefined && ["ls", "list", "view", "outdated", "why", "-v", "--version", "root", "bin"].includes(verb);
  }
  // node/python run arbitrary code: read-only only when just asked for a version.
  if (seg.program === "node" || seg.program === "python" || seg.program === "python3") {
    return seg.args.length === 1 && ["-v", "--version"].includes(seg.args[0]!.toLowerCase());
  }
  if (seg.program === "set") return seg.args.length === 0;
  return true;
}

/** P9: destructive rules from UpFork's remote configuration (brief §9.1). They only ever add: none can remove or soften a bundled rule. */
let serverRules: DestructiveRule[] = [];

/**
 * Replaces the server's destructive rules (P9, `/api/cairn/v1/config` → `commands.destructive`). A rule matches a parsed
 * segment whose program equals its `program`; with `argsPattern`, the lower-cased arguments joined by spaces must match
 * it too. `ask` needs a consequence (else it is dropped); a pattern that does not compile drops the rule. The bundled
 * rules always come first, so a server rule can only make a command stricter. Returns how many were taken.
 */
export function setServerDestructiveRules(rules: readonly { id: string; category: string | null; program: string; argsPattern: string | null; reason: string; consequence: string }[]): number {
  const next: DestructiveRule[] = [];
  for (const r of rules) {
    const category = r.category === "wipe" ? "wipe" : r.category === "ask" ? "ask" : undefined;
    const program = r.program.trim().toLowerCase();
    if (!category || !program || (category === "ask" && !r.consequence.trim())) continue;
    let pattern: RegExp | undefined;
    if (r.argsPattern) {
      try {
        pattern = new RegExp(r.argsPattern);
      } catch {
        continue;
      }
    }
    next.push({ id: `server:${r.id}`.slice(0, 80), category, reason: r.reason.slice(0, 300), consequence: r.consequence.slice(0, 1000), match: (s) => s.program === program && (!pattern || pattern.test(s.args.join(" ").toLowerCase())) });
  }
  serverRules = next;
  return next.length;
}

/** Classify a command: is it read-only, and does any part match the destructive list? */
export function classifyCommand(command: string): Classification {
  const segments = parseCommand(command);
  for (const seg of segments) {
    for (const rule of [...DESTRUCTIVE_RULES, ...serverRules]) {
      if (rule.match(seg)) return { readOnly: false, destructive: { reason: rule.reason, rule: rule.id, category: rule.category, consequence: rule.consequence }, segments };
    }
  }
  const readOnly = segments.length > 0 && segments.every(segmentReadOnly);
  return { readOnly, segments };
}
