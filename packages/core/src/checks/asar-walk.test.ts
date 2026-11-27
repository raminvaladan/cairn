/**
 * P19: Electron's patched `fs` treats a `*.asar` file as a folder and keeps the archive open once read, which locks it
 * on Windows. A project walk must never read, or stat, inside an `.asar` entry. Plain Node does not know archives, so
 * one is simulated here as a folder named `app.asar`.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { walkProject } from "../knowing/walk.js";
import { stateFingerprint } from "./fingerprint.js";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-p19-asar-"));
  roots.push(dir);
  spawnSync("git", ["init", "-q", dir], { windowsHide: true });
  writeFileSync(join(dir, ".gitignore"), "release/\n");
  writeFileSync(join(dir, "a.txt"), "kept\n");
  spawnSync("git", ["-C", dir, "add", "a.txt", ".gitignore"], { windowsHide: true });
  spawnSync("git", ["-C", dir, "-c", "user.name=cairn-test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "init"], { windowsHide: true });
  mkdirSync(join(dir, "release", "res", "app.asar"), { recursive: true });
  writeFileSync(join(dir, "release", "res", "app.asar", "inner.txt"), "first\n");
  return dir;
}

describe("walks of a project and .asar archives", () => {
  it("a project walk never reads inside an .asar archive", async () => {
    const dir = repo();
    const before = await stateFingerprint(dir, { command: "check" });
    if (!("fp" in before)) throw new Error(before.doubt);

    // Change the inside of the archive: its content and its size.
    writeFileSync(join(dir, "release", "res", "app.asar", "inner.txt"), "a much longer second content\n");
    const after = await stateFingerprint(dir, { command: "check" });
    if (!("fp" in after)) throw new Error(after.doubt);
    expect(after.fp).toBe(before.fp);

    // The knowing walker lists no path inside an archive.
    const walk = await walkProject(dir);
    expect(walk.files.map((f) => f.rel).filter((rel) => rel.includes("app.asar/"))).toEqual([]);
  });
});
