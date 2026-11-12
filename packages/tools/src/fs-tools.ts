/**
 * The file tools (brief §5.4): `read_file`, `list_dir`, `glob`, `write_file`, `edit_file`. Every one goes through the
 * single {@link Confiner} built from the session's folders, so Guard 1 (confinement) cannot be skipped — a structural
 * test (`guards.test.ts`) feeds each file tool an outside path and fails if any does not refuse.
 *
 * Writes go through {@link writeConfined}: the existing bytes are backed up (Guard 2) before anything changes, the new
 * bytes are written to a temporary name in the same folder and renamed over the target (so a crash never leaves a
 * half-written file), and the file's byte-order mark and dominant line ending are kept. A file that is not valid
 * UTF-8 is never decoded as text: `read_file` reports it as binary and `edit_file` refuses, so bytes are never mangled.
 */
import { createHash } from "node:crypto";
import { closeSync, fstatSync, mkdirSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { z } from "zod";
import { Confiner, underRoot } from "./confine.js";
import { defineTool, type FileEffect, type ToolContext, type ToolOutcome } from "./tool.js";

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** The names of the file tools: the confinement test enumerates these so a new one cannot forget the guard. */
export const FILE_TOOL_NAMES = ["read_file", "list_dir", "glob", "write_file", "edit_file"] as const;

/** Largest file `read_file` returns whole, and the most `edit_file`/`write_file` rewrite: a guard, not a promise. */
const MAX_FILE_BYTES = 2_000_000;
const MAX_LIST = 1_000;
const MAX_GLOB = 1_000;

const UTF8_BOM = "﻿";

function confiner(ctx: ToolContext): Confiner {
  return new Confiner(ctx.services.roots);
}

/** Decode UTF-8 strictly; null when the bytes are not valid UTF-8 (so they are never shown mangled). */
function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function countLines(text: string): number {
  if (text === "") return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function refuseConfinement(reason: string): ToolOutcome {
  return { kind: "result", ok: false, output: reason, refusedGuard: "confinement" };
}

// ─── read_file ────────────────────────────────────────────────────────────────────────────────────────────────

export const readFileTool = defineTool({
  name: "read_file",
  description:
    "Read a text file in the project. Give its path (absolute, or relative to the project folder). " +
    "Optionally give a 1-based start line and a count of lines to read only part of a large file. " +
    "Returns the text with line numbers. A file that is not text is reported as binary, not shown.",
  input: z.strictObject({
    path: z.string().min(1).max(4096),
    startLine: z.number().int().positive().optional().describe("1-based first line to read."),
    lineCount: z.number().int().positive().max(5000).optional().describe("How many lines to read from startLine."),
  }),
  kind: "read",
  origin: "file",
  run(input, ctx) {
    const c = confiner(ctx);
    const opened = c.open(input.path, "r");
    if (!opened.ok) return Promise.resolve(refuseConfinement(opened.reason));
    try {
      const stats = fstatSync(opened.fd);
      if (stats.isDirectory()) return Promise.resolve({ kind: "result", ok: false, output: `${underRoot(opened.real, c.roots)} is a folder. Use list_dir to see what is in it.` });
      if (stats.size > MAX_FILE_BYTES) {
        return Promise.resolve({
          kind: "result",
          ok: false,
          output: `${underRoot(opened.real, c.roots)} is ${stats.size} bytes, larger than the ${MAX_FILE_BYTES}-byte limit for reading whole. Read part of it with startLine and lineCount, or search it with grep.`,
        });
      }
      const buffer = Buffer.alloc(stats.size);
      let read = 0;
      while (read < stats.size) {
        const n = readSync(opened.fd, buffer, read, stats.size - read, read);
        if (n <= 0) break;
        read += n;
      }
      const text = decodeUtf8(buffer.subarray(0, read));
      if (text === null) {
        return Promise.resolve({ kind: "result", ok: true, output: `[${underRoot(opened.real, c.roots)} is a binary file (${stats.size} bytes), not valid UTF-8 text, so its contents are not shown.]` });
      }
      return Promise.resolve({ kind: "result", ok: true, output: numberLines(text, input.startLine, input.lineCount, underRoot(opened.real, c.roots)) });
    } finally {
      closeSync(opened.fd);
    }
  },
});

function numberLines(text: string, startLine: number | undefined, lineCount: number | undefined, name: string): string {
  const lines = text.split("\n");
  // A trailing newline makes a final empty element; drop it so the count is the real line count.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const from = startLine ? startLine - 1 : 0;
  const to = lineCount ? Math.min(lines.length, from + lineCount) : lines.length;
  if (from >= lines.length && lines.length > 0) return `[${name} has ${lines.length} lines; line ${startLine} is past the end.]`;
  const width = String(to).length;
  const body = lines.slice(from, to).map((line, i) => `${String(from + i + 1).padStart(width, " ")} | ${line}`).join("\n");
  const header = startLine || lineCount ? `[${name}, lines ${from + 1}–${to} of ${lines.length}]\n` : "";
  return header + body;
}

// ─── list_dir ─────────────────────────────────────────────────────────────────────────────────────────────────

export const listDirTool = defineTool({
  name: "list_dir",
  description: "List the entries of a folder in the project. Give its path. Returns each entry marked as a folder, file or link, with file sizes.",
  input: z.strictObject({ path: z.string().min(1).max(4096).optional().describe("The folder; the project root if left out.") }),
  kind: "read",
  origin: "file",
  run(input, ctx) {
    const c = confiner(ctx);
    const target = input.path ?? c.base;
    const s = c.stat(target);
    if (!s.ok) return Promise.resolve(refuseConfinement(s.reason));
    if (!s.stats.isDirectory()) return Promise.resolve({ kind: "result", ok: false, output: `${underRoot(s.real, c.roots)} is a file, not a folder. Use read_file.` });
    let entries;
    try {
      entries = readdirSync(s.real, { withFileTypes: true });
    } catch (error) {
      return Promise.resolve({ kind: "result", ok: false, output: `Could not list ${underRoot(s.real, c.roots)}: ${(error as Error).message}` });
    }
    entries.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    const shown = entries.slice(0, MAX_LIST);
    const lines = shown.map((e) => {
      if (e.isDirectory()) return `  <dir>  ${e.name}/`;
      if (e.isSymbolicLink()) return `  <link> ${e.name}`;
      let size: string;
      try {
        size = String(statSync(join(s.real, e.name)).size);
      } catch {
        size = "?";
      }
      return `  ${size.padStart(8, " ")}  ${e.name}`;
    });
    const extra = entries.length > MAX_LIST ? `\n[${entries.length - MAX_LIST} more entries not shown.]` : "";
    const name = underRoot(s.real, c.roots) || ".";
    return Promise.resolve({ kind: "result", ok: true, output: `${name} (${entries.length} entries):\n${lines.join("\n")}${extra}` });
  },
});

// ─── glob ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const globTool = defineTool({
  name: "glob",
  description:
    "Find files whose path matches a glob pattern, like \"src/**/*.ts\" or \"**/package.json\". " +
    "Matches are relative to the project folder (or the given path). Returns the matching paths, most recently changed first.",
  input: z.strictObject({
    pattern: z.string().min(1).max(1024),
    path: z.string().min(1).max(4096).optional().describe("The folder to search under; the project root if left out."),
  }),
  kind: "read",
  origin: "file",
  run(input, ctx) {
    const c = confiner(ctx);
    const base = input.path ?? c.base;
    const s = c.stat(base);
    if (!s.ok) return Promise.resolve(refuseConfinement(s.reason));
    if (!s.stats.isDirectory()) return Promise.resolve({ kind: "result", ok: false, output: `${underRoot(s.real, c.roots)} is not a folder.` });
    const re = globToRegExp(input.pattern);
    const hits: { path: string; mtime: number }[] = [];
    walk(s.real, s.real, c, re, hits);
    hits.sort((a, b) => b.mtime - a.mtime);
    const shown = hits.slice(0, MAX_GLOB);
    if (shown.length === 0) return Promise.resolve({ kind: "result", ok: true, output: `No file under ${underRoot(s.real, c.roots) || "."} matches "${input.pattern}".` });
    const extra = hits.length > MAX_GLOB ? `\n[${hits.length - MAX_GLOB} more matches not shown; narrow the pattern.]` : "";
    return Promise.resolve({ kind: "result", ok: true, output: `${shown.length} match${shown.length === 1 ? "" : "es"} for "${input.pattern}":\n${shown.map((h) => h.path).join("\n")}${extra}` });
  },
});

