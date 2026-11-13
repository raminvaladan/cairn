/**
 * P8 — line diffs from exact bytes: the real counts a step row shows (P7 showed "+0 −0" for a one-line edit because it
 * counted the net change in lines), and hunk reverts that put back the exact bytes, CRLF and missing final newline
 * included, checked by SHA-256 over random edits.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { editScript, hunksOf, lineCounts, revertHunk, splitLinesKeepEol } from "./line-diff.js";

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

/** Revert every hunk, last first (indices stay valid), recomputing the script each time as the Changes tab does. */
function revertAll(base: string, current: string): string {
  let now = current;
  for (;;) {
    const ops = editScript(splitLinesKeepEol(base), splitLinesKeepEol(now))!;
    const hunks = hunksOf(ops);
    if (hunks.length === 0) return now;
    now = revertHunk(ops, hunks.at(-1)!);
  }
}

describe("line counts (defect a: the edit row's +0 −0)", () => {
  it("a one-line replacement is +1 −1, not the net change in lines", () => {
    expect(lineCounts("export const a = 1;\nexport const b = 2;\n", "export const a = 1;\nexport const b = 20;\n")).toEqual({ added: 1, removed: 1 });
  });
  it("a new file counts every line added; deleting all counts every line removed", () => {
    expect(lineCounts("", "a\nb\nc")).toEqual({ added: 3, removed: 0 });
    expect(lineCounts("a\nb\n", "")).toEqual({ added: 0, removed: 2 });
  });
  it("a line whose ending changed (CRLF to LF) is a changed line", () => {
    expect(lineCounts("a\r\nb\r\n", "a\r\nb\n")).toEqual({ added: 1, removed: 1 });
  });
});

describe("hunks and hunk revert", () => {
  it("reverting one hunk of two leaves the other and restores that part exactly", () => {
    const base = Array.from({ length: 30 }, (_, i) => `line ${i}\r\n`).join("");
    const current = base.replace("line 2\r\n", "LINE TWO\r\n").replace("line 25\r\n", "line 25 changed\r\n");
    const ops = editScript(splitLinesKeepEol(base), splitLinesKeepEol(current))!;
    const hunks = hunksOf(ops);
    expect(hunks).toHaveLength(2);
    expect(hunks[0]!.lines.find((l) => l.kind === "+")).toMatchObject({ text: "LINE TWO", newLine: 3 });
    const firstBack = revertHunk(ops, hunks[0]!);
    expect(firstBack).toBe(base.replace("line 25\r\n", "line 25 changed\r\n"));
    expect(sha(revertAll(base, current))).toBe(sha(base));
  });

  it("a missing final line break and a BOM round-trip", () => {
    const base = "﻿first\nsecond\nlast without break";
    const current = "﻿first\nsecond changed\nlast without break\nand more";
    expect(sha(revertAll(base, current))).toBe(sha(base));
  });

  it("random edits: reverting every hunk gives back the base's SHA-256 (500 cases)", () => {
    let seed = 42;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let c = 0; c < 500; c++) {
      const eol = rnd(3) === 0 ? "\r\n" : "\n";
      const base = Array.from({ length: 1 + rnd(40) }, (_, i) => `v${rnd(5)} ${i}${eol}`);
      const cur = [...base];
      for (let k = rnd(6); k > 0; k--) {
        const at = rnd(cur.length + 1);
        const what = rnd(3);
        if (what === 0) cur.splice(at, 0, `new ${rnd(100)}${eol}`);
        else if (what === 1 && cur.length > 0) cur.splice(Math.min(at, cur.length - 1), 1);
        else if (cur.length > 0) cur[Math.min(at, cur.length - 1)] = `edited ${rnd(100)}${eol}`;
      }
      const b = base.join("");
      const n = rnd(4) === 0 ? cur.join("").replace(/\r?\n$/, "") : cur.join("");
      expect(sha(revertAll(b, n))).toBe(sha(b));
    }
  });
});
