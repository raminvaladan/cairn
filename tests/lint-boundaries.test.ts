// Proves the import boundaries of brief §3.1 that eslint.config.js enforces.
// Each case lints a short source text as if it lived at a real path in the workspace; no file is written.
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: root });

async function restrictedImports(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${root}${filePath}` });
  if (!result) throw new Error(`ESLint returned no result for ${filePath}`);
  const fatal = result.messages.filter((m) => m.fatal);
  if (fatal.length > 0) throw new Error(`Parse error in ${filePath}: ${fatal[0]?.message}`);
  const BOUNDARY_RULES = new Set(["no-restricted-imports", "cairn/no-restricted-dynamic-import"]);
  return result.messages.filter((m) => m.ruleId !== null && BOUNDARY_RULES.has(m.ruleId)).map((m) => m.message);
}

const PACKAGE_DIRS = ["protocol", "logging", "db", "providers", "tools", "core"];

describe("rule 1: nothing under packages/ imports Electron", () => {
  for (const dir of PACKAGE_DIRS) {
    it.each([
      `import { app } from "electron";`,
      `import { ipcMain } from "electron/main";`,
      `import { notarize } from "@electron/notarize";`,
      `export { app } from "electron";`,
    ])(`packages/${dir} refuses %s`, async (code) => {
      const messages = await restrictedImports(`packages/${dir}/src/index.ts`, code);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("may import Electron");
    });
  }

  it("packages/core may use Node built-ins", async () => {
    expect(await restrictedImports("packages/core/src/index.ts", `import { readFile } from "node:fs/promises";`)).toEqual([]);
  });

  it("apps/desktop main may import Electron", async () => {
    expect(await restrictedImports("apps/desktop/src/main/index.ts", `import { app } from "electron";`)).toEqual([]);
  });
});

describe("rule 2: the renderer imports neither Node nor packages/core", () => {
  const renderer = "apps/desktop/src/renderer/App.tsx";

  it.each([
    `import { readFileSync } from "node:fs";`,
    `import { readFileSync } from "fs";`,
    `import { join } from "path";`,
    `import { promises } from "fs/promises";`,
    `import { spawn } from "node:child_process";`,
  ])("refuses the Node built-in in %s", async (code) => {
    const messages = await restrictedImports(renderer, code);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("may not import Node built-ins");
  });

  it.each([
    `import { runTurn } from "@cairn/core";`,
    `import { runTurn } from "@cairn/core/loop";`,
    `import { runTurn } from "../../../../packages/core/src/index";`,
  ])("refuses core in %s", async (code) => {
    const messages = await restrictedImports(renderer, code);
    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(messages[0]).toContain("may not import packages/core");
  });

  it("may import the protocol package", async () => {
    expect(await restrictedImports(renderer, `import type { Event } from "@cairn/protocol";`)).toEqual([]);
  });
});

describe("the rest of the §3.1 table", () => {
  it("packages/protocol refuses Node built-ins (the renderer loads it)", async () => {
    const messages = await restrictedImports("packages/protocol/src/index.ts", `import { join } from "node:path";`);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("packages/protocol holds schemas only");
  });

  it.each([
    ["packages/protocol/src/index.ts", `import { x } from "@cairn/db";`],
    ["packages/db/src/index.ts", `import { x } from "@cairn/core";`],
    ["packages/providers/src/index.ts", `import { x } from "@cairn/tools";`],
    ["packages/tools/src/index.ts", `import { x } from "@cairn/providers";`],
    ["apps/cli/src/index.ts", `import { x } from "@cairn/db";`],
    ["apps/desktop/src/main/index.ts", `import { x } from "@cairn/core";`],
    ["services/gateway/src/index.ts", `import { x } from "@cairn/core";`],
    // P1: logging is Node-side and imports no workspace package; the renderer may not import it.
    ["packages/logging/src/index.ts", `import { x } from "@cairn/protocol";`],
    ["apps/desktop/src/renderer/src/App.tsx", `import { createLogger } from "@cairn/logging";`],
    ["apps/cli/src/cli.ts", `import { x } from "@cairn/protocol";`],
  ])("%s refuses %s", async (file, code) => {
    const messages = await restrictedImports(file, code);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("may import only");
  });

  it.each([
    ["packages/db/src/index.ts", `import { x } from "@cairn/protocol";`],
    ["packages/core/src/index.ts", `import { x } from "@cairn/tools";`],
    ["apps/cli/src/index.ts", `import { x } from "@cairn/core";`],
    ["services/gateway/src/index.ts", `import { x } from "@cairn/protocol";`],
    ["packages/core/src/index.ts", `import { createLogger } from "@cairn/logging";`],
    ["apps/desktop/src/main/index.ts", `import { createLogger } from "@cairn/logging";`],
  ])("%s allows %s", async (file, code) => {
    expect(await restrictedImports(file, code)).toEqual([]);
  });
});

describe("import() and require() cannot step around the boundaries", () => {
  it.each([
    ["packages/core/src/index.ts", `export async function f() { return import("electron"); }`, "may import Electron"],
    ["packages/tools/src/index.cjs", `const { app } = require("electron");\nmodule.exports = app;`, "may import Electron"],
    ["apps/desktop/src/renderer/App.tsx", `export const f = () => import("node:fs");`, "may not import Node built-ins"],
    ["apps/desktop/src/renderer/App.tsx", `export const f = () => import("@cairn/core");`, "may not import packages/core"],
  ])("%s refuses %s", async (file, code, expected) => {
    const messages = await restrictedImports(file, code);
    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(messages[0]).toContain(expected);
  });

  it("allows a dynamic import that crosses no boundary", async () => {
    expect(await restrictedImports("packages/core/src/index.ts", `export const f = () => import("node:fs");`)).toEqual([]);
  });
});
