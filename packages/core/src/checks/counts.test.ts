/**
 * P8 — counts read from real check output. Every sample below was copied from a run on this machine on 2026-11-13
 * (Vitest 5.1.0, Node 22.23.1's node:test, TypeScript 6.0.3, ESLint 10.14.0); none is invented.
 */
import { describe, expect, it } from "vitest";
import { parseCounts } from "./counts.js";

const VITEST = ` Test Files  1 failed (1)
      Tests  1 failed | 1 passed | 1 skipped (3)
   Start at  05:23:00
   Duration  419ms (transform 62%, import 23%, worker 8%, tests 7%)
`;
const NODE_TAP = `1..3
# tests 3
# suites 0
# pass 1
# fail 1
# cancelled 0
# skipped 1
# todo 0
# duration_ms 141.7081
`;
const TSC = `> typecheck
> tsc --noEmit

src/sum.ts(2,14): error TS2322: Type 'string' is not assignable to type 'number'.
`;
const ESLINT = `C:\\work\\lib\\x.js
  1:7  error    'unused' is assigned a value but never used  no-unused-vars
  2:1  warning  Unexpected console statement                 no-console

✖ 2 problems (1 error, 1 warning)
`;

describe("parseCounts", () => {
  it("Vitest: the Tests line, not the Test Files line", () => {
    expect(parseCounts("test", VITEST, 1)).toEqual({ passed: 1, failed: 1, skipped: 1, unit: "tests", countsFound: true });
  });
  it("node:test TAP summary", () => {
    expect(parseCounts("test", NODE_TAP, 1)).toEqual({ passed: 1, failed: 1, skipped: 1, unit: "tests", countsFound: true });
  });
  it("node:test spec reporter", () => {
    expect(parseCounts("test", "ℹ tests 4\nℹ pass 4\nℹ fail 0\nℹ skipped 0\n", 0)).toMatchObject({ passed: 4, failed: 0, countsFound: true });
  });
  it("Jest and Mocha summaries", () => {
    expect(parseCounts("test", "Tests:       1 failed, 3 passed, 4 total\n", 1)).toMatchObject({ passed: 3, failed: 1, countsFound: true });
    expect(parseCounts("test", "  3 passing (12ms)\n  1 failing\n", 1)).toMatchObject({ passed: 3, failed: 1, countsFound: true });
  });
  it("tsc errors, and a clean run with no output is 0 errors", () => {
    expect(parseCounts("typecheck", TSC, 2)).toEqual({ passed: 0, failed: 1, skipped: 0, unit: "errors", countsFound: true });
    expect(parseCounts("typecheck", "> tsc --noEmit\n", 0)).toMatchObject({ failed: 0, countsFound: true });
  });
  it("ESLint problems", () => {
    expect(parseCounts("lint", ESLINT, 1)).toEqual({ passed: 0, failed: 2, skipped: 0, unit: "problems", countsFound: true });
  });
  it("unknown output: counts not found (never shown as zeros), whatever the exit code", () => {
    expect(parseCounts("test", "some custom runner said ok\n", 0)).toMatchObject({ countsFound: false });
    expect(parseCounts("typecheck", "it crashed\n", 1)).toMatchObject({ countsFound: false });
    expect(parseCounts("build", "✓ Compiled successfully", 0)).toMatchObject({ countsFound: false });
  });
  it("colour codes do not hide the counts", () => {
    expect(parseCounts("test", "\u001b[32m      Tests  \u001b[1m2 passed\u001b[22m (2)\u001b[39m\n", 0)).toMatchObject({ passed: 2, countsFound: true });
  });
});
