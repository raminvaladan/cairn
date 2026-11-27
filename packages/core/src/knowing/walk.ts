/**
 * The project's files as Cairn knows them (M2): what the project itself keeps, never what it ignores.
 *
 * In a git repository the list is git's own (`git ls-files --cached --others --exclude-standard`): every `.gitignore`,
 * `.git/info/exclude` and the global excludes apply exactly as git applies them. Without git (not a repository, or git
 * not installed) the folder is walked with the root `.gitignore` read by {@link IgnoreRules} (the common syntax; nested
 * `.gitignore` files are not read then, which the map says). In both cases dependencies and build output are always
 * left out ({@link ALWAYS_SKIPPED}), and so is a file whose name the secret scanner flags (`.env`, key files…): it is
 * counted, never listed. Content is not read here.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { credentialName } from "@cairn/tools";
import { git } from "../environments/git.js";

/** Folders that are dependencies, build output or caches in every ecosystem Cairn meets: never indexed or summarised. */
export const ALWAYS_SKIPPED = new Set([
  "node_modules", ".git", ".hg", ".svn", "dist", "build", "out", "coverage", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", ".parcel-cache",
  ".vite", ".output", "target", "__pycache__", ".venv", "venv", ".tox", ".mypy_cache", ".pytest_cache", "bower_components", "vendor", ".gradle",
  "release", ".cairn", "test-results", "playwright-report", ".yarn", ".pnpm-store",
]);
/** Files that are generated even when kept: lockfiles, minified bundles, source maps. Listed in the map, never parsed. */
export const GENERATED = /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|npm-shrinkwrap\.json|Cargo\.lock|poetry\.lock|composer\.lock|go\.sum)$|\.min\.(?:js|css)$|\.map$|\.d\.ts\.map$/;
/** Most files Cairn lists in one project; past it the map says the rest were not looked at. */
export const MAX_FILES = 30_000;

export interface WalkFile {
  /** Path from the project folder, with `/`. */
  rel: string;
  size: number;
  mtimeMs: number;
}

export interface Walk {
  files: WalkFile[];
  /** Whether git gave the list (its own ignore rules) or Cairn walked the folder. */
  git: boolean;
  /** The ignored or skipped folders and files at the top of what git or Cairn left out (for the map). */
  ignoredTop: string[];
  skipped: { ignored: number; secret: number };
  /** True when {@link MAX_FILES} was reached. */
  truncated: boolean;
}

const norm = (p: string): string => p.replace(/\\/g, "/");

function skippedByRule(rel: string): boolean {
  return rel.split("/").some((part) => ALWAYS_SKIPPED.has(part));
}

/** The project's files, its ignore rules applied. Never throws: an unreadable folder is an empty list. */
export async function walkProject(folder: string, signal?: AbortSignal): Promise<Walk> {
  const listed = await git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], folder, 30_000, undefined, signal);
  if (listed.ok) return fromGit(folder, listed.stdout, signal);
  return fromWalk(folder, signal);
}

async function fromGit(folder: string, stdout: string, signal?: AbortSignal): Promise<Walk> {
  const names = [...new Set(stdout.split("\u0000").filter(Boolean).map(norm))];
  const skipped = { ignored: 0, secret: 0 };
  const keep: string[] = [];
  const top = new Set<string>();
  for (const rel of names) {
    if (skippedByRule(rel)) {
      skipped.ignored++;
      top.add(rel.split("/").find((p) => ALWAYS_SKIPPED.has(p)) ?? rel);
      continue;
    }
    if (credentialName(basename(rel)).secret) {
      skipped.secret++;
      continue;
    }
    keep.push(rel);
  }
  // What git ignores here, collapsed to folders (for the map's "generated or ignored" line), bounded.
  const ignored = await git(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], folder, 30_000, undefined, signal);
  if (ignored.ok) {
    const entries = ignored.stdout.split("\u0000").filter(Boolean).map(norm);
    skipped.ignored += entries.length;
    for (const e of entries.slice(0, 200)) top.add(e.replace(/\/$/, "").split("/")[0]!);
  }
  const truncated = keep.length > MAX_FILES;
  const files = await statAll(folder, keep.slice(0, MAX_FILES), signal);
  return { files, git: true, ignoredTop: [...top].sort().slice(0, 40), skipped, truncated };
}

