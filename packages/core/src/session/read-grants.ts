/** In-memory, read-only external-folder grants. Roots must already be canonicalized by the caller. */
export type ReadGrantScope = "once" | "session";

/** Pure check against user-authored text only; pass the original absolute path before canonicalizing it. */
export function explicitlyNamesPath(userText: string, rawAbsolutePath: string): boolean {
  if (!isAbsoluteWindowsPath(rawAbsolutePath)) return false;
  const wanted = normalizeWindowsPath(rawAbsolutePath);
  // Quotes delimit paths containing spaces. Unquoted occurrences must have path-token boundaries.
  const quoted = /["']([^"']+)["']/g;
  for (const match of userText.matchAll(quoted)) {
    if (normalizeWindowsPath(match[1]!) === wanted) return true;
  }
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Only whitespace or ordinary prose punctuation may terminate an unquoted path. Filename/path
  // continuations (including hyphen, underscore, dot, colon and separators) are ambiguous.
  const unquoted = new RegExp(`(^|[^\\w\\/:.\\-_])${escaped}(?=$|[\\s,;!?)]|[\\u2019\\u201d])`, "i");
  return unquoted.test(userText);
}

function isAbsoluteWindowsPath(path: string): boolean {
  return /^[a-z]:[\\/]/i.test(path) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(path);
}

function normalizeWindowsPath(path: string): string {
  return path.replace(/^['"]|['"]$/g, "").replace(/\//g, "\\").replace(/\\+$/, "").toLocaleLowerCase("en-US");
}

interface SessionGrants {
  /** Turn id and canonical root, allowing several files in one requested folder during that turn. */
  once: Map<string, Set<string>>;
  sessionRoots: Set<string>;
  allowFurtherRequestedPaths: boolean;
}

export class ReadFolderGrants {
  readonly #sessions = new Map<string, SessionGrants>();

  #state(sessionId: string): SessionGrants {
    let state = this.#sessions.get(sessionId);
    if (!state) {
      state = { once: new Map(), sessionRoots: new Set(), allowFurtherRequestedPaths: false };
      this.#sessions.set(sessionId, state);
    }
    return state;
  }

  grant(sessionId: string, turnId: string, canonicalRoot: string, scope: ReadGrantScope): void {
    const state = this.#state(sessionId);
    if (scope === "session") {
      state.sessionRoots.add(canonicalRoot);
      state.allowFurtherRequestedPaths = true;
      return;
    }
    const roots = state.once.get(turnId) ?? new Set<string>();
    roots.add(canonicalRoot);
    state.once.set(turnId, roots);
  }

  /** True when a requested canonical path is inside an authorized root for this turn. */
  rootsFor(sessionId: string, turnId: string): string[] {
    const state = this.#sessions.get(sessionId);
    return [...new Set([...(state?.sessionRoots ?? []), ...(state?.once.get(turnId) ?? [])])];
  }

  allows(sessionId: string, turnId: string, canonicalPath: string): boolean {
    const state = this.#sessions.get(sessionId);
    if (!state) return false;
    const roots = [...state.sessionRoots, ...(state.once.get(turnId) ?? [])];
    return roots.some((root) => canonicalPath === root || canonicalPath.startsWith(root.endsWith("\\") || root.endsWith("/") ? root : `${root}/`) || canonicalPath.startsWith(`${root}\\`));
  }

  /** Whether another explicitly user-requested path may be admitted without another session-scope question. */
  allowsFurtherRequestedPaths(sessionId: string): boolean {
    return this.#sessions.get(sessionId)?.allowFurtherRequestedPaths ?? false;
  }

  revoke(sessionId: string, canonicalRoot?: string): void {
    const state = this.#sessions.get(sessionId);
    if (!state) return;
    if (canonicalRoot === undefined) {
      state.sessionRoots.clear();
      state.once.clear();
      state.allowFurtherRequestedPaths = false;
      return;
    }
    state.sessionRoots.delete(canonicalRoot);
    for (const [turn, roots] of state.once) {
      roots.delete(canonicalRoot);
      if (!roots.size) state.once.delete(turn);
    }
    if (!state.sessionRoots.size) state.allowFurtherRequestedPaths = false;
  }

  /** Expire one-turn grants without affecting session-wide grants. */
  clearTurn(sessionId: string, turnId: string): void {
    this.#sessions.get(sessionId)?.once.delete(turnId);
  }

  clear(sessionId: string): void {
    this.#sessions.delete(sessionId);
  }
}
