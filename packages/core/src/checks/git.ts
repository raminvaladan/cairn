/**
 * The git branch of a folder for the project's home page (P8), read from `.git/HEAD` directly: no git process, no
 * dependency on git being installed, nothing written. A worktree's `.git` file points at its real git folder.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

function gitDir(folder: string): string | undefined {
  let dir = resolve(folder);
  for (let i = 0; i < 64; i++) {
    const dot = join(dir, ".git");
    if (existsSync(dot)) {
      try {
        if (statSync(dot).isDirectory()) return dot;
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, "utf8"));
        if (m) return isAbsolute(m[1]!) ? m[1]! : resolve(dir, m[1]!);
      } catch {
        return undefined;
      }
    }
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

/** `main`, `detached at abc1234`, or null when the folder is not in a git repository. */
export function gitBranch(folder: string): string | null {
  const dir = gitDir(folder);
  if (!dir) return null;
  try {
    const head = readFileSync(join(dir, "HEAD"), "utf8").trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    if (ref) return ref[1]!;
    if (/^[0-9a-f]{40,64}$/.test(head)) return `detached at ${head.slice(0, 7)}`;
    return null;
  } catch {
    return null;
  }
}