async function statAll(folder: string, rels: readonly string[], signal?: AbortSignal): Promise<WalkFile[]> {
  const out: WalkFile[] = [];
  for (let i = 0; i < rels.length; i += 128) {
    if (signal?.aborted) break;
    const batch = rels.slice(i, i + 128);
    const stats = await Promise.all(batch.map((rel) => stat(join(folder, rel)).catch(() => undefined)));
    stats.forEach((s, j) => {
      if (s?.isFile()) out.push({ rel: batch[j]!, size: s.size, mtimeMs: Math.floor(s.mtimeMs) });
    });
  }
  return out;
}

async function fromWalk(folder: string, signal?: AbortSignal): Promise<Walk> {
  let rules = new IgnoreRules([]);
  try {
    rules = new IgnoreRules((await readFile(join(folder, ".gitignore"), "utf8")).split(/\r?\n/));
  } catch {
    // no .gitignore: only the always-skipped folders
  }
  const skipped = { ignored: 0, secret: 0 };
  const top = new Set<string>();
  const rels: string[] = [];
  const queue: string[] = [""];
  while (queue.length > 0 && rels.length <= MAX_FILES) {
    if (signal?.aborted) break;
    const dir = queue.shift()!;
    let entries;
    try {
      entries = await readdir(join(folder, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      // An .asar archive is never descended into or read (Electron keeps it locked on Windows).
      if (/\.asar$/i.test(e.name)) {
        skipped.ignored++;
        if (!dir) top.add(e.name);
        continue;
      }
      if (e.isDirectory()) {
        if (ALWAYS_SKIPPED.has(e.name) || rules.ignored(rel, true)) {
          skipped.ignored++;
          if (!dir) top.add(e.name);
          continue;
        }
        queue.push(rel);
      } else if (e.isFile()) {
        if (rules.ignored(rel, false)) {
          skipped.ignored++;
          if (!dir) top.add(e.name);
          continue;
        }
        if (credentialName(e.name).secret) {
          skipped.secret++;
          continue;
        }
        rels.push(rel);
      }
    }
  }
  const truncated = rels.length > MAX_FILES;
  const files = await statAll(folder, rels.slice(0, MAX_FILES), signal);
  return { files, git: false, ignoredTop: [...top].sort().slice(0, 40), skipped, truncated };
}

/**
 * The common `.gitignore` syntax, for a folder without git: `#` comments, `!` negation, a leading `/` (anchored), a
 * trailing `/` (folders only), `*`, `?`, `**`, character classes. The last matching rule wins, as in git. Not
 * implemented: a parent folder ignored stopping a negation inside it (git's rule), escapes other than `\#` and `\!`.
 */
export class IgnoreRules {
  readonly #rules: { re: RegExp; negate: boolean; dirOnly: boolean }[] = [];

  constructor(lines: readonly string[]) {
    for (const raw of lines) {
      let line = raw.replace(/\s+$/, "");
      if (!line || line.startsWith("#")) continue;
      let negate = false;
      if (line.startsWith("!")) {
        negate = true;
        line = line.slice(1);
      } else if (line.startsWith("\\!") || line.startsWith("\\#")) line = line.slice(1);
      let dirOnly = false;
      if (line.endsWith("/")) {
        dirOnly = true;
        line = line.slice(0, -1);
      }
      if (!line) continue;
      const anchored = line.startsWith("/") || line.slice(0, -1).includes("/");
      if (line.startsWith("/")) line = line.slice(1);
      const body = globToRegex(line);
      this.#rules.push({ re: new RegExp(`${anchored ? "^" : "(?:^|/)"}${body}(?:/.*)?$`), negate, dirOnly });
    }
  }

  ignored(rel: string, isDir: boolean): boolean {
    let out = false;
    for (const r of this.#rules) {
      if (r.dirOnly && !isDir) {
        // A folder-only rule matches a file only through one of its parent folders.
        const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
        if (parent && r.re.test(parent)) out = !r.negate;
        continue;
      }
      if (r.re.test(rel)) out = !r.negate;
    }
    return out;
  }
}

function globToRegex(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/";
        out += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end < 0) out += "\\[";
      else {
        out += `[${glob.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else out += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return out;
}
