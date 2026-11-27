/**
 * P1 proofs against the installed, packaged app (brief §12 P1).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { bounded, closeApp, corePid, expectNoCairnProcesses, inWindow, launch, logLines, logText, waitForLog, windowUrl, type Launched } from "./app.js";
import { recordMetric } from "./metrics.js";

let current: Launched | undefined;
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
});

test("the installed app launches and the ping round-trips renderer → main → core → back", async () => {
  current = await launch();
  const { page, app } = current;
  await expect(page.getByRole("heading", { name: "Cairn Code", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Welcome to Cairn Code", exact: true })).toBeVisible();
  await expect(page.getByTestId("core-state")).toHaveAttribute("data-state", "ready");

  const result = await page.evaluate(() => window.cairn.ping());
  expect(result).toMatchObject({ v: 1, ok: true, core: { version: "0.1.0", runtime: "electron" } });
  if (!result.ok) throw new Error("ping failed");
  // The core is a separate process: not main, not the renderer.
  const mainPid = await app.evaluate(() => process.pid);
  expect(result.core.pid).not.toBe(mainPid);
  const rendererPid = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId());
  expect(result.core.pid).not.toBe(rendererPid);

  // The P1 screen in both themes, for a person to look at (test-results/p1-screen-*.png).
  for (const theme of ["light", "dark"] as const) {
    await app.evaluate(({ nativeTheme }, t) => {
      nativeTheme.themeSource = t;
    }, theme);
    // Playwright emulates prefers-color-scheme: light by default, which wins over the OS theme; set it explicitly.
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
    // Electron's own capture: in one run Playwright's page.screenshot never returned on this window (not isolated).
    await page.waitForTimeout(300);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]?.webContents.capturePage())?.toPNG().toString("base64"));
    if (!png) throw new Error("no capture");
    mkdirSync("test-results", { recursive: true });
    writeFileSync(`test-results/p1-screen-${theme}.png`, Buffer.from(png, "base64"));
  }

  const usable = await waitForLog(current.dataDir, "main", (l) => l["msg"] === "first ping answered");
  recordMetric("firstLaunchUsableMs", (usable["data"] as { sinceProcessStartMs: number }).sinceProcessStartMs);
});

test("killing the core leaves the window alive; the core restarts and the ping works again", async () => {
  current = await launch();
  const { page, app } = current;
  const before = await corePid(page);
  const windowsBefore = await app.windowCount();

  execFileSync("taskkill", ["/PID", String(before), "/F"], { stdio: "ignore" });

  await expect(page.getByTestId("core-restarts")).toHaveText("1");
  await expect(page.getByTestId("core-state")).toHaveAttribute("data-state", "ready");
  // Wait for the ping of the new process, not a state that was already true before the kill: the page's last ping
  // answered by the old process can still be on screen for ~80 ms after the status turns ready (P11 follow-up).
  await expect(page.getByTestId("ping-result")).toHaveAttribute("data-pid", /^\d+$/);
  await expect.poll(() => corePid(page)).not.toBe(before);
  await expect(page.getByTestId("ping-result")).toHaveAttribute("data-ok", "true");
  const after = await corePid(page);
  expect(after).not.toBe(before);
  // The old process is gone, and the pid the page pinged is the one main reports as the running core.
  expect(execFileSync("tasklist", ["/FI", `PID eq ${before}`, "/NH"], { encoding: "utf8" }).includes(String(before))).toBe(false);
  await expect(page.getByTestId("core-state")).toHaveAttribute("title", `Core process ${after}`);
  expect(await app.windowCount()).toBe(windowsBefore);
  expect(page.isClosed()).toBe(false);
  expect(await page.evaluate(() => window.cairn.ping())).toMatchObject({ ok: true, core: { pid: after } });
  expect(logLines(current.dataDir, "main").some((l) => l["msg"] === "core exited; restarting")).toBe(true);
});

test("a renderer crash does not take the core down", async () => {
  current = await launch();
  const { page, app } = current;
  const before = await bounded("corePid", 15_000, () => corePid(page));
  await bounded("forcefullyCrashRenderer", 15_000, () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer()),
  );
  await waitForLog(current.dataDir, "main", (l) => l["msg"] === "renderer gone");
  // Playwright keeps its page object marked as crashed; read the reloaded page through main instead.
  const readPing = () =>
    inWindow<{ ok?: string; pid?: string } | null>(
      app,
      `(() => { const e = document.querySelector("[data-testid=ping-result]"); return e ? { ok: e.dataset.ok, pid: e.dataset.pid } : null })()`,
    );
  await expect.poll(async () => (await readPing().catch(() => null))?.ok, { timeout: 30_000 }).toBe("true");
  expect(Number((await readPing())?.pid)).toBe(before);
  expect(logLines(current.dataDir, "main").some((l) => l["msg"] === "core exited; restarting")).toBe(false);
});

test.describe("the renderer cannot reach past its sandbox", () => {
  test("require is not defined", async () => {
    current = await launch();
    expect(await current.page.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe("undefined");
    await expect(current.page.evaluate(() => (globalThis as unknown as { require: (m: string) => unknown }).require("fs"))).rejects.toThrow(/require is not (defined|a function)/);
  });

  test("process is not defined", async () => {
    current = await launch();
    expect(await current.page.evaluate(() => typeof (globalThis as { process?: unknown }).process)).toBe("undefined");
    // Keep the full bridge allowlist explicit, including the write-only clipboard method.
    expect(await current.page.evaluate(() => Object.keys(window.cairn).sort())).toEqual([
      "browser", "connection", "getCoreStatus", "getTheme", "network", "onCoreStatus", "onTheme", "ping", "power",
      "protocolVersion", "providers", "sessions", "setScrim", "setTheme", "writeClipboardText",
    ]);
    expect(await current.page.evaluate(() => typeof window.cairn.writeClipboardText)).toBe("function");
  });

  test("navigating to another origin is blocked", async () => {
    current = await launch();
    const { app, dataDir } = current;
    // The page's own script tries to leave, the way a link or an injected script would. Run through main so
    // Playwright does not wait on a navigation that is never allowed to happen.
    await inWindow(app, "setTimeout(() => { window.location.href = 'https://example.com/'; }, 0); true");
    await waitForLog(dataDir, "main", (l) => l["msg"] === "blocked navigation");
    // Playwright's page now waits for a navigation that never happens; ask the window itself, through main.
    expect(await windowUrl(current.app)).toBe("app://cairn/index.html");
    expect(await inWindow<string>(current.app, "document.querySelector('h1')?.textContent")).toBe("Cairn Code");
  });

  test("opening a window is blocked", async () => {
    current = await launch();
    const { page, app, dataDir } = current;
    const opened = await bounded("page.evaluate window.open", 15_000, () => page.evaluate(() => window.open("https://example.com/", "_blank") === null));
    expect(opened).toBe(true);
    await waitForLog(dataDir, "main", (l) => l["msg"] === "blocked window.open");
    expect(await app.windowCount()).toBe(1);
  });

  test("the page cannot fetch a remote origin (CSP and request blocking)", async () => {
    current = await launch();
    const outcome = await current.page.evaluate(async () => {
      try {
        await fetch("https://example.com/");
        return "fetched";
      } catch (e) {
        return String(e);
      }
    });
    expect(outcome).not.toBe("fetched");
  });
});

test("an invalid message from the renderer is rejected and logged", async () => {
  current = await launch();
  const { page, dataDir } = current;
  const error = await page.evaluate(() =>
    window.cairn.ping({ v: 2 } as unknown as Parameters<typeof window.cairn.ping>[0]).then(
      () => "accepted",
      (e: unknown) => String(e),
    ),
  );
  expect(error).toContain("does not match the protocol");
  const line = await waitForLog(dataDir, "main", (l) => l["msg"] === "rejected invalid message");
  expect(line["data"]).toMatchObject({ boundary: "renderer→preload" });
});

test("an API-key-shaped value in a log call never reaches the log file", async () => {
  current = await launch();
  const { app, dataDir } = current;
  const marker = "sk-ant-api03-E2EMARKER0000fake1111MARKER";
  // Trigger a real log call in main with the marker in it: a blocked window.open logs the URL's origin.
  await current.page.evaluate((m) => window.open(`https://${m}.example/`), marker);
  // (The URL parser lowercases the host, so the marker reaches the logger as lowercase text.)
  const line = await waitForLog(dataDir, "main", (l) => l["msg"] === "blocked window.open");
  expect(line["data"]).toEqual({ url: "https://[redacted].example" });
  await closeApp(app);
  current = undefined;
  expect(logText(dataDir).toLowerCase()).not.toContain("e2emarker");
});

test("node:sqlite works inside the packaged app's utility process", async () => {
  current = await launch(["--cairn-probe-sqlite"]);
  const line = await waitForLog(current.dataDir, "main", (l) => l["msg"] === "sqlite probe result" || l["msg"] === "sqlite probe failed");
  recordMetric("sqliteProbe", line["data"]);
  expect(line["msg"]).toBe("sqlite probe result");
  expect(line["data"]).toMatchObject({ ok: true, journalMode: "wal", rows: 100 });
});
