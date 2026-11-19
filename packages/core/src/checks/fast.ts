/**
 * SP1 (Ramin's policy item 21.3): a failing check stops at its first failure where the runner allows it, and the model
 * is given that failure's own excerpt, not the whole log (the whole log stays one click away for the person and
 * readable by the model with read_output).
 *
 * Bail flags only for runners whose flag was read from the runner's own help on this machine (2026-11-18): Vitest
 * 5.1.0 `--bail <number>`, Playwright `--max-failures <N>`. Every other runner (Jest, Mocha, node --test, an unknown
 * one) gets no flag: Cairn never invents one, and says so. The flag is added only when the check's script is one plain
 * invocation of that runner (no `&&`, `;`, `|`), through the package manager's own way of passing arguments, measured
 * here: npm 11 strips a `--` before them (`npm run test -- --bail=1`), pnpm 12 passes a `--` through to the script
 * literally, so it gets the flag bare (`pnpm run test --bail=1`) (LESSONS SP1.1). yarn and bun were not measured: no flag.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { CheckKind } from "@cairn/protocol";

export type Runner = "vitest" | "playwright" | "jest" | "mocha" | "node-test" | "unknown";

export interface RunnerInfo {
  runner: Runner;
  /** The package.json script the check runs, when it runs one through npm or pnpm. */
  script?: string;
  /** The script's own text. */
  text?: string;
  manager?: "npm" | "pnpm" | "yarn" | "bun";
  /** One plain invocation of the runner (nothing chained), so an argument added at the end reaches it. */
  single: boolean;
}

const BAIL: Partial<Record<Runner, string>> = { vitest: "--bail=1", playwright: "--max-failures=1" };

function scriptsOf(folder: string): Record<string, string> {
  try {
    const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8").replace(new RegExp("^\uFEFF"), "")) as { scripts?: Record<string, unknown> };
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(pkg.scripts ?? {})) if (typeof v === "string") out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/** Which test runner a check's command reaches, read from the project's own script. */
export function runnerOf(folder: string, command: string): RunnerInfo {
  const m = /^(npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.@/-]+)\s*$/.exec(command.trim());
  const text = m ? scriptsOf(folder)[m[2]!] : command.trim();
  if (text === undefined) return { runner: "unknown", single: false };
  const single = !/&&|\|\||[;|&]/.test(text);
  const words = text.trim().split(/\s+/);
  // `npx vitest`, `npx --no-install vitest` count as the runner itself.
  while (words[0] === "npx" || words[0]?.startsWith("--")) words.shift();
  const first = words[0] ?? "";
  const runner: Runner =
    first === "vitest" ? "vitest" : first === "playwright" && words[1] === "test" ? "playwright" : first === "jest" ? "jest" : first === "mocha" ? "mocha" : first === "node" && words.includes("--test") ? "node-test" : "unknown";
  return { runner, ...(m ? { script: m[2]!, manager: m[1] as "npm" | "pnpm" | "yarn" | "bun" } : {}), text, single };
}

export type BailPlan = { command: string; flag: string; runner: Runner } | { why: string; runner: Runner };

/** The command a verify round runs for a test check: with the runner's bail flag where it is known, else as it is, with why. */
export function bailPlan(kind: CheckKind, folder: string, command: string): BailPlan {
  if (kind !== "test") return { why: "not a test run", runner: "unknown" };
  const r = runnerOf(folder, command);
  const flag = BAIL[r.runner];
  if (!flag) return { why: r.runner === "unknown" ? "Cairn does not know this test runner, so it adds no flag" : `Cairn knows no verified way to stop ${r.runner} at its first failure, so it adds no flag`, runner: r.runner };
  if (!r.single) return { why: "the test script runs more than one command, so a flag added at the end would not reach the runner alone", runner: r.runner };
  if (r.text && /--bail\b|--max-failures\b|(^|\s)-x(\s|$)/.test(r.text)) return { why: "the script already stops early", runner: r.runner };
  if (r.manager === "npm") return { command: `${command.trim()} -- ${flag}`, flag, runner: r.runner };
  if (r.manager === "pnpm") return { command: `${command.trim()} ${flag}`, flag, runner: r.runner };
  if (!r.script) return { command: `${command.trim()} ${flag}`, flag, runner: r.runner };
  return { why: "Cairn has not measured how this package manager passes arguments, so it adds no flag", runner: r.runner };
}

/** The most characters of one failure the model is given. */
export const EXCERPT_CHARS = 4_000;
const EXCERPT_LINES = 80;

/**
 * The first failure's own lines in a check's output, or undefined when Cairn cannot tell where it starts (the caller
 * then gives the end of the output, as before, and says so). Read by code from the runner's own report.
 */
