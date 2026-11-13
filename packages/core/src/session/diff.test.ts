import { describe, expect, it } from "vitest";
import { DIFF_LIMITS, unifiedDiff } from "./diff.js";

const enc = (s: string) => new TextEncoder().encode(s);

describe("unifiedDiff", () => {
  it("shows a changed line with three lines of context and correct hunk numbers", () => {
    const before = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
    const after = before.replace("line 5", "line five");
    const d = unifiedDiff("a.txt", enc(before), enc(after));
    expect(d.added).toBe(1);
    expect(d.removed).toBe(1);
    expect(d.diff).toBe(["--- a/a.txt", "+++ b/a.txt", "@@ -2,7 +2,7 @@", " line 2", " line 3", " line 4", "-line 5", "+line five", " line 6", " line 7", " line 8", ""].join("\n"));
  });

  it("a new file is all additions from /dev/null; an emptied file all removals", () => {
    const created = unifiedDiff("n.txt", null, enc("a\nb\n"));
    expect(created.diff).toContain("--- /dev/null");
    expect(created.diff).toContain("@@ -0,0 +1,2 @@");
    expect([created.added, created.removed]).toEqual([2, 0]);
    const emptied = unifiedDiff("n.txt", enc("a\nb\n"), enc(""));
    expect([emptied.added, emptied.removed]).toEqual([0, 2]);
  });

  it("two far-apart changes make two hunks; near ones merge", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `l${i}`);
    const after = [...lines];
    after[2] = "X";
    after[30] = "Y";
    const two = unifiedDiff("f", enc(lines.join("\n")), enc(after.join("\n")));
    expect(two.diff.match(/^@@/gm)).toHaveLength(2);
    const near = [...lines];
    near[2] = "X";
    near[6] = "Y";
    const one = unifiedDiff("f", enc(lines.join("\n")), enc(near.join("\n")));
    expect(one.diff.match(/^@@/gm)).toHaveLength(1);
  });

  it("CRLF and LF compare by line, so an edit that keeps CRLF shows only the changed line", () => {
    const d = unifiedDiff("w.txt", enc("a\r\nb\r\nc\r\n"), enc("a\r\nB\r\nc\r\n"));
    expect([d.added, d.removed]).toEqual([1, 1]);
  });

  it("binary and oversized inputs give a note instead of a diff", () => {
    expect(unifiedDiff("b.bin", new Uint8Array([1, 0, 2]), new Uint8Array([1, 0, 3])).note).toMatch(/binary/);
    const huge = Array.from({ length: DIFF_LIMITS.lines + 1 }, (_, i) => String(i)).join("\n");
    expect(unifiedDiff("h", enc(huge), enc("x")).note).toMatch(/Too large/);
  });

  it("random edits: applying the diff's lines rebuilds the after text", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let round = 0; round < 60; round++) {
      const a = Array.from({ length: 30 + Math.floor(rnd() * 30) }, () => `v${Math.floor(rnd() * 8)}`);
      const b = a.filter(() => rnd() > 0.2).map((l) => (rnd() > 0.85 ? `${l}*` : l));
      if (rnd() > 0.5) b.splice(Math.floor(rnd() * b.length), 0, "new");
      const d = unifiedDiff("r", enc(a.join("\n") + "\n"), enc(b.join("\n") + "\n"));
      // Rebuild from the hunk headers' line numbers: copy untouched lines, then apply each hunk.
      const out: string[] = [];
      let ai = 0;
      for (const line of d.diff.split("\n").slice(2)) {
        const h = /^@@ -(\d+),(\d+) /.exec(line);
        if (h) {
          const first = Number(h[2]) === 0 ? Number(h[1]) : Number(h[1]) - 1;
          while (ai < first) out.push(a[ai++]!);
        } else if (line[0] === " ") out.push(a[ai++]!);
        else if (line[0] === "-") ai++;
        else if (line[0] === "+") out.push(line.slice(1));
      }
      while (ai < a.length) out.push(a[ai++]!);
      expect(out).toEqual(b);
    }
  });
});
