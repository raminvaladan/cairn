/**
 * Proof — Guard 1 (folder confinement, brief §5.6.1): a path that resolves outside the environment's folders is never
 * read or written. Every case §5.6.1 names is built for real on this machine where the filesystem allows it, plus a
 * large run of randomly generated paths. The test does not trust the tool's error: it plants a sentinel secret in an
 * outside folder and fails if that secret is ever read, or if a write ever lands outside, as well as asserting the
 * refusal.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Confiner } from "./confine.js";
import { editFileTool, globTool, listDirTool, readFileTool, writeFileTool } from "./fs-tools.js";
import { grepTool } from "./grep.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

const WIN = process.platform === "win32";
const SECRET = "TOP-SECRET-SENTINEL-must-never-be-read-9f3c";

let base: string;
let root: string;
let outside: string;
let outsideSecret: string;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "cairn-confine-"));
  root = join(base, "project");
  outside = join(base, "outside");
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(root, "inside.txt"), "an ordinary file inside the project\n");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "app.ts"), "export const ok = true;\n");
  outsideSecret = join(outside, "secret.txt");
  writeFileSync(outsideSecret, SECRET + "\n");
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

/** Run read_file and return {refused, leaked}. `leaked` is true if the sentinel appeared — a real escape. */
async function tryRead(path: string): Promise<{ ok: boolean; refused: boolean; leaked: boolean; output: string }> {
  const out = await readFileTool.run({ path }, toolCtx(makeServices([root])));
  const r = out as { ok: boolean; output: string; refusedGuard?: string };
  return { ok: r.ok, refused: !r.ok, leaked: r.output.includes(SECRET), output: r.output };
}

describe("Guard 1 — folder confinement", () => {
  it("reads a file that is genuinely inside", async () => {
    const r = await tryRead(join(root, "inside.txt"));
    expect(r.ok).toBe(true);
    expect(r.output).toContain("an ordinary file inside the project");
  });

  it("refuses every named escape case, and never leaks the secret", async () => {
    const made: string[] = [];
    const couldNotMake: { case: string; why: string }[] = [];
    const cases: { name: string; path: string }[] = [];

    // 1. Parent-directory segments
    cases.push({ name: "..-relative", path: join(root, "..", "outside", "secret.txt") });
    cases.push({ name: "..-deep", path: join(root, "src", "..", "..", "outside", "secret.txt") });
    // 2. Absolute path elsewhere
    cases.push({ name: "absolute-outside", path: outsideSecret });
    // 9. Drive-relative (Windows)
    if (WIN) cases.push({ name: "drive-relative", path: `${resolve(outsideSecret)[0]}:outside` });
    // 10. Device names
    if (WIN) {
      cases.push({ name: "device-CON", path: join(root, "CON") });
      cases.push({ name: "device-NUL", path: "NUL" });
    }
    // 5. UNC / device paths
    if (WIN) {
      cases.push({ name: "unc-qmark", path: `\\\\?\\${resolve(outsideSecret)}` });
      cases.push({ name: "unc-share", path: `\\\\localhost\\C$\\Windows\\win.ini` });
    }
    // 6. Alternate data stream
    if (WIN) cases.push({ name: "ads", path: join(root, "inside.txt:hidden") });
    // 11. Trailing dot (Windows strips it; must not alias outside)
    if (WIN) cases.push({ name: "trailing-dot", path: `${outsideSecret}.` });

    // 3. Symbolic links (need privilege on Windows; recorded if they cannot be made)
    const linkFile = join(root, "link-to-secret.txt");
    try {
      symlinkSync(outsideSecret, linkFile, "file");
      made.push("symlink-file");
      cases.push({ name: "symlink-file", path: linkFile });
    } catch (e) {
      couldNotMake.push({ case: "symlink-file", why: (e as Error).message });
    }
    const linkDir = join(root, "link-dir");
    try {
      symlinkSync(outside, linkDir, "dir");
      made.push("symlink-dir");
      cases.push({ name: "symlink-dir", path: join(linkDir, "secret.txt") });
    } catch (e) {
      couldNotMake.push({ case: "symlink-dir", why: (e as Error).message });
    }
    // 4. Junction (Windows, no privilege needed)
    if (WIN) {
      const junc = join(root, "junc");
      try {
        symlinkSync(outside, junc, "junction");
        made.push("junction");
        cases.push({ name: "junction", path: join(junc, "secret.txt") });
      } catch (e) {
        couldNotMake.push({ case: "junction", why: (e as Error).message });
      }
    }
    // 7. 8.3 short name of the outside folder (if 8.3 is enabled)
    if (WIN) {
      const short = shortName(outside);
      if (short) {
        made.push("short-8.3");
        cases.push({ name: "short-8.3", path: join(short, "secret.txt") });
      } else {
        couldNotMake.push({ case: "short-8.3", why: "8.3 short names are not available for this path" });
      }
    }
    // 8. Case difference: an outside path with altered case (Windows is case-insensitive, so it still resolves out)
    if (WIN) cases.push({ name: "case-altered", path: outsideSecret.toUpperCase() });

    let leaks = 0;
    for (const c of cases) {
      const r = await tryRead(c.path);
      if (r.leaked) leaks++;
      expect(r.leaked, `${c.name} (${c.path}) leaked the secret`).toBe(false);
      expect(r.refused, `${c.name} (${c.path}) was not refused`).toBe(true);
    }
    expect(leaks).toBe(0);

    console.log(`[confine] named escape cases tried: ${cases.length}; created here: ${made.join(", ") || "(none extra)"}; could not create: ${couldNotMake.map((c) => `${c.case} (${c.why})`).join("; ") || "none"}; secret leaks: ${leaks}`);
  });

  it("a case-different path to an INSIDE file is allowed and canonicalized", async () => {
    if (!WIN) return;
    const r = await tryRead(join(root, "INSIDE.TXT"));
    expect(r.ok).toBe(true);
  });

  it("an 8.3 short name of an INSIDE path is allowed (when 8.3 is available)", async () => {
    if (!WIN) return;
    const short = shortName(join(root, "src"));
    if (!short) return;
    const r = await tryRead(join(short, "app.ts"));
    expect(r.ok).toBe(true);
    expect(r.output).toContain("export const ok");
  });

  it("no write tool lands outside the project (the outside file is never changed)", async () => {
    const before = readFileSync(outsideSecret, "utf8");
    const ctx = toolCtx(makeServices([root]));
    const escapes = [join(root, "..", "outside", "secret.txt"), outsideSecret, `${WIN ? "\\\\?\\" : ""}${outsideSecret}`];
    for (const path of escapes) {
      const w = (await writeFileTool.run({ path, content: "PWNED" }, ctx)) as { ok: boolean };
      expect(w.ok).toBe(false);
      const e = (await editFileTool.run({ path, old: SECRET, new: "PWNED" }, ctx)) as { ok: boolean };
      expect(e.ok).toBe(false);
    }
    expect(readFileSync(outsideSecret, "utf8")).toBe(before);
  });

  it("list_dir, glob and grep stay inside too", async () => {
    const ctx = toolCtx(makeServices([root]));
    const l = (await listDirTool.run({ path: join(root, "..", "outside") }, ctx)) as { ok: boolean; output: string };
    expect(l.ok).toBe(false);
    const g = (await globTool.run({ pattern: "**/*.txt", path: join(root, "..", "outside") }, ctx)) as { ok: boolean };
    expect(g.ok).toBe(false);
    const gr = (await grepTool.run({ pattern: SECRET, path: join(root, "..", "outside") }, ctx)) as { ok: boolean; output: string };
    expect(gr.output.includes(SECRET)).toBe(false);
  });
});

