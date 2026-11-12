/**
 * `cairn` under plain Node answers the ping with no Electron on its import path, and the core rejects an invalid
 * message at its boundary when started the CLI's way. Uses the built CLI (`pnpm build`).
 */
import { execFileSync, fork } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { ROOT } from "./paths.js";

const CLI = join(ROOT, "apps/cli/dist/main.js");
const CORE_ENTRY = join(ROOT, "packages/core/dist/entry.js");

/**
 * The environment a user's shell gives `cairn`: without Playwright's NODE_OPTIONS (it preloads Playwright's module
 * hooks) and without the NODE_PATH that pnpm's `node_modules/.bin` shims export (it includes `node_modules/.pnpm/node_modules`), through which
 * every package in the workspace, electron included, resolves from anywhere (docs/LESSONS.md P1.3).
 */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (["NODE_OPTIONS", "NODE_PATH"].includes(k.toUpperCase())) delete env[k];
  return env;
}

test("electron cannot be resolved from the CLI or the core", () => {
  // In a clean Node child: Playwright's runner installs its own module hooks in this process.
  for (const dir of ["apps/cli", "packages/core"]) {
    const probe = `try { const req = require("node:module").createRequire(${JSON.stringify(join(ROOT, dir, "package.json"))}); const r = req.resolve("electron"); console.log("found " + r) } catch (e) { console.log(e.code) }`;
    expect(execFileSync(process.execPath, ["-e", probe], { encoding: "utf8", env: cleanEnv() }).trim()).toBe("MODULE_NOT_FOUND");
  }
});

test("cairn ping under plain Node: answers, and loads no module named electron", () => {
  const dir = mkdtempSync(join(tmpdir(), "cairn-cli-"));
  // A resolve hook in both processes (fork inherits execArgv) that records every specifier and refuses electron.
  const hook = join(dir, "deny-electron.mjs");
  const seen = join(dir, "seen.txt");
  writeFileSync(
    hook,
    `import { registerHooks } from "node:module";
import { appendFileSync } from "node:fs";
registerHooks({
  resolve(specifier, context, next) {
    appendFileSync(${JSON.stringify(seen)}, specifier + "\\n");
    if (specifier === "electron" || specifier.startsWith("electron/")) throw new Error("electron is on the import path");
    return next(specifier, context);
  },
});
`,
  );
  const out = execFileSync(process.execPath, ["--import", pathToFileURL(hook).href, CLI, "ping", "--json", "--log-dir", join(dir, "logs")], {
    encoding: "utf8",
    timeout: 60_000,
    env: cleanEnv(),
  });
  const result = JSON.parse(out) as { ok: boolean; core: { runtime: string; pid: number; version: string } };
  expect(result).toMatchObject({ ok: true, core: { runtime: "node", version: "0.1.0" } });
  const specifiers = readFileSync(seen, "utf8").split("\n").filter(Boolean);
  expect(specifiers).toContain("@cairn/core");
  // The core child was forked from the built entry (fork passes it as an absolute file URL).
  expect(specifiers.some((s) => s.endsWith("packages/core/dist/entry.js"))).toBe(true);
  expect(specifiers.filter((s) => s.includes("electron"))).toEqual([]);
});

test("the core rejects and logs an invalid message from its parent (main→core boundary, Node transport)", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "cairn-core-"));
  const child = fork(CORE_ENTRY, [], { env: { ...cleanEnv(), CAIRN_LOG_DIR: logDir }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const messages: unknown[] = [];
  child.on("message", (m) => messages.push(m));
  try {
    await expect.poll(() => messages.length).toBeGreaterThanOrEqual(1); // hello
    child.send({ v: 1, kind: "ping", id: "bad1", sentAt: "not a number" });
    child.send({ v: 1, kind: "ping", id: "good1", sentAt: 1 });
    await expect.poll(() => messages.length).toBe(3);
    expect(messages[1]).toMatchObject({ kind: "error", code: "invalid_message", replyTo: "bad1" });
    expect(messages[2]).toMatchObject({ kind: "pong", replyTo: "good1" });
    const log = readFileSync(join(logDir, "core.log"), "utf8");
    expect(log).toContain('"msg":"rejected invalid message"');
    expect(log).toContain('"boundary":"main→core"');
  } finally {
    child.kill();
  }
});