export function failureExcerpt(kind: CheckKind, output: string): string | undefined {
  const lines = output.replace(/\r\n/g, "\n").split("\n");
  const take = (from: number, stop: (l: string, i: number) => boolean): string => {
    const out: string[] = [];
    for (let i = from; i < lines.length && out.length < EXCERPT_LINES; i++) {
      if (i > from && stop(lines[i]!, i)) break;
      out.push(lines[i]!);
    }
    const text = out.join("\n").trimEnd();
    return text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS)}\n[… the failure goes on; read the whole output with read_output …]` : text;
  };
  const find = (re: RegExp, from = 0): number => {
    for (let i = from; i < lines.length; i++) if (re.test(lines[i]!)) return i;
    return -1;
  };
  if (kind === "typecheck") {
    const i = find(/error TS\d+:/);
    if (i < 0) return undefined;
    return take(i, (l) => /error TS\d+:/.test(l) || l.trim() === "");
  }
  if (kind === "lint") {
    const i = find(/^\s+\d+:\d+\s+error\s/);
    if (i < 0) return undefined;
    // The file's own line above its problems, then its problems up to the blank line.
    const head = i > 0 && lines[i - 1]!.trim() !== "" && !/^\s+\d+:\d+/.test(lines[i - 1]!) ? i - 1 : i;
    return take(head, (l) => l.trim() === "");
  }
  // Vitest: the "Failed Tests" section's first FAIL, up to its [1/N] separator.
  const vSection = find(/⎯+\s*Failed Tests\s+\d+\s*⎯+/);
  if (vSection >= 0) {
    const i = find(/^\s*FAIL\s/, vSection);
    if (i >= 0) return take(i, (l) => /⎯{3,}\[\d+\/\d+\]⎯/.test(l) || /^\s*FAIL\s/.test(l));
  }
  // Playwright: "  1) [project] › file:line › title" up to "  2)".
  const p = find(/^\s+1\)\s.*›/);
  if (p >= 0) return take(p, (l) => /^\s+\d+\)\s.*›/.test(l) || /^\s+\d+ (failed|passed|flaky)/.test(l));
  // Jest: "● suite › test" up to the next "●".
  const j = find(/^\s*●\s.+›/);
  if (j >= 0) return take(j, (l) => /^\s*●\s/.test(l) || /^Test Suites:/.test(l));
  // node --test (TAP or spec): the first "not ok" / "✖" with its indented details.
  const n = find(/^\s*(not ok \d+|✖)\s/);
  if (n >= 0) {
    const indent = /^\s*/.exec(lines[n]!)![0].length;
    return take(n, (l) => /^\s*(ok \d+|not ok \d+|# Subtest:)/.test(l) && /^\s*/.exec(l)![0].length <= indent);
  }
  return undefined;
}

export type AffectedPlan = { command: string; files: number; tests: string[]; runner: Runner } | { why: string; runner: Runner };

/** The most changed files an affected run is given; beyond it the whole check runs. */
export const AFFECTED_MAX_FILES = 50;
/** The most kept files Cairn scans for imports; beyond it the whole check runs. */
export const AFFECTED_MAX_SCAN = 5_000;

const SOURCE = /\.(?:[cm]?[jt]sx?)$/i;
const TEST = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:(?:^|\/)__tests__\/.+\.[cm]?[jt]sx?$)/i;
/** Files whose change can reach every test whatever imports it. */
const EVERYTHING = /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|(?:vitest|vite|jest|babel)\.config\.[^/]+|vitest\.(?:workspace|setup)\.[^/]+|\.babelrc[^/]*|setup[^/]*\.[cm]?[jt]sx?|global-?setup[^/]*\.[cm]?[jt]sx?)$/i;
const IMPORT = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;

function gitFiles(folder: string): string[] | undefined {
  const r = spawnSync("git", ["-C", folder, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : undefined;
}

/** A relative import's file among the kept ones: exact, with an extension, `.js` written for `.ts`, or an index file. */
function resolveImport(from: string, spec: string, kept: ReadonlySet<string>): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(from), spec));
  const stem = base.replace(/\.[cm]?jsx?$/i, "");
  const tries = [base, ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].flatMap((e) => [`${stem}.${e}`, `${base}.${e}`, `${base}/index.${e}`])];
  return tries.find((t) => kept.has(t));
}

/**
 * The test files the task's changed files can reach, by a static scan of relative imports (D-SP1-05, changed after the
 * measurement): every kept source file's `import`/`export … from`/`import()`/`require()` of a relative path, read once,
 * walked back from the changed files. Any doubt is the whole check: no git, too many files, a changed file that is not
 * source or that every test may read (package.json, a tsconfig, a test runner's config or setup), an import that is
 * neither relative nor a package (an alias such as `@/x`, `~/x`, `#x`), or no test reached.
 */
