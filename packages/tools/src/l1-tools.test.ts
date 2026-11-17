/**
 * L1: what real models did with the tools that the app got wrong (seen in the live suite's traces, 2026-11-17).
 *  - `grep` with one file as its `path` (Kimi K3.1 Pro): the file was used as the search's working folder, so the spawn
 *    failed with ENOENT, named as rg.exe missing.
 *  - `read_file` of a file that is not there (DeepSeek V4.1 Flash, GLM 5.3 guessed `test/helpers.test.js`): recorded as
 *    a refusal by Guard 1 (`refusedGuard: "confinement"`, code "denied"), a false security event in the log.
 * A path outside the project is still refused by Guard 1, exactly as before.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { globTool, listDirTool, readFileTool } from "./fs-tools.js";
import { grepTool } from "./grep.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

let root: string;
let ctx: ReturnType<typeof toolCtx>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cairn-l1-tools-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "helpers.js"), "function formatDuration(s) {\n  return s;\n}\nmodule.exports = { formatDuration };\n");
  ctx = toolCtx(makeServices([root]));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("L1 tools as real models call them", () => {
  it("grep with one file as its path searches that file", async () => {
    const out = (await grepTool.run({ pattern: "formatDuration|module\\.exports", path: "src/helpers.js" }, ctx)) as { ok: boolean; output: string };
    expect(out.ok).toBe(true);
    expect(out.output).toMatch(/^2 matching lines:/);
    expect(out.output).toContain("helpers.js:1:function formatDuration");
  });

  it("a file that is not there is an ordinary miss, not a refusal by Guard 1", async () => {
    const read = (await readFileTool.run({ path: "test/helpers.test.js" }, ctx)) as { ok: boolean; output: string; refusedGuard?: string };
    expect(read.ok).toBe(false);
    expect(read.refusedGuard).toBeUndefined();
    expect(read.output).toBe("There is no file or folder at test\\helpers.test.js. Use list_dir or glob to see what is there.".replace(/\\/g, process.platform === "win32" ? "\\" : "/"));
    const list = (await listDirTool.run({ path: "nowhere" }, ctx)) as { ok: boolean; refusedGuard?: string };
    expect(list.ok).toBe(false);
    expect(list.refusedGuard).toBeUndefined();
    const grep = (await grepTool.run({ pattern: "x", path: "nowhere" }, ctx)) as { ok: boolean; refusedGuard?: string };
    expect(grep.refusedGuard).toBeUndefined();
  });

  it("read_file on a folder gives its entries (11 such reads in 63 live sessions, each a wasted step before)", async () => {
    const out = (await readFileTool.run({ path: "src" }, ctx)) as { ok: boolean; output: string };
    expect(out.ok).toBe(true);
    expect(out.output).toMatch(/^src is a folder, not a file; what is in it \(as list_dir gives it\):\nsrc \(1 entries\):/);
    expect(out.output).toContain("helpers.js");
  });

  it("an empty path is the project root for list_dir, glob and grep (Kimi sent `path: \"\"` twice)", async () => {
    const list = (await listDirTool.run({ path: "" }, ctx)) as { ok: boolean; output: string };
    expect(list.ok).toBe(true);
    expect(list.output).toContain("src/");
    const g = (await globTool.run({ pattern: "**/*.js", path: "" }, ctx)) as { ok: boolean; output: string };
    expect(g.ok).toBe(true);
    expect(g.output).toContain("helpers.js");
    const r = (await grepTool.run({ pattern: "formatDuration", path: "" }, ctx)) as { ok: boolean; output: string };
    expect(r.ok).toBe(true);
    expect(listDirTool.input.safeParse({ path: "" }).success).toBe(true);
  });

  it("a path outside the project is still refused by Guard 1", async () => {
    const out = (await readFileTool.run({ path: join(root, "..", "elsewhere.txt") }, ctx)) as { ok: boolean; refusedGuard?: string };
    expect(out.ok).toBe(false);
    expect(out.refusedGuard).toBe("confinement");
  });
});