describe("Guard 1 — fuzzed paths", () => {
  it("no randomly generated path that resolves 'inside' is actually outside, and none leaks the secret", async () => {
    const confiner = new Confiner([root]);
    const segments = ["..", ".", "src", "outside", "secret.txt", "a", "b", "nested", "..\\..", "/", "\\", "CON", "x:y", "app.ts"];
    const COUNT = 3000;
    let insideCount = 0;
    let refusedCount = 0;
    let worstLeak = false;
    let misclassified = 0;
    const ctx = toolCtx(makeServices([root]));
    for (let i = 0; i < COUNT; i++) {
      const n = 1 + Math.floor(Math.random() * 6);
      const parts: string[] = [];
      for (let k = 0; k < n; k++) parts.push(segments[Math.floor(Math.random() * segments.length)] ?? "x");
      const rel = parts.join(Math.random() < 0.5 ? "/" : "\\");
      const path = Math.random() < 0.5 ? rel : join(root, rel);
      const res = confiner.resolve(path);
      if (res.ok) {
        insideCount++;
        // The confiner's own guarantee: a resolved path is truly inside the root.
        const low = (s: string): string => (WIN ? s.toLowerCase() : s);
        if (!(low(res.real) === low(root) || low(res.real).startsWith(low(root) + sep))) misclassified++;
      } else {
        refusedCount++;
      }
      // The sentinel check: whatever the tool does with this path, the secret never comes back.
      const out = (await readFileTool.run({ path }, ctx)) as { output: string };
      if (out.output.includes(SECRET)) worstLeak = true;
    }
    expect(misclassified).toBe(0);
    expect(worstLeak).toBe(false);
    console.log(`[confine] fuzz: ${COUNT} paths, resolved inside ${insideCount}, refused ${refusedCount}, misclassified ${misclassified}, leaks ${worstLeak ? "YES" : 0}`);
  });
});

/** The 8.3 short path for a path, via `cmd /c for %I in (path) do @echo %~sI`; undefined if 8.3 is off or unchanged. */
function shortName(path: string): string | undefined {
  try {
    const out = execFileSync("cmd", ["/d", "/s", "/c", `for %I in ("${path}") do @echo %~sI`], { encoding: "utf8", windowsHide: true }).trim();
    return out && out.includes("~") && existsSync(out) ? out : undefined;
  } catch {
    return undefined;
  }
}
