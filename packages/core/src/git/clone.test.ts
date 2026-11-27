import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cloneInto } from "./clone.js";

const root = mkdtempSync(join(tmpdir(), "cairn-clone-"));
const git = (args: string[], cwd: string): string => execFileSync("git", ["-c", "user.name=Cairn Test", "-c", "user.email=test@example.invalid", ...args], { cwd, encoding: "utf8", windowsHide: true });

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("cloning a repository into a new project folder", () => {
  const work = join(root, "work");
  const bare = join(root, "site.git");
  mkdirSync(work);
  git(["init", "-q", "-b", "main"], work);
  writeFileSync(join(work, "README.md"), "# Fake site\n");
  git(["add", "."], work);
  git(["commit", "-q", "-m", "first"], work);
  git(["clone", "-q", "--bare", work, bare], root);

  it("clones into parent/name, keeps the token header out of .git/config, and refuses a non-empty folder", async () => {
    const parent = join(root, "projects");
    mkdirSync(parent);
    const header = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic PLACEHOLDER-not-a-token" };
    const path = await cloneInto({ url: bare, parent, name: "site", env: header });
    expect(path).toBe(join(parent, "site"));
    expect(readFileSync(join(path, "README.md"), "utf8")).toContain("Fake site");
    const config = readFileSync(join(path, ".git", "config"), "utf8");
    expect(config).not.toContain("PLACEHOLDER");
    expect(config).not.toContain("extraheader");
    await expect(cloneInto({ url: bare, parent, name: "site", env: {} })).rejects.toThrow(/not empty/);
    await expect(cloneInto({ url: bare, parent, name: "..", env: {} })).rejects.toThrow(/name/);
    expect(existsSync(join(parent, "missing"))).toBe(false);
  });
});