/** Folders a glob never descends into: they are large and never the answer. */
const SKIP_DIRS = new Set(["node_modules", ".git", ".hg", ".svn", "dist", "out", ".next", "coverage"]);

function walk(dir: string, base: string, c: Confiner, re: RegExp, hits: { path: string; mtime: number }[], depth = 0): void {
  if (depth > 40 || hits.length > MAX_GLOB * 4) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, base, c, re, hits, depth + 1);
    } else if (e.isFile()) {
      const rel = relative(base, full).split(sep).join("/");
      if (re.test(rel)) {
        let mtime = 0;
        try {
          mtime = statSync(full).mtimeMs;
        } catch {
          /* ignore */
        }
        hits.push({ path: rel, mtime });
      }
    }
    // Symbolic links are not followed by glob: a link out of the tree must not widen the search.
  }
}

/** A small glob compiler: `**` crosses folders, `*` and `?` stay within a segment, `{a,b}` alternates, `[..]` a class. */
export function globToRegExp(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // `**/` or `**` — match across segments (including none).
        if (pattern[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") re += "[^/]";
    else if (ch === "{") {
      const end = pattern.indexOf("}", i);
      if (end === -1) re += "\\{";
      else {
        re += `(?:${pattern.slice(i + 1, end).split(",").map(escapeRe).join("|")})`;
        i = end;
      }
    } else if (ch === "[") {
      const end = pattern.indexOf("]", i);
      if (end === -1) re += "\\[";
      else {
        re += `[${pattern.slice(i + 1, end)}]`;
        i = end;
      }
    } else re += escapeRe(ch ?? "");
  }
  return new RegExp(`^${re}$`, process.platform === "win32" ? "i" : "");
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ─── writing: the shared path for write_file and edit_file (Guard 2 lives here) ─────────────────────────────────

export interface WriteResult {
  effect: FileEffect;
  backup: { path: string; hash: string | null; bytes: number; existed: boolean };
}

/**
 * Back up the existing bytes (Guard 2), then write `newBytes` atomically (temp + rename). Returns the file effect and
 * the backup for the loop to record. The caller has already confined `real`.
 */
export function writeConfined(real: string, newBytes: Uint8Array, before: Uint8Array | null, ctx: ToolContext, name: string): WriteResult {
  const beforeHash = before ? sha256(before) : null;
  // Guard 2: store the existing bytes (if any) so rewind can restore them. `existed` here means the FILE existed
  // before this write (what rewind needs), not whether the store happened to already hold these bytes.
  if (before) ctx.services.backup(before);
  const dir = dirname(real);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.${randomName()}.cairn-tmp`);
  try {
    writeFileSync(temp, newBytes);
    renameSync(temp, real);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  const afterText = decodeUtf8(newBytes) ?? "";
  const beforeText = before ? decodeUtf8(before) ?? "" : "";
  const effect: FileEffect = { path: name, beforeHash, afterHash: sha256(newBytes), added: Math.max(0, countLines(afterText) - countLines(beforeText)), removed: Math.max(0, countLines(beforeText) - countLines(afterText)) };
  return { effect, backup: { path: name, hash: beforeHash, bytes: before ? before.length : 0, existed: before !== null } };
}

function randomName(): string {
  return createHash("sha256").update(`${process.pid}:${Date.now()}:${Math.random()}`).digest("hex").slice(0, 16);
}

// ─── write_file ───────────────────────────────────────────────────────────────────────────────────────────────

export const writeFileTool = defineTool({
  name: "write_file",
  description:
    "Write a file in the project, creating it or replacing its whole contents. Give the path and the full new content. " +
    "The old contents are backed up first, so the change can be undone. Use edit_file for a small change to a large file.",
  input: z.strictObject({ path: z.string().min(1).max(4096), content: z.string().max(5_000_000) }),
  kind: "write",
  origin: "file",
  run(input, ctx) {
    const c = confiner(ctx);
    const resolved = c.resolve(input.path);
    if (!resolved.ok) return Promise.resolve(refuseConfinement(resolved.reason));
    let before: Uint8Array | null = null;
    if (resolved.existed) {
      const opened = c.open(input.path, "r");
      if (!opened.ok) return Promise.resolve(refuseConfinement(opened.reason));
      try {
        const st = fstatSync(opened.fd);
        if (st.isDirectory()) return Promise.resolve({ kind: "result", ok: false, output: `${underRoot(resolved.real, c.roots)} is a folder.` });
        before = readFileSync(opened.real);
      } finally {
        closeSync(opened.fd);
      }
    }
    const name = underRoot(resolved.real, c.roots);
    const newBytes = Buffer.from(input.content, "utf8");
    let w: WriteResult;
    try {
      w = writeConfined(resolved.real, newBytes, before, ctx, name);
    } catch (error) {
      return Promise.resolve({ kind: "result", ok: false, output: `Could not write ${name}: ${(error as Error).message}` });
    }
    const verb = resolved.existed ? "Rewrote" : "Created";
    return Promise.resolve({ kind: "result", ok: true, output: `${verb} ${name} (${newBytes.length} bytes).`, fileEffects: [w.effect], backups: [w.backup] });
  },
});

// ─── edit_file ────────────────────────────────────────────────────────────────────────────────────────────────

export const editFileTool = defineTool({
  name: "edit_file",
  description:
    "Change part of a text file by replacing an exact piece of its text. Give the path, the exact old text, and the new text. " +
    "The old text must appear exactly once (otherwise the edit is refused so nothing wrong is changed); set replaceAll to replace every occurrence. " +
    "The file's line endings and encoding are kept, and the old contents are backed up first.",
  input: z.strictObject({
    path: z.string().min(1).max(4096),
    old: z.string().min(1).max(1_000_000).describe("The exact text to replace. Use \\n for line breaks; the file's real line endings are kept."),
    new: z.string().max(1_000_000),
    replaceAll: z.boolean().optional().describe("Replace every occurrence instead of refusing a non-unique match."),
  }),
  kind: "write",
  origin: "file",
  run(input, ctx) {
    const c = confiner(ctx);
    const opened = c.open(input.path, "r");
    if (!opened.ok) return Promise.resolve(refuseConfinement(opened.reason));
    let before: Uint8Array;
    try {
      const st = fstatSync(opened.fd);
      if (st.isDirectory()) return Promise.resolve({ kind: "result", ok: false, output: `${underRoot(opened.real, c.roots)} is a folder.` });
      if (st.size > MAX_FILE_BYTES) return Promise.resolve({ kind: "result", ok: false, output: `${underRoot(opened.real, c.roots)} is ${st.size} bytes, too large to edit as one piece.` });
      before = readFileSync(opened.real);
    } finally {
      closeSync(opened.fd);
    }
    const name = underRoot(opened.real, c.roots);
    const text = decodeUtf8(before);
    if (text === null) return Promise.resolve({ kind: "result", ok: false, output: `${name} is not valid UTF-8 text, so it cannot be edited as text. (Its bytes are left untouched.)` });

    // TextDecoder strips a leading BOM, so detect it from the raw bytes; `text` is already without it.
    const hasBom = before[0] === 0xef && before[1] === 0xbb && before[2] === 0xbf;
    const body = text;
    const eol = detectEol(body);
    // Match on a \n-normalized copy so the model can write \n even in a CRLF file; write back in the file's own EOL.
    const norm = body.replace(/\r\n/g, "\n");
    const oldNorm = input.old.replace(/\r\n/g, "\n");
    const occurrences = countOccurrences(norm, oldNorm);
    if (occurrences === 0) {
      return Promise.resolve({ kind: "result", ok: false, output: `The old text was not found in ${name}, so nothing was changed. Read the file and copy the exact text, including indentation.` });
    }
    if (occurrences > 1 && !input.replaceAll) {
      return Promise.resolve({ kind: "result", ok: false, output: `The old text appears ${occurrences} times in ${name}, so it is not unique and nothing was changed. Add surrounding lines to make it unique, or set replaceAll to replace every occurrence.` });
    }
    const newNorm = input.new.replace(/\r\n/g, "\n");
    const replaced = input.replaceAll ? norm.split(oldNorm).join(newNorm) : norm.replace(oldNorm, () => newNorm);
    const finalText = (hasBom ? UTF8_BOM : "") + (eol === "\r\n" ? replaced.replace(/\n/g, "\r\n") : replaced);
    const newBytes = Buffer.from(finalText, "utf8");
    let w: WriteResult;
    try {
      w = writeConfined(opened.real, newBytes, before, ctx, name);
    } catch (error) {
      return Promise.resolve({ kind: "result", ok: false, output: `Could not write ${name}: ${(error as Error).message}` });
    }
    const n = input.replaceAll ? occurrences : 1;
    return Promise.resolve({ kind: "result", ok: true, output: `Edited ${name}: replaced ${n} occurrence${n === 1 ? "" : "s"} (${eol === "\r\n" ? "CRLF" : "LF"} line endings kept).`, fileEffects: [w.effect], backups: [w.backup] });
  },
});

function detectEol(text: string): "\r\n" | "\n" {
  let crlf = 0;
  let lf = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      if (i > 0 && text.charCodeAt(i - 1) === 13) crlf++;
      else lf++;
    }
  }
  return crlf > lf ? "\r\n" : "\n";
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === "") return 0;
  let n = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return n;
    n++;
    from = at + needle.length;
  }
}

/** The file tools, in the order the registry sorts them anyway. */
export const FILE_TOOLS = [readFileTool, listDirTool, globTool, writeFileTool, editFileTool];
