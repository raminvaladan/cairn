/**
 * Guard 1 — folder confinement (brief §5.6.1). Every file tool goes through {@link Confiner.resolve}; a path that
 * does not resolve, on the real filesystem, to somewhere inside an environment folder is refused. This is a real
 * guarantee for the file tools (unlike commands, §5.6), so it is written as one:
 *
 * - It decides on **resolved real paths**, not on the text the model sent. `..` segments are collapsed; symbolic
 *   links, NTFS junctions and 8.3 short names are followed to their canonical target by the OS (`realpath.native`);
 *   case differences are compared case-insensitively on Windows. So none of these can name a target outside a folder
 *   and slip through by how it is spelled.
 * - Anything the resolver cannot explain is treated as **outside**: a path it cannot canonicalize, a parent that does
 *   not exist, an alternate-data-stream suffix (`file:stream`), a device name (`CON`, `NUL`, …), a UNC or device path
 *   (`\\server\share`, `\\?\`, `\\.\`), or a drive-relative path (`C:foo`) — all refused, because none can be shown to
 *   be inside.
 * - It is checked **again at the moment of use**: {@link Confiner.open} canonicalizes, confines, opens the canonical
 *   real path, and then re-canonicalizes and re-confines before handing back the handle, so a component swapped to a
 *   symlink between the check and the open is caught (the residual race is stated in DECISIONS, D-P6).
 * - Every file tool goes through the **one** {@link Confiner}; a structural test feeds every file tool an outside path
 *   and fails if any does not refuse, so a new file tool cannot quietly skip the guard.
 *
 * `realpath.native` is the OS canonicalizer (`GetFinalPathNameByHandle`-equivalent resolution on Windows): it is what
 * turns junctions, 8.3 names and case into the one true path. Confinement leans on it, so a path whose existing part
 * cannot be canonicalized is refused rather than guessed.
 */
import { closeSync, openSync, realpathSync, statSync, type Stats } from "node:fs";
import { isAbsolute, parse, resolve, sep } from "node:path";

const WIN = process.platform === "win32";

/** Reserved DOS device names: a path segment equal to one of these (any extension) names a device, not a file. */
const DEVICE_NAMES = new Set(["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"]);

export type Resolved =
  | { ok: true; real: string; existed: boolean }
  | { ok: false; reason: string };

/** Lower-case a path for comparison on Windows (case-insensitive filesystem); leave it untouched elsewhere. */
function fold(p: string): string {
  return WIN ? p.toLowerCase() : p;
}

/** Is `child` the same as `root`, or inside it? Both must already be canonical real paths. */
function inside(child: string, root: string): boolean {
  const c = fold(child);
  const r = fold(root.endsWith(sep) ? root.slice(0, -1) : root);
  return c === r || c.startsWith(r + sep);
}

/** Canonicalize an existing path with the OS resolver; undefined if it does not exist or cannot be resolved. */
function realOrUndefined(p: string): string | undefined {
  try {
    return realpathSync.native(p);
  } catch {
    return undefined;
  }
}

export class Confiner {
  /** The canonical real paths of the environment's folders. A folder that does not resolve is dropped (it confines nothing). */
  readonly roots: string[];

  constructor(roots: readonly string[], additionalRoots: readonly string[] = []) {
    const seen = new Set<string>();
    this.roots = [];
    for (const r of [...roots, ...additionalRoots]) {
      const real = realOrUndefined(resolve(r));
      if (real && !seen.has(fold(real))) {
        seen.add(fold(real));
        this.roots.push(real);
      }
    }
  }

  /** The working directory a relative path is resolved against: the first root, or the process cwd if there is none. */
  get base(): string {
    return this.roots[0] ?? process.cwd();
  }

