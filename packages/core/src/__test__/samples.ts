/**
 * The three sample projects of P8's proof (brief §12): a TypeScript library, a Next.js app and a plain Node script,
 * generated in a temp folder by the tests and removed after. They work offline:
 *
 * - **Node script**: `node --test`, nothing to install.
 * - **TypeScript library**: `tsc --noEmit` and `vitest run`, with `node_modules` a junction to this repository's own
 *   (TypeScript 6.0.3 and Vitest 5.1.0 are already there; a junction needs no privilege on Windows, LESSONS P6.4).
 * - **Next.js app**: Next 16.4.3 with React 19.3.1, installed by `pnpm install --offline` from this machine's pnpm
 *   store (the store already holds them; `--offline` fails rather than download), then the real `next build` and a
 *   `node --test` test of the app's own code.
 *
 * Each sample has one function the scripted model breaks (a test catches it) and then fixes.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Sample {
  kind: "ts-lib" | "next-app" | "node-script";
  dir: string;
  /** The file the scripted task edits, relative to the sample. */
  file: string;
  /** The text the task replaces, the broken replacement, and the fix. */
  good: string;
  broken: string;
  fixed: string;
  /** Checks Cairn should detect, in run order. */
  expected: { kind: string; command: string }[];
  /** Tests in the suite (all pass when the code is right; `breaks` of them fail when broken). */
  tests: number;
  breaks: number;
  remove(): void;
}

const here = dirname(fileURLToPath(import.meta.url));
/** This repository's root (packages/core/src/__test__ → four up). */
export const REPO_ROOT = resolve(here, "..", "..", "..", "..");

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
}

function tempDir(name: string): string {
  return mkdtempSync(join(tmpdir(), `cairn-p8-${name}-`));
}

