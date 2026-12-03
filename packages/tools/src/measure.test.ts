/**
 * Measurements for the row (brief §12 P6): `read_file`, `grep` and `glob` on a project of about 10,000 files, and the
 * overhead confinement adds per call. The numbers are printed and copied into PROGRESS. It asserts the operations
 * actually ran (a check that prints nothing proves nothing), not a time bound (which depends on the machine).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Confiner } from "./confine.js";
import { globTool, readFileTool } from "./fs-tools.js";
import { grepTool } from "./grep.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

const DIRS = 100;
const FILES_PER_DIR = 100; // 10,000 files
let root: string;
let ctx: ReturnType<typeof toolCtx>;
let fileCount = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "cairn-measure-"));
  ctx = toolCtx(makeServices([root]));
  for (let d = 0; d < DIRS; d++) {
    const dir = join(root, "src", `mod${d}`);
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < FILES_PER_DIR; f++) {
      const needle = d === 42 && f === 7 ? "\nexport const FINDME = true;\n" : "";
      writeFileSync(join(dir, `file${f}.ts`), `export const v${f} = ${f};\n// module ${d} file ${f}\n${needle}`);
      fileCount++;
    }
  }
}, 60000);
// On Windows, removing the 10,000 fixture files can exceed the default hook timeout.
afterAll(() => rmSync(root, { recursive: true, force: true }), 30_000);

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

describe(`measurements on ~${DIRS * FILES_PER_DIR} files`, () => {
  it("read_file, grep and glob run on the large project", async () => {
    const target = join(root, "src", "mod42", "file7.ts");

    const readTimes: number[] = [];
    for (let i = 0; i < 50; i++) {
      const t = performance.now();
      const out = (await readFileTool.run({ path: target }, ctx)) as { ok: boolean };
      readTimes.push(performance.now() - t);
      expect(out.ok).toBe(true);
    }

    const tGrep = performance.now();
    const grep = (await grepTool.run({ pattern: "FINDME", glob: "*.ts" }, ctx)) as { ok: boolean; output: string };
    const grepMs = performance.now() - tGrep;
    expect(grep.ok).toBe(true);
    expect(grep.output).toContain("file7.ts");

    const tGlob = performance.now();
    const glob = (await globTool.run({ pattern: "src/**/*.ts" }, ctx)) as { ok: boolean; output: string };
    const globMs = performance.now() - tGlob;
    expect(glob.ok).toBe(true);

    // Confinement overhead per call: time the single function every file tool goes through.
    const confiner = new Confiner([root]);
    const N = 20000;
    const paths = Array.from({ length: 100 }, (_, i) => join("src", `mod${i % DIRS}`, `file${i % FILES_PER_DIR}.ts`));
    const tConf = performance.now();
    for (let i = 0; i < N; i++) confiner.resolve(paths[i % paths.length] as string);
    const confMsEach = (performance.now() - tConf) / N;

    console.log(
      `[measure] files=${fileCount}; read_file median=${median(readTimes).toFixed(2)}ms (n=50); grep(one call)=${grepMs.toFixed(0)}ms; glob **/*.ts=${globMs.toFixed(0)}ms; confinement resolve=${(confMsEach * 1000).toFixed(1)}µs/call (n=${N})`,
    );
    expect(fileCount).toBe(DIRS * FILES_PER_DIR);
  }, 60000);
});