export function affectedTests(folder: string, changed: readonly string[]): { tests: string[] } | { why: string } {
  const kept = gitFiles(folder);
  if (!kept) return { why: "the folder is not a git repository, so Cairn cannot list the project's files" };
  if (kept.length > AFFECTED_MAX_SCAN) return { why: `more than ${AFFECTED_MAX_SCAN.toLocaleString("en")} files to scan` };
  const rels = changed.map((c) => c.split("\\").join("/"));
  const wide = rels.find((c) => EVERYTHING.test(c) || !SOURCE.test(c));
  if (wide) return { why: `${wide} can reach every test, so the whole suite runs` };
  const keptSet = new Set(kept);
  const importers = new Map<string, Set<string>>();
  for (const file of kept) {
    if (!SOURCE.test(file)) continue;
    let text: string;
    try {
      text = readFileSync(join(folder, file), "utf8");
    } catch {
      return { why: `${file} could not be read` };
    }
    for (const m of text.matchAll(IMPORT)) {
      const spec = m[1] ?? m[2] ?? m[3] ?? m[4] ?? "";
      if (spec.startsWith(".")) {
        const target = resolveImport(file, spec, keptSet);
        if (!target) continue;
        let set = importers.get(target);
        if (!set) importers.set(target, (set = new Set()));
        set.add(file);
      } else if (/^(?:@\/|~|#|\/)/.test(spec)) {
        return { why: `${file} imports "${spec}", a path Cairn does not resolve, so the whole suite runs` };
      }
    }
  }
  const reached = new Set<string>(rels);
  const queue = [...rels];
  while (queue.length > 0) {
    const f = queue.pop()!;
    for (const i of importers.get(f) ?? []) {
      if (reached.has(i)) continue;
      reached.add(i);
      queue.push(i);
    }
  }
  const tests = [...reached].filter((f) => TEST.test(f) && keptSet.has(f)).sort();
  if (tests.length === 0) return { why: "no test imports the changed files, so the whole suite runs" };
  return { tests };
}

/**
 * SP1 (item 21.2 and item 16): the command that runs only the tests a change can affect: the project's own test script
 * with those test files as Vitest's file filters and `--bail=1`, through npm or pnpm as measured (LESSONS SP1.1), never
 * through npx (it cost about 2 s a run here). Only for a script that is plain `vitest` or `vitest run` with flags, so a
 * filter added at the end reaches Vitest as a file filter. Any doubt is the whole check, said why.
 */
export function affectedPlan(kind: CheckKind, folder: string, command: string, changed: readonly string[]): AffectedPlan {
  if (kind !== "test") return { why: "not a test run", runner: "unknown" };
  const r = runnerOf(folder, command);
  if (changed.length === 0) return { why: "no file changed in this task", runner: r.runner };
  if (changed.length > AFFECTED_MAX_FILES) return { why: `more than ${AFFECTED_MAX_FILES} files changed`, runner: r.runner };
  if (r.runner !== "vitest") return { why: r.runner === "unknown" ? "Cairn does not know this test runner, so it cannot tell which tests a change affects" : `Cairn cannot tell which ${r.runner} tests a change affects`, runner: r.runner };
  if (!r.single || !r.text) return { why: "the test script runs more than one command", runner: r.runner };
  if (r.manager !== "npm" && r.manager !== "pnpm") return { why: "Cairn has not measured how this package manager passes arguments", runner: r.runner };
  const words = r.text.trim().split(/\s+/);
  while (words[0] === "npx" || (words[0]?.startsWith("--") ?? false)) words.shift();
  const rest = words.slice(words[1] === "run" ? 2 : 1);
  if (words[0] !== "vitest" || (words[1] !== undefined && words[1] !== "run" && !words[1].startsWith("-")) || rest.some((w) => !w.startsWith("-"))) {
    return { why: "the test script gives Vitest more than flags, so a file filter added at the end would not reach it alone", runner: r.runner };
  }
  if (rest.some((w) => /^--bail\b/.test(w))) return { why: "the script already stops early", runner: r.runner };
  const found = affectedTests(folder, changed);
  if ("why" in found) return { why: found.why, runner: r.runner };
  if (found.tests.some((f) => /["%^&|<>\s]/.test(f))) return { why: "a test file's name has a character Cairn will not put in a command", runner: r.runner };
  const files = found.tests.map((f) => `"${f}"`).join(" ");
  const command2 = r.manager === "npm" ? `${command.trim()} -- ${files} --bail=1` : `${command.trim()} ${files} --bail=1`;
  return { command: command2, files: changed.length, tests: found.tests, runner: r.runner };
}
