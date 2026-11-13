/**
 * Reading a check's counts from its own output (P8): tests passed, failed and skipped for a test runner, errors for a
 * type check, problems for a linter. Only formats seen in real output are read (the samples in `counts.test.ts` were
 * copied from runs on this machine); anything else is `countsFound: false`, and the card then says the counts were not
 * reported instead of showing zeros. The exit code, not the counts, decides pass or fail.
 */
import type { CheckKind } from "@cairn/protocol";

export interface Counts {
  passed: number;
  failed: number;
  skipped: number;
  unit?: "tests" | "errors" | "problems";
  countsFound: boolean;
}

// eslint-disable-next-line no-control-regex -- terminal escape sequences are what this strips
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

function last(re: RegExp, text: string): RegExpExecArray | undefined {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  let found: RegExpExecArray | undefined;
  for (let m = g.exec(text); m; m = g.exec(text)) found = m;
  return found;
}

function num(s: string | undefined): number {
  return s === undefined ? 0 : Number.parseInt(s, 10) || 0;
}

/** Tests: Vitest, Jest, node:test (TAP and spec reporters), Mocha. */
function testCounts(text: string): Counts | undefined {
  // Vitest: "      Tests  3 passed | 1 failed | 1 skipped (5)" — not the "Test Files" line above it.
  const vitest = last(/^[ \t]*Tests[ \t]+((?:\d+[ \t]+\w+[ \t]*(?:\|[ \t]*)?)+)\((\d+)\)[ \t]*$/m, text);
  if (vitest) {
    const parts = vitest[1]!;
    const get = (word: string) => num(new RegExp(`(\\d+)\\s+${word}`).exec(parts)?.[1]);
    return { passed: get("passed"), failed: get("failed"), skipped: get("skipped") + get("todo"), unit: "tests", countsFound: true };
  }
  // Jest: "Tests:       1 failed, 3 passed, 4 total".
  const jest = last(/^Tests:\s+(.+?)\s*$/m, text);
  if (jest && /\btotal\b/.test(jest[1]!)) {
    const parts = jest[1]!;
    const get = (word: string) => num(new RegExp(`(\\d+)\\s+${word}`).exec(parts)?.[1]);
    return { passed: get("passed"), failed: get("failed"), skipped: get("skipped") + get("todo"), unit: "tests", countsFound: true };
  }
  // node:test: "# pass 3" (TAP) or "ℹ pass 3" (spec), with fail and skipped lines.
  const pass = last(/^(?:#|ℹ)\s*pass\s+(\d+)\s*$/m, text);
  const fail = last(/^(?:#|ℹ)\s*fail\s+(\d+)\s*$/m, text);
  if (pass || fail) {
    const skipped = num(last(/^(?:#|ℹ)\s*skipped\s+(\d+)\s*$/m, text)?.[1]) + num(last(/^(?:#|ℹ)\s*todo\s+(\d+)\s*$/m, text)?.[1]);
    return { passed: num(pass?.[1]), failed: num(fail?.[1]), skipped, unit: "tests", countsFound: true };
  }
  // Mocha: "  3 passing (12ms)", "  1 failing", "  2 pending".
  const passing = last(/^\s*(\d+)\s+passing\b/m, text);
  if (passing) {
    return { passed: num(passing[1]), failed: num(last(/^\s*(\d+)\s+failing\b/m, text)?.[1]), skipped: num(last(/^\s*(\d+)\s+pending\b/m, text)?.[1]), unit: "tests", countsFound: true };
  }
  return undefined;
}

/** Reads the counts for a check of `kind` from its output and exit code. */
export function parseCounts(kind: CheckKind, output: string, exitCode: number): Counts {
  const text = stripAnsi(output).replace(/\r\n/g, "\n");
  const none: Counts = { passed: 0, failed: 0, skipped: 0, countsFound: false };
  switch (kind) {
    case "test":
      return testCounts(text) ?? none;
    case "typecheck": {
      // tsc prints one "file(line,col): error TS1234: …" line per error (or "error TS…" with --pretty), nothing on success.
      const errors = (text.match(/\berror TS\d+:/g) ?? []).length;
      const found = last(/Found (\d+) errors?\b/, text);
      const n = found ? num(found[1]) : errors;
      if (n > 0 || exitCode === 0) return { passed: 0, failed: n, skipped: 0, unit: "errors", countsFound: true };
      return { ...none, unit: "errors" };
    }
    case "lint": {
      // ESLint: "✖ 3 problems (2 errors, 1 warning)"; nothing on a clean run.
      const problems = last(/✖\s+(\d+)\s+problems?\b/, text);
      if (problems) return { passed: 0, failed: num(problems[1]), skipped: 0, unit: "problems", countsFound: true };
      if (exitCode === 0) return { passed: 0, failed: 0, skipped: 0, unit: "problems", countsFound: true };
      return { ...none, unit: "problems" };
    }
    case "build":
      return none;
  }
}