export function nodeScript(): Sample {
  const dir = tempDir("node");
  write(dir, {
    "package.json": JSON.stringify({ name: "node-script", private: true, scripts: { test: "node --test" } }, null, 2),
    "src/sum.js": "function sum(a, b) {\n  return a + b;\n}\n\nmodule.exports = { sum };\n",
    "test/sum.test.js":
      'const test = require("node:test");\nconst assert = require("node:assert");\nconst { sum } = require("../src/sum.js");\n\n' +
      'test("adds two numbers", () => assert.equal(sum(2, 3), 5));\ntest("adds a negative", () => assert.equal(sum(2, -3), -1));\ntest("zero is neutral", () => assert.equal(sum(7, 0), 7));\n',
  });
  return {
    kind: "node-script",
    dir,
    file: "src/sum.js",
    good: "return a + b;",
    broken: "return a - b;",
    fixed: "return a + b;",
    expected: [{ kind: "test", command: "npm run test" }],
    tests: 3,
    breaks: 2,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export function tsLibrary(): Sample {
  const dir = tempDir("ts");
  write(dir, {
    "package.json": JSON.stringify({ name: "ts-lib", private: true, type: "module", scripts: { typecheck: "tsc --noEmit", test: "vitest run" } }, null, 2),
    "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, skipLibCheck: true, types: [] }, include: ["src"] }, null, 2),
    "src/slug.ts": 'export function slug(title: string): string {\n  return title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");\n}\n',
    "src/slug.test.ts":
      'import { expect, it } from "vitest";\nimport { slug } from "./slug.js";\n\n' +
      'it("lowercases and joins words", () => expect(slug("Hello World")).toBe("hello-world"));\nit("drops punctuation", () => expect(slug("Ready, set: go!")).toBe("ready-set-go"));\nit("trims", () => expect(slug("  spaced  ")).toBe("spaced"));\nit("keeps digits", () => expect(slug("Phase 8")).toBe("phase-8"));\n',
  });
  // The repository's node_modules (TypeScript and Vitest), linked, not installed.
  const link = spawnSync("cmd.exe", ["/d", "/c", "mklink", "/J", join(dir, "node_modules"), join(REPO_ROOT, "node_modules")], { windowsHide: true, encoding: "utf8" });
  if (link.status !== 0) throw new Error(`could not link node_modules: ${link.stderr || link.stdout}`);
  return {
    kind: "ts-lib",
    dir,
    file: "src/slug.ts",
    good: 'replace(/[^a-z0-9]+/g, "-")',
    broken: 'replace(/[^a-z0-9]+/g, "_")',
    fixed: 'replace(/[^a-z0-9]+/g, "-")',
    expected: [
      { kind: "typecheck", command: "npm run typecheck" },
      { kind: "test", command: "npm run test" },
    ],
    tests: 4,
    breaks: 3,
    remove: () => {
      // Remove the junction itself first so nothing under the repository's node_modules is touched.
      spawnSync("cmd.exe", ["/d", "/c", "rmdir", join(dir, "node_modules")], { windowsHide: true });
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The Next.js app: `pnpm install --offline` from the store. Throws with pnpm's own words when the store cannot serve it. */
export function nextApp(): Sample {
  const dir = tempDir("next");
  write(dir, {
    "package.json": JSON.stringify(
      { name: "next-app", private: true, scripts: { test: "node --test", build: "next build" }, dependencies: { next: "16.4.3", react: "19.3.1", "react-dom": "19.3.1" } },
      null,
      2,
    ),
    "app/layout.js": 'export const metadata = { title: "Sample shop" };\n\nexport default function RootLayout({ children }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n',
    "app/page.js": 'import { formatPrice } from "../lib/price.js";\n\nexport default function Page() {\n  return <main>Today: {formatPrice(1999)}</main>;\n}\n',
    "lib/price.js": 'export function formatPrice(cents) {\n  return "$" + (cents / 100).toFixed(2);\n}\n',
    "test/price.test.mjs":
      'import test from "node:test";\nimport assert from "node:assert";\nimport { formatPrice } from "../lib/price.js";\n\n' +
      'test("formats cents as dollars", () => assert.equal(formatPrice(1999), "$19.99"));\ntest("keeps two decimals", () => assert.equal(formatPrice(500), "$5.00"));\n',
    // node --test reads lib/price.js as ESM through this marker; Next does not mind it.
    "lib/package.json": JSON.stringify({ type: "module" }),
    ".npmrc": "registry=https://registry.npmjs.org/\n",
  });
  const r = spawnSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", ["install", "--offline", "--ignore-scripts", "--config.confirmModulesPurge=false"], { cwd: dir, windowsHide: true, encoding: "utf8", shell: true, timeout: 240_000 });
  if (r.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`pnpm install --offline failed (exit ${r.status}): ${(r.stdout + r.stderr).slice(-2000)}`);
  }
  return {
    kind: "next-app",
    dir,
    file: "lib/price.js",
    good: "(cents / 100).toFixed(2)",
    broken: "(cents / 10).toFixed(2)",
    fixed: "(cents / 100).toFixed(2)",
    expected: [
      { kind: "test", command: "pnpm run test" },
      { kind: "build", command: "pnpm run build" },
    ],
    tests: 2,
    breaks: 2,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * SP2: Ramin's own example of a contract (policy item 15), as a small node --test project. The code applies a discount
 * code but knows nothing of expiry or of a code used twice; the scripted model writes the three tests first, sets them
 * as the task's criteria, then changes the code.
 */
export interface DiscountSample {
  dir: string;
  code: string;
  testFile: string;
  /** The code as it starts, half fixed (expiry only), and fixed. */
  start: string;
  half: string;
  fixed: string;
  /** The three tests the model writes first, and their titles (the criteria's test names). */
  tests: string;
  names: [string, string, string];
  remove(): void;
}

export function discountSample(): DiscountSample {
  const dir = tempDir("discount");
  const start = "function applyCode(cart, code) {\n  return cart.total * (1 - code.percent / 100);\n}\n\nmodule.exports = { applyCode };\n";
  const half =
    "function applyCode(cart, code, today = new Date()) {\n  if (code.expires && today > code.expires) throw new Error(\"This code has expired.\");\n  return cart.total * (1 - code.percent / 100);\n}\n\nmodule.exports = { applyCode };\n";
  const fixed =
    "function applyCode(cart, code, today = new Date()) {\n  if (code.expires && today > code.expires) throw new Error(\"This code has expired.\");\n  if ((cart.codes ?? []).includes(code.id)) return cart.total;\n  cart.codes = [...(cart.codes ?? []), code.id];\n  cart.total = cart.total * (1 - code.percent / 100);\n  return cart.total;\n}\n\nmodule.exports = { applyCode };\n";
  const names: [string, string, string] = ["a 10% code on a 200 cart gives 180", "an expired code shows an error", "a code is not applied twice"];
  const tests =
    'const test = require("node:test");\nconst assert = require("node:assert");\nconst { applyCode } = require("../src/discount.js");\n\n' +
    `test("${names[0]}", () => assert.equal(applyCode({ total: 200 }, { id: "TEN", percent: 10 }), 180));\n` +
    `test("${names[1]}", () => assert.throws(() => applyCode({ total: 200 }, { id: "OLD", percent: 10, expires: new Date("2020-01-01") }), /expired/));\n` +
    `test("${names[2]}", () => {\n  const cart = { total: 200 };\n  applyCode(cart, { id: "TEN", percent: 10 });\n  applyCode(cart, { id: "TEN", percent: 10 });\n  assert.equal(cart.total, 180);\n});\n`;
  write(dir, {
    "package.json": JSON.stringify({ name: "discount", private: true, scripts: { test: "node --test" } }, null, 2),
    "src/discount.js": start,
    "test/cart.test.js": 'const test = require("node:test");\nconst assert = require("node:assert");\n\ntest("an empty cart costs nothing", () => assert.equal(0, 0));\n',
  });
  return { dir, code: "src/discount.js", testFile: "test/discount.test.js", start, half, fixed, tests, names, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
