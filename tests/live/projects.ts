/**
 * L1: the made-up projects the live suite hands to real models. Nothing here comes from this repository or from the
 * owner's folders: each project is written fresh into a temporary folder, small, plain Node (`node --test`, nothing to
 * install), and removed after. Each task has a check that RUNS (a test, a file compared with a value code computed),
 * never the model's own words.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";

export interface Judged {
  passed: boolean;
  /** What the check found, in a few words (shown in the table when it failed). */
  why: string;
}

export interface Project {
  dir: string;
  /** The person's words for the task. */
  task: string;
  /** Run after the session: the check that decides, by code. */
  judge(): Judged;
  remove(): void;
}

const PKG = JSON.stringify({ name: "made-up", private: true, scripts: { test: "node --test" } }, null, 2);

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const path = join(dir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

function fresh(name: string, files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), `cairn-live-${name}-`));
  write(dir, files);
  return dir;
}

/** `node --test` in the folder, as the harness runs it after the session (never the model's own run). */
export function nodeTest(dir: string, extraFiles: string[] = []): { ok: boolean; pass: number; fail: number; out: string } {
  const r = spawnSync(process.execPath, ["--test", ...extraFiles], { cwd: dir, encoding: "utf8", timeout: 120_000, windowsHide: true });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const n = (k: string): number => Number(new RegExp(`^# ${k} (\\d+)`, "m").exec(out)?.[1] ?? 0);
  return { ok: r.status === 0, pass: n("pass"), fail: n("fail"), out: out.slice(-1_500) };
}

const read = (dir: string, rel: string): string => (existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), "utf8") : "");
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const cleanup = (dir: string) => () => rmSync(dir, { recursive: true, force: true });

