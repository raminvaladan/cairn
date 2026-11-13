/**
 * Line diffs from exact bytes (P8). One algorithm serves three callers: a write's real added/removed counts (the step
 * row's "+1 −1", which P7 got wrong by counting the net change in lines), the timeline's unified diffs, and the
 * Changes tab's hunks, which a person can revert one at a time.
 *
 * Lines are compared WITH their line ending, so a hunk revert puts back the exact bytes (CRLF, a missing final line
 * break) and a file's SHA-256 after reverting every hunk equals its SHA-256 before the session.
 *
 * The edit script is Myers' O((N+M)·D) algorithm with a cap on D, so a huge rewrite degrades to "too large" instead of
 * freezing the core.
 */

export type LineOp = { kind: "=" | "-" | "+"; line: string };

/** Above this many lines on either side, or this many edits, no line diff is made. */
export const LINE_DIFF_LIMITS = { lines: 20_000, edits: 4_000, context: 3 };

/** Splits text into lines that keep their line ending (`"a\r\n"`, `"b\n"`, a last `"c"` without one). */
export function splitLinesKeepEol(text: string): string[] {
  if (text === "") return [];
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

/** A line without its ending, as a diff shows it. */
export function stripEol(line: string): string {
  return line.endsWith("\r\n") ? line.slice(0, -2) : line.endsWith("\n") ? line.slice(0, -1) : line;
}

export function isBinaryBytes(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

/** Myers' shortest edit script, or undefined past `maxEdits`. */
export function editScript(a: readonly string[], b: readonly string[], maxEdits: number = LINE_DIFF_LIMITS.edits): LineOp[] | undefined {
  const n = a.length;
  const m = b.length;
  // Common prefix and suffix first: most edits touch a few lines of a long file.
  let pre = 0;
  while (pre < n && pre < m && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < n - pre && suf < m - pre && a[n - 1 - suf] === b[m - 1 - suf]) suf++;
  const mid = core(a.slice(pre, n - suf), b.slice(pre, m - suf), maxEdits);
  if (!mid) return undefined;
  return [...a.slice(0, pre).map((line) => ({ kind: "=" as const, line })), ...mid, ...a.slice(n - suf).map((line) => ({ kind: "=" as const, line }))];
}

function core(a: readonly string[], b: readonly string[], maxEdits: number): LineOp[] | undefined {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((line) => ({ kind: "+", line }));
  if (m === 0) return a.map((line) => ({ kind: "-", line }));
  const max = Math.min(n + m, maxEdits);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    const next = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) x = v[offset + k + 1]!;
      else x = v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      next[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(next);
        return backtrack(trace, a, b, offset, d);
      }
    }
    v = next;
  }
  return undefined;
}

function backtrack(trace: Int32Array[], a: readonly string[], b: readonly string[], offset: number, dEnd: number): LineOp[] {
  const ops: LineOp[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = dEnd; d >= 0; d--) {
    const v = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) prevK = k + 1;
    else prevK = k - 1;
    const prevX = d === 0 ? 0 : v[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ kind: "=", line: a[x - 1]! });
      x--;
      y--;
    }
    if (d === 0) break;
    if (x === prevX) ops.push({ kind: "+", line: b[y - 1]! });
    else ops.push({ kind: "-", line: a[x - 1]! });
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    ops.push({ kind: "=", line: a[x - 1]! });
    x--;
    y--;
  }
  return ops.reverse();
}

/** One hunk: a run of changes with up to `context` unchanged lines around it, and where it starts on each side. */
export interface Hunk {
  /** 0-based index among the file's hunks. */
  index: number;
  /** 1-based first line on the old side and on the new side (git's numbers). */
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Index range into the edit script, [start, end). */
  start: number;
  end: number;
  lines: { kind: "=" | "-" | "+"; text: string; oldLine?: number; newLine?: number }[];
}

/** Groups an edit script into hunks the way `diff -u` does (changes closer than 2·context lines share a hunk). */
export function hunksOf(ops: readonly LineOp[], context: number = LINE_DIFF_LIMITS.context): Hunk[] {
  const hunks: Hunk[] = [];
  let i = 0;
  while (i < ops.length) {
    while (i < ops.length && ops[i]!.kind === "=") i++;
    if (i >= ops.length) break;
    const start = Math.max(0, i - context);
    let end = i;
    for (;;) {
      while (end < ops.length && ops[end]!.kind !== "=") end++;
      let run = end;
      while (run < ops.length && ops[run]!.kind === "=") run++;
      if (run < ops.length && run - end <= context * 2) end = run;
      else {
        end = Math.min(ops.length, end + context);
        break;
      }
    }
    let aLine = 1;
    let bLine = 1;
    for (let j = 0; j < start; j++) {
      if (ops[j]!.kind !== "+") aLine++;
      if (ops[j]!.kind !== "-") bLine++;
    }
    const body = ops.slice(start, end);
    const oldLines = body.filter((o) => o.kind !== "+").length;
    const newLines = body.filter((o) => o.kind !== "-").length;
    let a = aLine;
    let b = bLine;
    const lines = body.map((o) => {
      const row: Hunk["lines"][number] = { kind: o.kind, text: stripEol(o.line) };
      if (o.kind !== "+") row.oldLine = a++;
      if (o.kind !== "-") row.newLine = b++;
      return row;
    });
    hunks.push({ index: hunks.length, oldStart: oldLines === 0 ? aLine - 1 : aLine, oldLines, newStart: newLines === 0 ? bLine - 1 : bLine, newLines, start, end, lines });
    i = end;
  }
  return hunks;
}

/**
 * The new side with one hunk taken back to the old side: inside the hunk, removed lines return and added lines go;
 * everywhere else the new side stays. Exact strings, line endings included.
 */
export function revertHunk(ops: readonly LineOp[], hunk: Pick<Hunk, "start" | "end">): string {
  let out = "";
  for (let j = 0; j < ops.length; j++) {
    const o = ops[j]!;
    const inside = j >= hunk.start && j < hunk.end;
    if (o.kind === "=") out += o.line;
    else if (o.kind === "-") {
      if (inside) out += o.line;
    } else if (!inside) out += o.line;
  }
  return out;
}

/** Real added and removed line counts between two texts (what a step row shows). Falls back to line totals past the limits. */
export function lineCounts(before: string, after: string): { added: number; removed: number } {
  // Endings count: a line whose CRLF became LF changed, as git says too.
  const a = splitLinesKeepEol(before);
  const b = splitLinesKeepEol(after);
  if (a.length > LINE_DIFF_LIMITS.lines || b.length > LINE_DIFF_LIMITS.lines) return { added: b.length, removed: a.length };
  const ops = editScript(a, b);
  if (!ops) return { added: b.length, removed: a.length };
  let added = 0;
  let removed = 0;
  for (const o of ops) {
    if (o.kind === "+") added++;
    else if (o.kind === "-") removed++;
  }
  return { added, removed };
}
