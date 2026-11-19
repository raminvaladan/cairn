/**
 * SP1 item 21.6: the state fingerprint on a real temporary git repository: the same state gives the same hash, a
 * change of a kept file's content, an ignored file, an install or an ignored folder's entry gives another; a file
 * written back with the same bytes is the same state; no git means doubt.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { stateFingerprint, type ContentCache } from "./fingerprint.js";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-sp1-fp-"));
  roots.push(dir);
  spawnSync("git", ["init", "-q", dir], { windowsHide: true });
  writeFileSync(join(dir, ".gitignore"), "node_modules/\ndist/\n.env\n");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, ".env"), "MODE=fake\n");
  mkdirSync(join(dir, "node_modules", ".pnpm"), { recursive: true });
  writeFileSync(join(dir, "node_modules", ".modules.yaml"), "a: 1\n");
  mkdirSync(join(dir, "dist"));
  writeFileSync(join(dir, "dist", "a.js"), "export const a = 1;\n");
  return dir;
}

const fp = async (dir: string, cache?: ContentCache, command = "npm run test", env: Record<string, string> = { CI: "1" }) => {
  const f = await stateFingerprint(dir, { command, env, ...(cache ? { cache } : {}) });
  if (!("fp" in f)) throw new Error(f.doubt);
  return f.fp;
};

describe("the project's state fingerprint", () => {
  it("is the same for the same state, and changes with each thing a check can depend on", async () => {
    const dir = repo();
    const cache: ContentCache = new Map();
    const base = await fp(dir, cache);
    expect(await fp(dir, cache)).toBe(base);
    // The same bytes written back (a change undone): the same state, though the file's time moved.
    await new Promise((r) => setTimeout(r, 30));
    writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
    expect(await fp(dir, cache)).toBe(base);
    // A kept file's content.
    writeFileSync(join(dir, "src", "a.ts"), "export const a = 2;\n");
    const changed = await fp(dir, cache);
    expect(changed).not.toBe(base);
    writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
    expect(await fp(dir, cache)).toBe(base);
    // A new untracked file the project keeps.
    writeFileSync(join(dir, "src", "b.ts"), "export const b = 1;\n");
    expect(await fp(dir, cache)).not.toBe(base);
    rmSync(join(dir, "src", "b.ts"));
    expect(await fp(dir, cache)).toBe(base);
    // An ignored file (.env), by size and time.
    writeFileSync(join(dir, ".env"), "MODE=other\n");
    const env2 = await fp(dir, cache);
    expect(env2).not.toBe(base);
    // An install (node_modules' marker), an ignored folder's entry (dist).
    writeFileSync(join(dir, "node_modules", ".modules.yaml"), "a: 2\n");
    const installed = await fp(dir, cache);
    expect(installed).not.toBe(env2);
    writeFileSync(join(dir, "dist", "b.js"), "x\n");
    expect(await fp(dir, cache)).not.toBe(installed);
  });

  it("covers the command and its environment", async () => {
    const dir = repo();
    const base = await fp(dir);
    expect(await fp(dir, undefined, "npm run lint")).not.toBe(base);
    expect(await fp(dir, undefined, "npm run test", { CI: "1", API_URL: "http://a" })).not.toBe(base);
  });

  it("says doubt when the folder is not a git repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-sp1-fp-nogit-"));
    roots.push(dir);
    writeFileSync(join(dir, "a.txt"), "a");
    const f = await stateFingerprint(dir, { command: "npm test" });
    expect(f).toEqual({ doubt: expect.stringContaining("not a git repository") });
  });
});
