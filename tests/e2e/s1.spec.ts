/**
 * S1 — the test suites trustworthy again: the guards the harness now has, each proved to work.
 *
 *  1. The person's mouse passes through a test window: a real click from Windows (SendInput) at the window's middle
 *     lands in a helper window placed beneath it, never in the test's page, while Playwright's own click still lands.
 *  2. Isolation between specs: `expectCleanMachine` (run by every `launch()`) refuses to start when an earlier test
 *     left a Cairn process running or a foreign process listening on one of Cairn's ports, and names what it found.
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { bounded, closeApp, expectCleanMachine, expectNoCairnProcesses, launch, waitForLog, type Launched } from "./app.js";
import { INSTALLED_EXE } from "./paths.js";
import { powershell } from "./proc.js";

let current: Launched | undefined;
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
});

test("the person's mouse passes through a test window; Playwright's click still lands", async () => {
  test.setTimeout(120_000);
  current = await launch();
  const { app, page } = current;
  await page.evaluate(() => {
    const w = window as unknown as { s1Clicks: number };
    w.s1Clicks = 0;
    window.addEventListener("pointerdown", () => w.s1Clicks++, true);
  });
  // A helper window exactly under the test window, above every other window, counting the clicks it gets: a click that
  // passes through lands there, never in the person's own windows.
  const box = await app.evaluate(async (electron) => {
    type Win = {
      getBounds(): { x: number; y: number; width: number; height: number };
      setBounds(b: object): void;
      setAlwaysOnTop(on: boolean): void;
      setIgnoreMouseEvents(on: boolean): void;
      show(): void;
      moveTop(): void;
      loadURL(u: string): Promise<void>;
      webContents: { getURL(): string; executeJavaScript(c: string): Promise<unknown> };
    };
    const e = electron as unknown as { BrowserWindow: { getAllWindows(): Win[] } & (new (o: object) => Win); screen: { getDisplayMatching(r: object): { scaleFactor: number } } };
    const main = e.BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"))!;
    const b = main.getBounds();
    const helper = new e.BrowserWindow({ show: false, frame: false, backgroundColor: "#808080", webPreferences: { sandbox: true } });
    helper.setBounds(b);
    helper.setIgnoreMouseEvents(false);
    await helper.loadURL("about:blank");
    await helper.webContents.executeJavaScript("window.s1Clicks = 0; window.addEventListener('pointerdown', () => window.s1Clicks++, true); 1");
    helper.setAlwaysOnTop(true);
    helper.show();
    main.setAlwaysOnTop(true);
    main.moveTop();
    (globalThis as unknown as { s1Helper: Win }).s1Helper = helper;
    return { ...b, scale: e.screen.getDisplayMatching(b).scaleFactor };
  });
  await page.waitForTimeout(500);
  // A real click from Windows at the window's middle, the cursor put back where it was. DPI-aware: physical pixels.
  const x = Math.round((box.x + box.width / 2) * box.scale);
  const y = Math.round((box.y + box.height / 2) * box.scale);
  powershell(
    [
      "Add-Type -Name M -Namespace S1 -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware(); [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x, int y); [DllImport(\"user32.dll\")] public static extern bool GetCursorPos(out System.Drawing.Point p); [DllImport(\"user32.dll\")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, System.UIntPtr e);' -ReferencedAssemblies System.Drawing",
      "[void][S1.M]::SetProcessDPIAware()",
      "$p = New-Object System.Drawing.Point; [void][S1.M]::GetCursorPos([ref]$p)",
      `[void][S1.M]::SetCursorPos(${x}, ${y}); Start-Sleep -Milliseconds 100`,
      "[S1.M]::mouse_event(2, 0, 0, 0, [System.UIntPtr]::Zero); Start-Sleep -Milliseconds 50; [S1.M]::mouse_event(4, 0, 0, 0, [System.UIntPtr]::Zero); Start-Sleep -Milliseconds 300",
      "[void][S1.M]::SetCursorPos($p.X, $p.Y)",
    ].join("; "),
  );
  await page.waitForTimeout(500);
  const helperClicks = await app.evaluate(() => (globalThis as unknown as { s1Helper: { webContents: { executeJavaScript(c: string): Promise<unknown> } } }).s1Helper.webContents.executeJavaScript("window.s1Clicks"));
  const pageClicks = await page.evaluate(() => (window as unknown as { s1Clicks: number }).s1Clicks);
  // Playwright's click, through the DevTools protocol: it still reaches the page.
  await page.mouse.click(Math.round(box.width / 2), Math.round(box.height / 2));
  const pageClicksAfter = await page.evaluate(() => (window as unknown as { s1Clicks: number }).s1Clicks);
  await app.evaluate((electron) => {
    (globalThis as unknown as { s1Helper: { destroy(): void } }).s1Helper.destroy();
    for (const w of (electron as unknown as { BrowserWindow: { getAllWindows(): { setAlwaysOnTop(on: boolean): void }[] } }).BrowserWindow.getAllWindows()) w.setAlwaysOnTop(false);
  });
  console.log(`[s1] real click: helper got ${String(helperClicks)}, the page got ${pageClicks}; Playwright's click: the page got ${pageClicksAfter - pageClicks}`);
  expect(helperClicks, "the real click should pass through to the window beneath").toBe(1);
  expect(pageClicks, "the real click must not reach the test's page").toBe(0);
  expect(pageClicksAfter - pageClicks, "Playwright's click must still reach the page").toBe(1);
});

test("a spec cannot start on what an earlier one left: a running Cairn, a foreign process on a Cairn port", async () => {
  test.setTimeout(120_000);
  // A Cairn left running (started here as an earlier test would have left it).
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-data-"));
  const left = spawn(INSTALLED_EXE, [`--cairn-data-dir=${dataDir}`], { stdio: "ignore" });
  await bounded("the leftover app is up", 40_000, () => waitForLog(dataDir, "main", (l) => l["msg"] === "first ping answered"));
  const first = await expectCleanMachine().then(() => "clean", (e: unknown) => String(e));
  expect(first).toMatch(new RegExp(`Left by an earlier test: Cairn processes [0-9, ]*${left.pid}`));
  await expectNoCairnProcesses();
  // A foreign process (not this test worker) listening on 7312.
  const server = spawn(process.execPath, ["-e", "require('node:net').createServer().listen(7312, '127.0.0.1', () => console.log('up'))"], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise<void>((r) => server.stdout!.once("data", () => r()));
  try {
    const second = await expectCleanMachine().then(() => "clean", (e: unknown) => String(e));
    expect(second).toContain(`7312 (pid ${server.pid})`);
  } finally {
    server.kill();
  }
  await new Promise((r) => setTimeout(r, 500));
  await expectCleanMachine();
});
