/**
 * SP1 (Ramin's policy item 21.6): a check that passed on exactly this state of the files it can depend on is not run
 * again. The state's fingerprint, and the rule, stated once here and on the card (D-SP1-08):
 *
 * - every file the project keeps (git's own list: tracked, and untracked but not ignored), by its **content**
 *   (SHA-256; a file is re-read only when its size or time changed);
 * - every file the project ignores (a local `.env`, a build's single output file), by its size and time;
 * - `node_modules`, by its install markers (`.modules.yaml`, `.package-lock.json`, `.yarn-state.yml`, `.pnpm/lock.yaml`)
 *   and its top-level names: an install changes them;
 * - every other ignored folder (`dist`, `build`, `coverage`, caches), walked whole: each entry's path, size and time;
 * - the command, and the environment the check runs with (its variables' names and values, hashed).
 *
 * Any doubt means the check runs: not a git repository (Cairn cannot list what the project ignores), more than
 * {@link MAX_KEPT_FILES} kept files or {@link MAX_IGNORED_ENTRIES} ignored entries, a file that cannot be read. A check that changes the state it ran on
 * (a formatter, a cache it writes) is never skipped, because the state before and after its run differ.
 * Only the hash is kept; no file's content leaves this function.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export const MAX_IGNORED_ENTRIES = 50_000;
/** The most kept files hashed; past it, doubt (a project that keeps its dependencies would be read whole each round). */
export const MAX_KEPT_FILES = 30_000;
export const FINGERPRINT_RULE =
  "the project's kept files by content, its ignored files by size and time, node_modules by its install markers, other ignored folders entry by entry, and the command and its environment";

const MARKERS = [".modules.yaml", ".package-lock.json", ".yarn-state.yml", join(".pnpm", "lock.yaml")];

export type Fingerprint = { fp: string; files: number } | { doubt: string };

/** Content hashes of kept files, by path, size and time: unchanged files are not read again. */
export type ContentCache = Map<string, { size: number; mtimeMs: number; hash: string }>;

function git(folder: string, args: string[], signal?: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", ["-C", folder, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true, ...(signal ? { signal } : {}) }, (error, stdout) => resolve(error ? undefined : stdout));
  });
}

async function walkStats(root: string, rel: string, out: string[], budget: { left: number }): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(join(root, rel), { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (--budget.left < 0) return false;
    const r = `${rel}/${e.name}`;
    // An .asar archive is never read or stat'ed inside (Electron opens it and keeps it locked): its name only.
    if (/\.asar$/i.test(e.name)) {
      out.push(`${r}\tasar`);
      continue;
    }
    if (e.isDirectory()) {
      if (!(await walkStats(root, r, out, budget))) return false;
    } else {
      try {
        const s = await stat(join(root, r));
        out.push(`${r}\t${s.size}\t${Math.round(s.mtimeMs)}`);
      } catch {
        return false;
      }
    }
  }
  return true;
}

export async function stateFingerprint(folder: string, o: { command: string; env?: Record<string, string>; cache?: ContentCache; signal?: AbortSignal } = { command: "" }): Promise<Fingerprint> {
  const kept = await git(folder, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], o.signal);
  if (kept === undefined) return { doubt: "the folder is not a git repository (or git is missing), so Cairn cannot list what the project ignores" };
  const ignored = await git(folder, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], o.signal);
  if (ignored === undefined) return { doubt: "git could not list the ignored files" };
  const h = createHash("sha256");
  h.update(`command\t${o.command}\n`);
  for (const [k, v] of Object.entries(o.env ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) h.update(`env\t${k}\t${createHash("sha256").update(v).digest("hex")}\n`);
  const keptFiles = kept.split("\0").filter(Boolean).sort();
  if (keptFiles.length > MAX_KEPT_FILES) return { doubt: `more than ${MAX_KEPT_FILES.toLocaleString("en")} files are kept by the project` };
  const cache = o.cache ?? new Map();
  for (const rel of keptFiles) {
    let s;
    try {
      s = await stat(join(folder, rel));
    } catch {
      // Listed by git but gone (deleted, not yet staged): its absence is the state.
      h.update(`gone\t${rel}\n`);
      continue;
    }
    if (!s.isFile()) {
      h.update(`other\t${rel}\n`);
      continue;
    }
    const c = cache.get(rel);
    let hash = c && c.size === s.size && c.mtimeMs === s.mtimeMs ? c.hash : undefined;
    if (!hash) {
      try {
        hash = createHash("sha256").update(await readFile(join(folder, rel))).digest("hex");
      } catch {
        return { doubt: `${rel} could not be read` };
      }
      cache.set(rel, { size: s.size, mtimeMs: s.mtimeMs, hash });
    }
    h.update(`kept\t${rel}\t${hash}\n`);
  }
  const budget = { left: MAX_IGNORED_ENTRIES };
  for (const entry of ignored.split("\0").filter(Boolean).sort()) {
    const rel = entry.replace(/\/$/, "");
    if (entry.endsWith("/")) {
      const name = rel.split("/").pop();
      if (name === "node_modules") {
        const top = await readdir(join(folder, rel)).catch(() => [] as string[]);
        h.update(`modules\t${rel}\t${top.sort().join(",")}\n`);
        for (const m of MARKERS) {
          const s = await stat(join(folder, rel, m)).catch(() => undefined);
          h.update(`marker\t${rel}/${m}\t${s ? `${s.size}\t${Math.round(s.mtimeMs)}` : "-"}\n`);
        }
        continue;
      }
      const lines: string[] = [];
      if (!(await walkStats(folder, rel, lines, budget))) return { doubt: budget.left < 0 ? `more than ${MAX_IGNORED_ENTRIES.toLocaleString("en")} ignored entries` : `${rel} could not be read` };
      for (const l of lines) h.update(`ignored\t${l}\n`);
    } else {
      const s = await stat(join(folder, rel)).catch(() => undefined);
      h.update(`ignoredfile\t${rel}\t${s ? `${s.size}\t${Math.round(s.mtimeMs)}` : "-"}\n`);
    }
  }
  return { fp: h.digest("hex"), files: keptFiles.length };
}
