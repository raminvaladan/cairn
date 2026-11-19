/**
 * SP1 item 21.3: stop at the first failure where the runner allows it, and give the model only that failure. The bail
 * plans are checked on package.json variants; the flags and excerpts on real runs of Vitest 5.1.0, tsc and node --test
 * in a temporary project (the repository's node_modules linked, not installed), through npm 11 and pnpm 12.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { affectedPlan, affectedTests, bailPlan, EXCERPT_CHARS, failureExcerpt, runnerOf } from "./fast.js";
import { checkEnvironment } from "./run.js";
import { REPO_ROOT } from "../__test__/samples.js";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) {
    // The junction to the repository's node_modules goes first, so nothing under it is touched (as samples.ts does).
    if (existsSync(join(r, "node_modules"))) spawnSync("cmd.exe", ["/d", "/c", "rmdir", join(r, "node_modules")], { windowsHide: true });
    rmSync(r, { recursive: true, force: true });
  }
});

function project(scripts: Record<string, string>, files: Record<string, string> = {}, link = false): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-sp1-fast-"));
  roots.push(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", private: true, type: "module", scripts }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  if (link) {
    const r = spawnSync("cmd.exe", ["/d", "/c", "mklink", "/J", join(dir, "node_modules"), join(REPO_ROOT, "node_modules")], { windowsHide: true, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`could not link node_modules: ${r.stderr || r.stdout}`);
  }
  return dir;
}

const run = (dir: string, command: string): { code: number; out: string } => {
  const r = spawnSync(command, { cwd: dir, shell: true, windowsHide: true, encoding: "utf8", env: checkEnvironment() });
  return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
};

describe("which runner, and the flag that stops it at its first failure", () => {
  it("adds the flag each package manager passes through, only for verified runners and plain scripts", () => {
    const v = project({ test: "vitest run", e2e: "playwright test", chained: "vitest run && node x.js", jest: "jest", node: "node --test", own: "vitest run --bail=3", mocha: "mocha" });
    expect(bailPlan("test", v, "npm run test")).toEqual({ command: "npm run test -- --bail=1", flag: "--bail=1", runner: "vitest" });
    expect(bailPlan("test", v, "pnpm run test")).toEqual({ command: "pnpm run test --bail=1", flag: "--bail=1", runner: "vitest" });
    expect(bailPlan("test", v, "npm run e2e")).toEqual({ command: "npm run e2e -- --max-failures=1", flag: "--max-failures=1", runner: "playwright" });
    expect(bailPlan("test", v, "npx --no-install vitest run")).toEqual({ command: "npx --no-install vitest run --bail=1", flag: "--bail=1", runner: "vitest" });
    expect(bailPlan("test", v, "npm run chained")).toMatchObject({ runner: "vitest", why: expect.stringContaining("more than one command") });
    expect(bailPlan("test", v, "npm run jest")).toMatchObject({ runner: "jest", why: expect.stringContaining("no verified way") });
    expect(bailPlan("test", v, "npm run mocha")).toMatchObject({ runner: "mocha", why: expect.stringContaining("no verified way") });
    expect(bailPlan("test", v, "npm run node")).toMatchObject({ runner: "node-test", why: expect.stringContaining("no verified way") });
    expect(bailPlan("test", v, "npm run own")).toMatchObject({ why: "the script already stops early" });
    expect(bailPlan("test", v, "yarn run test")).toMatchObject({ runner: "vitest", why: expect.stringContaining("not measured how this package manager") });
    expect(bailPlan("test", v, "npm run missing")).toMatchObject({ runner: "unknown" });
    expect(bailPlan("lint", v, "npm run test")).toMatchObject({ why: "not a test run" });
    expect(runnerOf(v, "pnpm test")).toMatchObject({ runner: "vitest", script: "test", manager: "pnpm", single: true });
  });
});

const passing = (name: string) => `import { expect, it } from "vitest";\nfor (const n of [1, 2, 3]) it("${name} ok " + n, () => expect(n).toBe(n));\n`;
const failing = (name: string) => `import { expect, it } from "vitest";\nit("${name} one", () => expect(1 + 1).toBe(3));\nit("${name} two", () => expect("x").toBe("y"));\nit("${name} ok", () => expect(1).toBe(1));\n`;

describe("on real runs", () => {
  let dir: string;
  beforeAll(() => {
    dir = project({ test: "vitest run", types: "tsc --noEmit -p tsconfig.json" }, { "src/a.test.ts": failing("a"), "src/b.test.ts": passing("b"), "src/c.test.ts": passing("c"), "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true, types: [] }, files: ["t.ts"] }), "t.ts": "const a: number = 'one';\nconst b: string = 2;\nexport { a, b };\n" }, true);
  });

  it("each package manager hands the script exactly the flag the plan adds (pnpm in a project of its own, no junction)", () => {
    // pnpm 12 run in a project whose node_modules is a junction to the repository's wrote through it (LESSONS SP1.4):
    // pnpm runs here only in a project with no node_modules at all; the script prints the arguments it was given.
    const echo = project({ argv: 'node -e "console.log(JSON.stringify(process.argv.slice(1)))" --' });
    const args = (manager: string, flag: string): string => run(echo, `${manager} run argv ${flag}`).out;
    // The plan's spelling for each: npm `-- flag`, pnpm the flag bare. Each reaches the script as one `--bail=1`.
    expect(args("npm", "-- --bail=1")).toContain('["--bail=1"]');
    expect(args("pnpm", "--bail=1")).toContain('["--bail=1"]');
    // The other spelling for pnpm hands the script a `--` too: why the plan does not use it.
    expect(args("pnpm", "-- --bail=1")).toContain('["--","--bail=1"]');
  }, 60_000);

  it("Vitest through npm stops at its first failure with the planned command; the whole run does not", () => {
    const whole = run(dir, "npm run test");
    expect(whole.code).not.toBe(0);
    expect(whole.out).toMatch(/Tests\s+2 failed \| 7 passed \(9\)/);
    for (const manager of ["npm"]) {
      const plan = bailPlan("test", dir, `${manager} run test`);
      if (!("command" in plan)) throw new Error(plan.why);
      const early = run(dir, plan.command);
      expect(early.code, `${manager}: ${early.out}`).not.toBe(0);
      // The flag reached Vitest (it echoes the script) and it stopped: one failure reported, or (Vitest 5.1.0, LESSONS
      // SP1.2) none at all, in which case Cairn finds no excerpt and the verify round runs the check again without it.
      expect(early.out, manager).toContain("vitest run --bail=1");
      const reported = early.out.match(/^\s*FAIL\s/gm)?.length ?? 0;
      expect(reported, manager).toBeLessThanOrEqual(1);
      if (reported === 0) expect(failureExcerpt("test", early.out), manager).toBeUndefined();
      else expect(early.out, manager).toMatch(/Tests\s+1 failed/);
    }
  }, 120_000);

  it("gives the model the first failure's own lines, not the whole log", () => {
    const whole = run(dir, "npm run test").out;
    const ex = failureExcerpt("test", whole)!;
    expect(ex).toBeDefined();
    expect(ex.match(/^\s*FAIL\s/gm)).toHaveLength(1);
    expect(ex).toMatch(/AssertionError: expected/);
    // Only the first failure: the second one's own error is not in it (its source line may show in the code frame).
    expect(ex).not.toContain("expected 'x' to be 'y'");
    expect(ex.length).toBeLessThan(whole.length / 3);
    expect(ex.length).toBeLessThanOrEqual(EXCERPT_CHARS + 100);
  }, 60_000);

  it("tsc: the first error with its own lines", () => {
    const out = run(dir, "npm run types").out;
    const ex = failureExcerpt("typecheck", out)!;
    expect(ex).toMatch(/^t\.ts\(1,7\): error TS2322/);
    expect(ex).not.toContain("t.ts(2,");
  }, 60_000);

  it("node --test: the first failing test with its details", () => {
    const n = project({ test: "node --test" }, { "test/x.test.js": 'const test = require("node:test");\nconst assert = require("node:assert");\ntest("first broken", () => assert.equal(1, 2));\ntest("second broken", () => assert.equal(3, 4));\n', "package.json": JSON.stringify({ name: "n", private: true, scripts: { test: "node --test" } }) });
    const out = run(n, "npm run test").out;
    const ex = failureExcerpt("test", out)!;
    expect(ex).toContain("first broken");
    expect(ex).not.toContain("second broken");
  }, 60_000);

  it("says it cannot tell when the output has no failure it knows", () => {
    expect(failureExcerpt("test", "something went wrong\nexit 1")).toBeUndefined();
  });
});

describe("the affected test files, by Cairn's own scan of relative imports", () => {
  const scanRepo = (files: Record<string, string>): string => {
    const dir = project({ test: "vitest run" }, files);
    spawnSync("git", ["init", "-q", dir], { windowsHide: true });
    return dir;
  };
  const base = {
    "src/b.ts": "export const b = 1;\n",
    "src/a.ts": 'import { b } from "./b.js";\nexport const a = b + 1;\n',
    "src/a.test.ts": 'import { a } from "./a";\n',
    "src/c.ts": "export const c = 3;\n",
    "src/c.test.ts": 'import { c } from "./c.ts";\n',
    "test/deep/d.test.ts": 'const { b } = require("../../src/b.js");\n',
  };

  it("walks back from the changed files through imports, `.js` written for `.ts` and require included", () => {
    const dir = scanRepo(base);
    expect(affectedTests(dir, ["src/b.ts"])).toEqual({ tests: ["src/a.test.ts", "test/deep/d.test.ts"] });
    // A changed path as Windows writes it.
    expect(affectedTests(dir, [["src", "c.ts"].join(String.fromCharCode(92))])).toEqual({ tests: ["src/c.test.ts"] });
    expect(affectedTests(dir, ["src/a.test.ts"])).toEqual({ tests: ["src/a.test.ts"] });
    const plan = affectedPlan("test", dir, "npm run test", ["src/b.ts"]);
    expect(plan).toEqual({ command: 'npm run test -- "src/a.test.ts" "test/deep/d.test.ts" --bail=1', files: 1, tests: ["src/a.test.ts", "test/deep/d.test.ts"], runner: "vitest" });
    expect(affectedPlan("test", dir, "pnpm run test", ["src/b.ts"])).toMatchObject({ command: 'pnpm run test "src/a.test.ts" "test/deep/d.test.ts" --bail=1' });
  });

  it("runs the whole suite on any doubt, and says why", () => {
    const dir = scanRepo(base);
    expect(affectedTests(dir, ["package.json"])).toEqual({ why: expect.stringContaining("package.json can reach every test") });
    expect(affectedTests(dir, ["vitest.config.ts"])).toEqual({ why: expect.stringContaining("can reach every test") });
    expect(affectedTests(dir, ["README.md"])).toEqual({ why: expect.stringContaining("README.md can reach every test") });
    const lonely = scanRepo({ ...base, "src/lonely.ts": "export const l = 1;\n" });
    expect(affectedTests(lonely, ["src/lonely.ts"])).toEqual({ why: "no test imports the changed files, so the whole suite runs" });
    const alias = scanRepo({ ...base, "src/e.ts": 'import { b } from "@/b";\n' });
    expect(affectedTests(alias, ["src/b.ts"])).toEqual({ why: expect.stringContaining('imports "@/b"') });
    const nogit = project({ test: "vitest run" }, base);
    expect(affectedTests(nogit, ["src/b.ts"])).toEqual({ why: expect.stringContaining("not a git repository") });
  });
});
