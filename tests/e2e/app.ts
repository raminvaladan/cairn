import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron, expect, type ElectronApplication, type Page } from "@playwright/test";
import { INSTALLED_EXE } from "./paths.js";

export interface Launched {
  app: ElectronApplication;
  page: Page;
  dataDir: string;
  launchedAt: number;
}

/** Launches the installed, packaged Cairn with its own data folder and waits for the screen to show a ping. */
export async function launch(extraArgs: string[] = []): Promise<Launched> {
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-data-"));
  const launchedAt = Date.now();
  const app = await _electron.launch({ executablePath: INSTALLED_EXE, args: [`--cairn-data-dir=${dataDir}`, ...extraArgs] });
  const page = await app.firstWindow();
  await expect(page.getByTestId("ping-result")).toHaveAttribute("data-ok", "true");
  return { app, page, dataDir, launchedAt };
}

export function logLines(dataDir: string, name: "main" | "core"): Record<string, unknown>[] {
  const file = join(dataDir, "logs", `${name}.log`);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

export function logText(dataDir: string): string {
  return ["main", "core"].map((n) => {
    const f = join(dataDir, "logs", `${n}.log`);
    return existsSync(f) ? readFileSync(f, "utf8") : "";
  }).join("\n");
}

/** Waits until a log line matching `test` appears. */
export async function waitForLog(dataDir: string, name: "main" | "core", test: (l: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  let found: Record<string, unknown> | undefined;
  await expect.poll(() => (found = logLines(dataDir, name).find(test)) !== undefined, { timeout: 20_000 }).toBe(true);
  if (!found) throw new Error("unreachable");
  return found;
}

export async function corePid(page: Page): Promise<number> {
  const pid = await page.getByTestId("ping-result").getAttribute("data-pid");
  return Number(pid);
}

/** Runs `js` in the window through main. Works when Playwright's own page object is stuck (crashed, mid-navigation). */
export async function inWindow<T>(app: ElectronApplication, js: string): Promise<T> {
  return (await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript(code), js)) as T;
}

export async function windowUrl(app: ElectronApplication): Promise<string | undefined> {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getURL());
}

/** Closes the app; if it has not closed within 15 s, kills its process tree. */
export async function closeApp(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid;
  const closed = await Promise.race([
    app.close().then(
      () => true,
      () => false,
    ),
    new Promise<boolean>((r) => setTimeout(() => r(false), 15_000)),
  ]);
  if (!closed && pid) {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // already gone
    }
  }
}