  /**
   * Resolve `input` to a canonical real path and confine it. For a path that does not exist yet (a new file), the
   * nearest existing ancestor is canonicalized and the missing tail appended, so a symlinked parent cannot escape.
   */
  resolve(input: string): Resolved {
    if (typeof input !== "string" || input.length === 0) return { ok: false, reason: "An empty path is not inside any project folder." };
    if (input.includes("\0")) return { ok: false, reason: "A path may not contain a NUL character." };

    if (WIN) {
      // UNC and device paths (\\server\share, \\?\C:\…, \\.\PhysicalDrive0) and drive-relative paths (C:foo) are not
      // inside a local project folder by any spelling: refuse before resolving.
      if (/^[\\/]{2}/.test(input)) return { ok: false, reason: "A UNC or device path (\\\\…) is outside the project folders." };
      const drive = /^([A-Za-z]):(.*)$/.exec(input);
      if (drive && drive[2] !== "" && drive[2]?.[0] !== "\\" && drive[2]?.[0] !== "/") {
        return { ok: false, reason: "A drive-relative path (like C:folder) is ambiguous and is not allowed." };
      }
      // Any ':' that is not the drive-letter colon marks an NTFS alternate data stream (file.txt:secret): refuse.
      const afterDrive = drive ? (drive[2] ?? "") : input;
      if (afterDrive.includes(":")) return { ok: false, reason: "An alternate data stream (a path with a ':' in it) is not allowed." };
    } else if (input.includes("\0")) {
      return { ok: false, reason: "A path may not contain a NUL character." };
    }

    const absolute = isAbsolute(input) ? resolve(input) : resolve(this.base, input);

    // A reserved DOS device name as any segment (CON, NUL, COM1, …) names a device, not a file.
    if (WIN) {
      for (const seg of absolute.split(/[\\/]/)) {
        const name = seg.split(".")[0]?.toUpperCase() ?? "";
        if (DEVICE_NAMES.has(name)) return { ok: false, reason: `"${seg}" is a reserved device name, not a file.` };
      }
    }

    // Canonicalize. If the whole path exists, resolve it; otherwise resolve the nearest existing ancestor and append
    // the missing tail (which, after `resolve`, holds no '..' and no '.').
    const existingReal = realOrUndefined(absolute);
    let real: string;
    let existed: boolean;
    if (existingReal !== undefined) {
      real = existingReal;
      existed = true;
    } else {
      const found = this.#canonicalizeAncestor(absolute);
      if (!found) return { ok: false, reason: "The path's folder does not exist or could not be resolved, so it cannot be confirmed to be inside a project folder." };
      real = found;
      existed = false;
    }

    for (const root of this.roots) {
      if (inside(real, root)) return { ok: true, real, existed };
    }
    return { ok: false, reason: this.roots.length === 0 ? "This session has no project folder, so no file can be read or written." : `"${input}" resolves to ${real}, which is outside the project folder${this.roots.length > 1 ? "s" : ""}. To work there, call request_folder_access with that folder and why: the person decides.` };
  }

  /** Walk up from a non-existent path to the nearest existing ancestor, canonicalize it, and re-append the missing tail. */
  #canonicalizeAncestor(absolute: string): string | undefined {
    const parts = absolute.split(sep);
    // `i` is the number of leading segments that form the ancestor; the rest (parts.slice(i)) is the missing tail.
    for (let i = parts.length - 1; i >= 1; i--) {
      const ancestor = parts.slice(0, i).join(sep) || sep;
      const real = realOrUndefined(ancestor);
      if (real !== undefined) {
        try {
          if (!statSync(real).isDirectory()) return undefined; // an ancestor is a file: the tail cannot exist under it
        } catch {
          return undefined;
        }
        return [real, ...parts.slice(i)].join(sep);
      }
    }
    return undefined;
  }

  /**
   * Open a confined file at the moment of use. Returns the file descriptor and the canonical path, or a refusal. The
   * canonical real path is what is opened (not the model's text), then it is canonicalized once more and re-confined,
   * so a swap to a symlink after the first check is caught.
   */
  open(input: string, flags: string): { ok: true; fd: number; real: string; existed: boolean } | { ok: false; reason: string; missing?: boolean } {
    const r = this.resolve(input);
    if (!r.ok) return r;
    let fd: number;
    try {
      fd = openSync(r.real, flags);
    } catch (error) {
      if (isMissing(error)) return { ok: false, reason: missingWords(r.real, this.roots), missing: true };
      return { ok: false, reason: `Could not open ${r.real}: ${(error as Error).message}` };
    }
    // Re-check at the moment of use: the thing now open must still canonicalize to the same confined path.
    const again = realOrUndefined(r.real);
    if (again === undefined || !this.roots.some((root) => inside(again, root)) || fold(again) !== fold(r.real)) {
      closeSync(fd);
      return { ok: false, reason: "The path changed to point outside the project folder between the check and the open, so it was refused." };
    }
    return { ok: true, fd, real: r.real, existed: r.existed };
  }

  /** `stat` a confined path, or a refusal. */
  stat(input: string): { ok: true; real: string; stats: Stats; existed: boolean } | { ok: false; reason: string; missing?: boolean } {
    const r = this.resolve(input);
    if (!r.ok) return r;
    try {
      return { ok: true, real: r.real, stats: statSync(r.real), existed: r.existed };
    } catch (error) {
      if (isMissing(error)) return { ok: false, reason: missingWords(r.real, this.roots), missing: true };
      return { ok: false, reason: `Could not read ${r.real}: ${(error as Error).message}` };
    }
  }
}

/**
 * L1: a path inside the project that does not exist is not a refusal by Guard 1: it is an ordinary miss, said plainly
 * (real models guess file names; the log had recorded each guess as `guard.refused`, and the code as "denied").
 */
function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}
function missingWords(real: string, roots: readonly string[]): string {
  return `There is no file or folder at ${underRoot(real, roots)}. Use list_dir or glob to see what is there.`;
}

/** The display name of a path relative to the first root, for messages the model and the person read. */
export function underRoot(real: string, roots: readonly string[]): string {
  for (const root of roots) {
    if (inside(real, root)) {
      const rel = real.slice(root.length).replace(/^[\\/]/, "");
      return rel === "" ? parse(real).base : rel;
    }
  }
  return real;
}
