/**
 * Is a folder a new, empty project? (P13, D-P13-02.) The architecture gate closes the write tools only there, so the
 * definition is conservative: a folder counts as **new** only when everything in it, down to three levels, is one of
 * the files a project has before any code exists — Markdown and plain-text notes, a licence, git's own folder and
 * files, editor settings, the operating system's leftovers. Any other file (a source file, a manifest such as
 * `package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `*.csproj`, an image, a data file, a lock file) makes it
 * an **existing** project, which is never gated. So is a folder that cannot be read, or one with more than
 * {@link MAX_ENTRIES} entries. A folder that does not exist yet is new.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const IGNORED_DIRS = new Set([".git", ".vscode", ".idea", ".cairn"]);
const IGNORED_FILE = /^(?:readme|license|licence|copying|notice|authors|changelog|contributing|code_of_conduct)(?:\.[a-z0-9]+)?$|\.(?:md|markdown|txt|rst)$|^\.(?:gitignore|gitattributes|gitkeep|editorconfig|ds_store)$|^(?:thumbs\.db|desktop\.ini)$/i;
export const MAX_ENTRIES = 200;
const MAX_DEPTH = 3;

export interface ProjectKind {
  isNew: boolean;
  /** Why, in plain words (the first file that made it an existing project, or that it is empty). */
  why: string;
}

export function projectKind(folder: string): ProjectKind {
  if (!existsSync(folder)) return { isNew: true, why: "The folder does not exist yet." };
  let seen = 0;
  let found: string | undefined;
  const walk = (dir: string, depth: number, rel: string): void => {
    if (found) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      found = rel || ".";
      return;
    }
    for (const e of entries) {
      if (found) return;
      if (++seen > MAX_ENTRIES) {
        found = `more than ${MAX_ENTRIES} entries`;
        return;
      }
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (IGNORED_DIRS.has(e.name.toLowerCase())) continue;
        if (depth >= MAX_DEPTH) {
          found = path;
          return;
        }
        walk(join(dir, e.name), depth + 1, path);
      } else if (!IGNORED_FILE.test(e.name)) {
        found = path;
        return;
      }
    }
  };
  walk(folder, 1, "");
  if (found) return { isNew: false, why: `It already holds ${found}.` };
  return { isNew: true, why: "It holds no source files and no project manifest." };
}
