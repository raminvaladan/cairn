/**
 * Unified diffs for the timeline (P7): what a write or an edit really changed, from exact bytes. The core has both
 * sides of every change — the bytes before it are in the backup store (Guard 2), and the bytes after it are either the
 * backup taken before the next change of the same file or, for the latest change, the file itself when its hash still
 * matches — so the diff shown is the change, not the model's description of it.
 *
 * The line diff is Myers' O((N+M)·D) algorithm with a cap on D, so a huge rewrite degrades to "too large" instead of
 * freezing the core.
 */

export interface LineDiff {
  diff: string;
  added: number;
  removed: number;
  /** Set when no line diff could be made (binary, too large). */
  note?: string;
}

/** Above this many lines on either side, or this many edits, no line diff is made. */
export const DIFF_LIMITS = { lines: 20_000, edits: 4_000, context: 3 };

type Op = { kind: "=" | "-" | "+"; line: string };

/** Splits text into lines, keeping whether it ended with a line break (shown as git does). */
function lines(text: string): string[] {
  if (text === "") return [];
  const out = text.split(/\r?\n/);
  if (out.at(-1) === "") out.pop();
  return out;
}

function isBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

/** Myers' shortest edit script, or undefined past `maxEdits`. */
function editScript(a: readonly string[], b: readonly string[], maxEdits: number): Op[] | undefined {
  const n = a.length;
  const m = b.length;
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

function backtrack(trace: Int32Array[], a: readonly string[], b: readonly string[], offset: number, dEnd: number): Op[] {
  const ops: Op[] = [];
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

/** A unified diff of `before` → `after` for `path` (null `before`: a new file). */
export function unifiedDiff(path: string, before: Uint8Array | null, after: Uint8Array | null): LineDiff {
  if ((before && isBinary(before)) || (after && isBinary(after))) return { diff: "", added: 0, removed: 0, note: "A binary file: no line diff is shown." };
  const dec = new TextDecoder("utf-8");
  const a = lines(before ? dec.decode(before) : "");
  const b = lines(after ? dec.decode(after) : "");
  if (a.length > DIFF_LIMITS.lines || b.length > DIFF_LIMITS.lines) return { diff: "", added: b.length, removed: a.length, note: "Too large to show as a line diff." };
  const ops = editScript(a, b, DIFF_LIMITS.edits);
  if (!ops) return { diff: "", added: 0, removed: 0, note: "Too many changes to show as a line diff." };

  const added = ops.filter((o) => o.kind === "+").length;
  const removed = ops.filter((o) => o.kind === "-").length;
  const out: string[] = [`--- ${before ? `a/${path}` : "/dev/null"}`, `+++ ${after ? `b/${path}` : "/dev/null"}`];
  const ctx = DIFF_LIMITS.context;
  // Group changes into hunks with `ctx` lines of context around them.
  let i = 0;
  while (i < ops.length) {
    while (i < ops.length && ops[i]!.kind === "=") i++;
    if (i >= ops.length) break;
    const start = Math.max(0, i - ctx);
    let end = i;
    for (;;) {
      while (end < ops.length && ops[end]!.kind !== "=") end++;
      let run = end;
      while (run < ops.length && ops[run]!.kind === "=") run++;
      if (run < ops.length && run - end <= ctx * 2) end = run;
      else {
        end = Math.min(ops.length, end + ctx);
        break;
      }
    }
    // Line numbers at the hunk's start.
    let aLine = 1;
    let bLine = 1;
    for (let j = 0; j < start; j++) {
      if (ops[j]!.kind !== "+") aLine++;
      if (ops[j]!.kind !== "-") bLine++;
    }
    const body = ops.slice(start, end);
    const aCount = body.filter((o) => o.kind !== "+").length;
    const bCount = body.filter((o) => o.kind !== "-").length;
    out.push(`@@ -${aCount === 0 ? aLine - 1 : aLine},${aCount} +${bCount === 0 ? bLine - 1 : bLine},${bCount} @@`);
    for (const o of body) out.push(`${o.kind === "=" ? " " : o.kind}${o.line}`);
    i = end;
  }
  return { diff: `${out.join("\n")}\n`, added, removed };
}
