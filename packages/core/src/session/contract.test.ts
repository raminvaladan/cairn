/**
 * SP2's pure parts: what a test file is, each test read by name from a runner's real report (the samples are this
 * machine's own Vitest 5.1.0 and node:test output, 2026-11-19), the command that runs the criteria's tests, and the
 * wait rule (D-SP2-01) on its edges.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { criteriaPlan, isLarge, isTestPath, resultFor, testResults, waitFor, wordsIn } from "./contract.js";

const VITEST = ` RUN  v5.1.0 C:/p

 ✓ src/discount.test.js > discount > a 10% code on a 200 cart gives 180 3ms
 × src/discount.test.js > discount > an expired code shows an error 8ms
   → expected 1 to be 2 // Object.is equality
 ↓ src/discount.test.js > discount > skipped one
 ✓ src/discount.test.js > top level ok 0ms
 ✓ src/other.test.js > an expired code shows an error 1ms

 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 3 passed | 1 skipped (5)`;

const TAP = `TAP version 13
# Subtest: cart
    # Subtest: a code is not applied twice
    ok 1 - a code is not applied twice
      ---
      duration_ms: 1.2379
      ...
    # Subtest: an expired code shows an error
    not ok 2 - an expired code shows an error
      ---
      error: '1 == 2'
      ...
    1..2
not ok 1 - cart
ok 2 - plain top
ok 3 - skipped # SKIP
1..3`;

describe("SP2 contract, pure", () => {
  it("knows a test file by its name or folder, and nothing else", () => {
    for (const p of ["src/a.test.ts", "src\\b.spec.jsx", "test/cart.js", "tests/x.py", "__tests__/y.js", "e2e/flow.ts", "pkg/test_mod.py", "x_test.go"]) expect(isTestPath(p), p).toBe(true);
    for (const p of ["src/discount.js", "src/testing.ts", "contest/a.js", "src/latest.ts"]) expect(isTestPath(p), p).toBe(false);
  });

  it("reads each test by name from Vitest's verbose report and node:test's TAP, and a duplicate never hides a failure", () => {
    const v = testResults(VITEST);
    expect(v).toContainEqual({ name: "src/discount.test.js > discount > a 10% code on a 200 cart gives 180", state: "passed" });
    expect(v).toContainEqual({ name: "src/discount.test.js > discount > skipped one", state: "skipped" });
    expect(resultFor(v, { file: "src/discount.test.js", name: "an expired code shows an error" })).toBe("failed");
    // The same title in another file is that file's: Vitest names the file.
    expect(resultFor(v, { file: "src/other.test.js", name: "an expired code shows an error" })).toBe("passed");
    expect(resultFor(v, { file: "src/discount.test.js", name: "a title nobody wrote" })).toBeUndefined();
    const t = testResults(TAP);
    expect(resultFor(t, { file: "test/cart.test.js", name: "a code is not applied twice" })).toBe("passed");
    expect(resultFor(t, { file: "test/cart.test.js", name: "an expired code shows an error" })).toBe("failed");
    expect(resultFor(t, { file: "test/cart.test.js", name: "skipped" })).toBe("skipped");
    expect(resultFor([...t, { name: "a code is not applied twice", state: "failed" }], { file: "x.test.js", name: "a code is not applied twice" })).toBe("failed");
  });

  it("reads Vitest workspace projects' verbose lines, with their project badge and colour codes", () => {
    const esc = "\u001b";
    const out = [
      ` ${esc}[32m✓${esc}[39m ${esc}[30m${esc}[42m unit ${esc}[49m${esc}[39m packages/core/src/git/clone.test.ts${esc}[2m > ${esc}[22mcloning a repository${esc}[2m > ${esc}[22mclones into parent/name${esc}[33m 365${esc}[2mms${esc}[22m${esc}[39m`,
      " ✓ |net| packages/core/src/upfork/p9.net.test.ts > P9 > signed out, UpFork's guest tools 439ms",
      " × |unit| src/a.test.ts > group > breaks 3ms",
    ].join("\n");
    const r = testResults(out);
    expect(resultFor(r, { file: "packages/core/src/git/clone.test.ts", name: "clones into parent/name" })).toBe("passed");
    expect(resultFor(r, { file: "packages/core/src/upfork/p9.net.test.ts", name: "signed out, UpFork's guest tools" })).toBe("passed");
    expect(resultFor(r, { file: "src/a.test.ts", name: "breaks" })).toBe("failed");
  });

  it("runs Vitest with only the criteria's files and the verbose reporter, through npm or pnpm as measured; node:test as it is; others not at all", () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-sp2-plan-"));
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "vitest run", t2: "node --test", t3: "jest", t4: "vitest run src && tsc" } }));
      expect(criteriaPlan(dir, "npm run test", ["src/a.test.ts", "src\\a.test.ts"])).toEqual({ command: 'npm run test -- "src/a.test.ts" --reporter=verbose', runner: "vitest" });
      expect(criteriaPlan(dir, "pnpm run test", ["src/a.test.ts"])).toEqual({ command: 'pnpm run test "src/a.test.ts" --reporter=verbose', runner: "vitest" });
      expect(criteriaPlan(dir, "npm run t2", ["test/a.test.js"])).toEqual({ command: "npm run t2", runner: "node-test" });
      expect(criteriaPlan(dir, "npm run t3", ["a.test.js"])).toMatchObject({ why: expect.stringContaining("jest") });
      expect(criteriaPlan(dir, "npm run t4", ["a.test.js"])).toMatchObject({ why: expect.stringContaining("more than one command") });
      expect(criteriaPlan(dir, "npm run test", ["src/a b.test.ts"])).toMatchObject({ why: expect.stringContaining("character") });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("waits only by the rule: the person's always, plan mode, 4 criteria, 80 words; never for the queue on Cairn's rule", () => {
    const base = { setting: "auto" as const, mode: "bypass", message: "Add expiry to discount codes", criteria: 3, fromQueue: false };
    expect(waitFor(base)).toBeUndefined();
    expect(waitFor({ ...base, mode: "manual" })).toBeUndefined();
    expect(waitFor({ ...base, mode: "plan" })).toContain("Plan mode");
    expect(waitFor({ ...base, criteria: 4 })).toContain("4 criteria (4 or more)");
    const long = "word ".repeat(80);
    expect(wordsIn(long)).toBe(80);
    expect(waitFor({ ...base, message: "word ".repeat(79) })).toBeUndefined();
    expect(waitFor({ ...base, message: long })).toContain("80 words long");
    expect(waitFor({ ...base, message: long, criteria: 6, fromQueue: true })).toBeUndefined();
    expect(waitFor({ ...base, setting: "always", fromQueue: true })).toContain("You asked Cairn to wait");
    expect(isLarge({ message: "x", criteria: 1, filesChanged: 5 })).toBe(true);
    expect(isLarge({ message: "x", criteria: 3, filesChanged: 4 })).toBe(false);
  });
});