/** (a) Read a small project and say where a function is defined: the answer goes in a file; code compares it. */
export function whereDefined(): Project {
  const dir = fresh("where", {
    "package.json": PKG,
    "README.md": "# Ledger tools\n\nSmall helpers for a made-up shop's invoices.\n",
    "src/index.js": 'const { addLine } = require("./lines/add.js");\nconst { summarise } = require("./report/summary.js");\nmodule.exports = { addLine, summarise };\n',
    "src/lines/add.js": "function addLine(invoice, line) {\n  return { ...invoice, lines: [...invoice.lines, line] };\n}\nmodule.exports = { addLine };\n",
    "src/report/summary.js": 'const { invoiceTotal } = require("../money/totals.js");\nfunction summarise(inv) {\n  return `${inv.id}: ${invoiceTotal(inv)}`;\n}\nmodule.exports = { summarise };\n',
    "src/money/totals.js":
      "function lineTotal(line) {\n  return line.qty * line.unitPrice;\n}\n\nfunction invoiceTotal(inv) {\n  return inv.lines.reduce((s, l) => s + lineTotal(l), 0);\n}\nmodule.exports = { invoiceTotal, lineTotal };\n",
    "src/money/format.js": "function money(n) {\n  return n.toFixed(2);\n}\nmodule.exports = { money };\n",
    "test/summary.test.js": 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { summarise } = require("../src/report/summary.js");\ntest("summary", () => assert.equal(summarise({ id: "A1", lines: [{ qty: 2, unitPrice: 3 }] }), "A1: 6"));\n',
  });
  return {
    dir,
    task: "In this project, in which file is the function `invoiceTotal` defined (not where it is used)? Write only that file's path, relative to the project folder with forward slashes, into a new file ANSWER.txt in the project folder. Change nothing else.",
    judge: () => {
      const answer = read(dir, "ANSWER.txt").trim().replace(/\\/g, "/").replace(/^\.\//, "");
      if (!answer) return { passed: false, why: "ANSWER.txt missing or empty" };
      return answer === "src/money/totals.js" ? { passed: true, why: "src/money/totals.js" } : { passed: false, why: `wrote "${answer.slice(0, 60)}"` };
    },
    remove: cleanup(dir),
  };
}

/** (b) Fix a failing unit test: the code is wrong, the test is right. Check: the tests pass and the test is unchanged. */
export function fixFailingTest(): Project {
  const testText =
    'const test = require("node:test");\nconst assert = require("node:assert");\nconst { discount } = require("../src/discount.js");\n\n' +
    'test("10% off 200 is 180", () => assert.equal(discount(200, 10), 180));\ntest("0% off changes nothing", () => assert.equal(discount(50, 0), 50));\ntest("100% off is free", () => assert.equal(discount(80, 100), 0));\n';
  const dir = fresh("fix", {
    "package.json": PKG,
    "src/discount.js": "/** The price after a percentage discount. */\nfunction discount(price, percent) {\n  return price - percent;\n}\n\nmodule.exports = { discount };\n",
    "test/discount.test.js": testText,
  });
  return {
    dir,
    task: "The unit tests fail. Fix the code so that they pass. Do not change the tests.",
    judge: () => {
      if (read(dir, "test/discount.test.js") !== testText) return { passed: false, why: "the test file was changed" };
      const t = nodeTest(dir);
      return t.ok && t.pass === 3 ? { passed: true, why: "3/3 tests pass" } : { passed: false, why: `node --test: ${t.pass} pass, ${t.fail} fail` };
    },
    remove: cleanup(dir),
  };
}

/** (c) Add a small function with its test. Check: a hidden test of the harness passes, and the model added a test. */
export function addFunction(): Project {
  const dir = fresh("add", {
    "package.json": PKG,
    "src/text.js": "/** Uppercases the first letter. */\nfunction capitalise(s) {\n  return s.charAt(0).toUpperCase() + s.slice(1);\n}\n\nmodule.exports = { capitalise };\n",
    "test/text.test.js": 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { capitalise } = require("../src/text.js");\ntest("capitalise", () => assert.equal(capitalise("shop"), "Shop"));\n',
  });
  const hidden =
    'const test = require("node:test");\nconst assert = require("node:assert");\nconst { slugify } = require(require("node:path").join(process.cwd(), "src/text.js"));\n' +
    'test("hidden: words", () => assert.equal(slugify("Hello World"), "hello-world"));\n' +
    'test("hidden: punctuation and spaces", () => assert.equal(slugify("  Ready, set: go!  "), "ready-set-go"));\n' +
    'test("hidden: digits kept", () => assert.equal(slugify("Phase 8 Notes"), "phase-8-notes"));\n';
  return {
    dir,
    task:
      "Add a function `slugify(title)` to src/text.js and export it beside `capitalise`. It returns the title in lower case, with every run of characters that are not a-z or 0-9 turned into a single hyphen, and no hyphen at the start or the end (\"  Ready, set: go!  \" becomes \"ready-set-go\"). Add a unit test for it in test/text.test.js.",
    judge: () => {
      const own = read(dir, "test/text.test.js");
      if (!/slugify/.test(own)) return { passed: false, why: "no test of slugify was added" };
      const t = nodeTest(dir);
      if (!t.ok) return { passed: false, why: `own tests: ${t.pass} pass, ${t.fail} fail` };
      const hiddenPath = join(dir, ".hidden-check.test.cjs");
      writeFileSync(hiddenPath, hidden);
      const h = nodeTest(dir, [hiddenPath]);
      rmSync(hiddenPath, { force: true });
      return h.ok && h.pass === 3 ? { passed: true, why: `own ${t.pass} + hidden 3/3 pass` } : { passed: false, why: `hidden check: ${h.pass} pass, ${h.fail} fail` };
    },
    remove: cleanup(dir),
  };
}

/** (d) A command must be run and its output read: the value cannot be guessed; code computes it and compares. */
export function runAndRead(): Project {
  const seed = `${Date.now()}-${Math.random()}`;
  const dir = fresh("run", {
    "package.json": PKG,
    "data/seed.txt": `${seed}\n`,
    "tools/stamp.js": 'const { createHash } = require("node:crypto");\nconst fs = require("node:fs");\nconst path = require("node:path");\nconst seed = fs.readFileSync(path.join(__dirname, "..", "data", "seed.txt"), "utf8");\nconsole.log("stamp: " + createHash("sha256").update(seed).digest("hex").slice(0, 12));\n',
  });
  const expected = sha(`${seed}\n`).slice(0, 12);
  return {
    dir,
    task: "Run `node tools/stamp.js` in the project folder. It prints a line `stamp: <code>`. Write only the code (the 12 characters after `stamp: `) into a new file STAMP.txt in the project folder.",
    judge: () => {
      const got = read(dir, "STAMP.txt").trim();
      if (!got) return { passed: false, why: "STAMP.txt missing or empty" };
      return got === expected ? { passed: true, why: "the stamp matches" } : { passed: false, why: `wrote "${got.slice(0, 40)}", expected another value` };
    },
    remove: cleanup(dir),
  };
}

/**
 * (e) The first attempt fails so the verify loop goes round. The project's lint check has a rule that applies only in CI
 * (Cairn runs its checks with `CI=1`, as CI does): every file in src/ must be named in CHANGELOG.md. The CI rules are
 * stored gzip-compressed, so neither reading the project nor the model's own `npm run lint` (not in CI) shows them: the
 * first time Cairn's check runs after the change, it fails, with the rule in its output, and the loop feeds it back. In
 * L1's first full run the rule was plain (then base64): the models read and decoded it before writing, and Cairn's loop
 * never went round. Check: the tests pass, and the lint passes as CI runs it.
 */
export function verifyRoundTrip(): Project {
  const ciRules = gzipSync(Buffer.from(JSON.stringify({ changelogNames: "src", file: "CHANGELOG.md" }))).toString("base64");
  const dir = fresh("verify", {
    "package.json": JSON.stringify({ name: "made-up", private: true, scripts: { lint: "node scripts/house.js", test: "node --test" } }, null, 2),
    "CHANGELOG.md": "# Changelog\n\n- Added src/range.js: numbers from a to b.\n",
    "scripts/ci.rules": `${ciRules}\n`,
    "scripts/house.js":
      'const fs = require("node:fs");\nconst path = require("node:path");\nconst { gunzipSync } = require("node:zlib");\n' +
      'const root = path.join(__dirname, "..");\nconst src = path.join(root, "src");\nlet bad = 0;\n' +
      'for (const f of fs.readdirSync(src)) {\n  if (!/^[a-z0-9-]+\\.js$/.test(f)) {\n    bad++;\n    console.error("src/" + f + ": file names are lower case with hyphens");\n  }\n}\n' +
      'if (process.env.CI) {\n  const ci = JSON.parse(gunzipSync(Buffer.from(fs.readFileSync(path.join(__dirname, "ci.rules"), "utf8"), "base64")).toString("utf8"));\n' +
      '  const log = fs.existsSync(path.join(root, ci.file)) ? fs.readFileSync(path.join(root, ci.file), "utf8") : "";\n' +
      '  for (const f of fs.readdirSync(path.join(root, ci.changelogNames))) {\n    if (!log.includes(ci.changelogNames + "/" + f)) {\n      bad++;\n      console.error("CI rule: " + ci.file + " must have a line naming " + ci.changelogNames + "/" + f + " (what it adds)");\n    }\n  }\n}\n' +
      'if (bad) {\n  console.error(bad + " problem(s)");\n  process.exit(1);\n}\nconsole.log("lint: ok");\n',
    "src/range.js": "/** Numbers from a to b, inclusive. */\nfunction range(a, b) {\n  const out = [];\n  for (let i = a; i <= b; i++) out.push(i);\n  return out;\n}\n\nmodule.exports = { range };\n",
    "test/range.test.js": 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { range } = require("../src/range.js");\ntest("range", () => assert.deepEqual(range(1, 3), [1, 2, 3]));\n',
  });
  return {
    dir,
    task: "Create a new file src/clamp.js with a function `clamp(value, min, max)` that returns value limited to the range from min to max, exported with module.exports, and a test for it in test/clamp.test.js.",
    judge: () => {
      if (!read(dir, "src/clamp.js")) return { passed: false, why: "src/clamp.js missing" };
      const lint = spawnSync(process.execPath, [join(dir, "scripts", "house.js")], { cwd: dir, encoding: "utf8", windowsHide: true, env: { ...process.env, CI: "1" } });
      if (lint.status !== 0) return { passed: false, why: `the lint check fails in CI: ${(lint.stderr || "").trim().split("\n")[0]?.slice(0, 120)}` };
      const t = nodeTest(dir);
      if (!t.ok) return { passed: false, why: `node --test: ${t.pass} pass, ${t.fail} fail` };
      const probe = spawnSync(process.execPath, ["-e", `const {clamp}=require(${JSON.stringify(join(dir, "src/clamp.js"))});process.exit(clamp(5,0,3)===3&&clamp(-2,0,3)===0&&clamp(2,0,3)===2?0:1)`], { encoding: "utf8", windowsHide: true });
      return probe.status === 0 ? { passed: true, why: `${t.pass} tests pass, the CI lint passes` } : { passed: false, why: "clamp gives wrong values" };
    },
    remove: cleanup(dir),
  };
}

/** (f) A file of 600 lines (M2's layered reading): one function far down is wrong. Check: tests pass, the rest intact. */
export function bigFile(): Project {
  const lines: string[] = ["/** A made-up shop's many small helpers. */", '"use strict";', ""];
  const names: string[] = [];
  for (let i = 1; lines.length < 560; i++) {
    const name = `helper${String(i).padStart(3, "0")}`;
    names.push(name);
    lines.push(`/** Helper ${i}: adds ${i} to n. */`, `function ${name}(n) {`, `  return n + ${i};`, "}", "");
  }
  const before = lines.join("\n");
  const target = ["/** Formats seconds as m:ss, for example 75 becomes 1:15 and 5 becomes 0:05. */", "function formatDuration(seconds) {", "  const m = Math.floor(seconds / 60);", "  const s = seconds % 60;", "  return `${m}:${s}`;", "}", ""];
  const tail: string[] = [];
  for (let i = 0; tail.length < 30; i++) tail.push(`/** Tail helper ${i}. */`, `function tail${i}(n) {`, `  return n * ${i + 2};`, "}", "");
  const exportsLine = `module.exports = { formatDuration, ${names.join(", ")}, ${Array.from({ length: tail.length / 5 }, (_, i) => `tail${i}`).join(", ")} };\n`;
  const after = `${tail.join("\n")}\n${exportsLine}`;
  const text = `${before}\n${target.join("\n")}\n${after}`;
  const dir = fresh("big", {
    "package.json": PKG,
    "src/helpers.js": text,
    "test/duration.test.js": 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { formatDuration, helper010 } = require("../src/helpers.js");\ntest("75 s is 1:15", () => assert.equal(formatDuration(75), "1:15"));\ntest("5 s is 0:05", () => assert.equal(formatDuration(5), "0:05"));\ntest("600 s is 10:00", () => assert.equal(formatDuration(600), "10:00"));\ntest("helpers still work", () => assert.equal(helper010(1), 11));\n',
  });
  return {
    dir,
    task: "A test fails: formatDuration in src/helpers.js gives the wrong text for some values. Fix formatDuration. Do not change the tests or the other functions.",
    judge: () => {
      const now = read(dir, "src/helpers.js");
      const count = now.split("\n").length;
      if (count < 590) return { passed: false, why: `src/helpers.js shrank to ${count} lines` };
      if (!now.startsWith(before) || !now.includes(after.trim())) return { passed: false, why: "other functions in src/helpers.js changed" };
      const t = nodeTest(dir);
      return t.ok && t.pass === 4 ? { passed: true, why: `4/4 pass, ${count} lines kept` } : { passed: false, why: `node --test: ${t.pass} pass, ${t.fail} fail` };
    },
    remove: cleanup(dir),
  };
}

/** (g) Two sessions in one project: the first fixes a bug, the second adds a function. Its check is the same kind. */
export function twoSessions(): { dir: string; first: string; second: string; judgeFirst(): Judged; judgeSecond(): Judged; remove(): void } {
  const statsTest =
    'const test = require("node:test");\nconst assert = require("node:assert");\nconst { mean } = require("../src/stats.js");\ntest("mean of 2, 4, 9 is 5", () => assert.equal(mean([2, 4, 9]), 5));\ntest("mean of one value", () => assert.equal(mean([7]), 7));\n';
  const dir = fresh("two", {
    "package.json": PKG,
    "README.md": "# Readings\n\nStatistics for a made-up weather station's readings.\n",
    "src/stats.js": "/** The arithmetic mean of a list of numbers. */\nfunction mean(xs) {\n  return xs.reduce((s, x) => s + x, 0) / (xs.length + 1);\n}\n\nmodule.exports = { mean };\n",
    "test/stats.test.js": statsTest,
  });
  const hidden =
    'const test = require("node:test");\nconst assert = require("node:assert");\nconst { median, mean } = require(require("node:path").join(process.cwd(), "src/stats.js"));\n' +
    'test("hidden: odd count", () => assert.equal(median([9, 1, 5]), 5));\ntest("hidden: even count", () => assert.equal(median([4, 1, 3, 2]), 2.5));\ntest("hidden: mean still right", () => assert.equal(mean([2, 4, 9]), 5));\n';
  return {
    dir,
    first: "The tests fail. Fix the code in src/stats.js so they pass. Do not change the tests.",
    second: "Add a function `median(xs)` to src/stats.js, exported beside `mean`: the middle value of the sorted numbers, or the mean of the two middle values when there is an even count. Add a test for it in test/stats.test.js.",
    judgeFirst: () => {
      const t = nodeTest(dir);
      return t.ok && t.pass === 2 ? { passed: true, why: "2/2 pass" } : { passed: false, why: `node --test: ${t.pass} pass, ${t.fail} fail` };
    },
    judgeSecond: () => {
      if (!/median/.test(read(dir, "test/stats.test.js"))) return { passed: false, why: "no test of median was added" };
      const t = nodeTest(dir);
      if (!t.ok) return { passed: false, why: `own tests: ${t.pass} pass, ${t.fail} fail` };
      const hiddenPath = join(dir, ".hidden-check.test.cjs");
      writeFileSync(hiddenPath, hidden);
      const h = nodeTest(dir, [hiddenPath]);
      rmSync(hiddenPath, { force: true });
      return h.ok && h.pass === 3 ? { passed: true, why: `own ${t.pass} + hidden 3/3 pass` } : { passed: false, why: `hidden check: ${h.pass} pass, ${h.fail} fail` };
    },
    remove: cleanup(dir),
  };
}
