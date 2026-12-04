/**
 * P2b proofs against the installed, packaged app: the display name "Cairn Code" (window titles, shortcuts, uninstall
 * entry, exe icon); the theme choice (System, Light, Dark) surviving a restart, and a window that paints the chosen
 * theme from its first frame even when it is the opposite of Windows'; the mark's motion (still under reduced motion,
 * paused when unseen, one moving mark at a time; all eight motions); screenshots of all of it to artifacts/p2b/.
 *
 * The theme is set through the app's own mechanism (window.cairn.setTheme → main → core settings), never by Playwright
 * emulation: Playwright's attach emulates `prefers-color-scheme: light` by default (docs/LESSONS.md P2b.1), so every
 * page here first clears that with emulateMedia({ colorScheme: null }).
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { bounded, closeApp, expectNoCairnProcesses, findPage, launch, logLines, type CairnApp, type Launched } from "./app.js";
import { FakeProvider } from "@cairn/providers/fake";
import { addFakeAccount, answerFolderDialog, calls, makeProject, script, seededDataDir } from "./live.js";
import { recordMetric } from "./metrics.js";
import { DISPLAY_NAME, INSTALLED_EXE, INSTALL_DIR } from "./paths.js";

type ThemeChoice = "system" | "light" | "dark";
const OUT = "artifacts/p2b";
const BACKGROUND = { light: "#ffffff", dark: "#0a0a0a" } as const;
const TITLE_BAR = { light: "#f1f3f6", dark: "#15181e" } as const;
const POWERSHELL = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

let current: Launched | undefined;
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
});

const p2b: Record<string, unknown> = {};
test.afterAll(() => recordMetric("p2b", p2b));

// ─── Helpers ────────────────────────────────────────────────────────────────────────────────────────────────

function powershell(command: string): string {
  return execFileSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", timeout: 60_000 }).trim();
}

/** Windows' own app theme (Settings → Personalisation → Colours), read from the registry. */
function systemIsDark(): boolean {
  const out = powershell("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize').AppsUseLightTheme");
  return out.trim() === "0";
}

/** Clears Playwright's default emulation so the page sees what the app chose (P2b.1). */
async function realMedia(page: Page): Promise<void> {
  await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}

async function chooseTheme(page: Page, choice: ThemeChoice): Promise<void> {
  const state = await page.evaluate((c) => window.cairn.setTheme(c), choice);
  expect(state).toEqual({ v: 1, choice, saved: true });
}

function rgbToHex(rgb: string): string {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb);
  if (!m) return rgb;
  return `#${[m[1], m[2], m[3]].map((c) => Number(c).toString(16).padStart(2, "0")).join("")}`;
}

async function pageBackground(page: Page): Promise<string> {
  return rgbToHex(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
}

/** A log line from this launch only (the main log is shared across relaunches on one folder, P3.4). */
async function freshLog(launched: Launched, msg: string): Promise<Record<string, unknown>> {
  let found: Record<string, unknown> | undefined;
  await expect
    .poll(
      () =>
        // This launch's line only: by its main process id. A time filter with a 1 s slack also let the previous
        // launch's line through when a round closed and relaunched within a second (P11: twice in five runs, "light"
        // read back for "system" while the stored choice and main's themeSource were right).
        (found = logLines(launched.dataDir, "main").find((l) => l["msg"] === msg && l["pid"] === launched.app.pid)) !== undefined,
      { timeout: 20_000 },
    )
    .toBe(true);
  return (found?.["data"] ?? {}) as Record<string, unknown>;
}

async function sizeWindow(app: CairnApp, path: string, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, a) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(`app://cairn/${a.path}`));
      win?.setContentSize(a.width, a.height);
      win?.center();
    },
    { path, width, height },
  );
}

/** Electron's capture of a window (or a CSS-pixel rectangle of it), saved under artifacts/p2b. */
async function capture(app: CairnApp, path: string, file: string, rect?: { x: number; y: number; width: number; height: number }): Promise<string> {
  const png = await bounded(`capture ${file}`, 20_000, () =>
    app.evaluate(async ({ BrowserWindow }, a) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(`app://cairn/${a.path}`));
      const image = a.rect ? await win?.webContents.capturePage(a.rect) : await win?.webContents.capturePage();
      return image?.toPNG().toString("base64");
    }, { path, rect: rect ? { x: Math.floor(rect.x), y: Math.floor(rect.y), width: Math.ceil(rect.width), height: Math.ceil(rect.height) } : null }),
  );
  if (!png) throw new Error(`no capture of ${path}`);
  mkdirSync(OUT, { recursive: true });
  const out = join(OUT, file);
  writeFileSync(out, Buffer.from(png, "base64"));
  return out;
}

/**
 * A capture of the real screen over the window, Windows' caption buttons included (Electron's capturePage holds only
 * the page). The window is put on top for the moment of the capture. Returns the file and two pixels: the page's
 * top bar just left of the caption buttons, and the caption buttons' backdrop between two buttons.
 */
async function screenCapture(app: CairnApp, file: string): Promise<{ file: string; topBar: string; caption: string }> {
  const box = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"));
    if (!win) return null;
    win.setAlwaysOnTop(true);
    win.moveTop();
    const b = win.getContentBounds();
    return { ...b, scale: screen.getDisplayMatching(b).scaleFactor };
  });
  if (!box) throw new Error("no window");
  await new Promise((r) => setTimeout(r, 400));
  mkdirSync(OUT, { recursive: true });
  const out = join(process.cwd(), OUT, file);
  const px = (n: number) => Math.round(n * box.scale);
  // A DPI-aware process, so the coordinates are physical pixels.
  const read = () => powershell(
    [
      "Add-Type -AssemblyName System.Drawing",
      "Add-Type -Name Dpi -Namespace Native -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware();'",
      "[void][Native.Dpi]::SetProcessDPIAware()",
      `$bmp = New-Object System.Drawing.Bitmap ${px(box.width)}, ${px(box.height)}`,
      "$g = [System.Drawing.Graphics]::FromImage($bmp)",
      `$g.CopyFromScreen(${px(box.x)}, ${px(box.y)}, 0, 0, $bmp.Size)`,
      `$bmp.Save('${out.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
      // The top bar 160 CSS px from the right (left of the three 46 px caption buttons), and the gap between the
      // minimise and maximise buttons' glyphs (the backdrop), both 6 CSS px down.
      `$a = $bmp.GetPixel(${px(box.width - 160)}, ${px(6)}); $c = $bmp.GetPixel(${px(box.width - 115)}, ${px(6)})`,
      "Write-Output ('#{0:x2}{1:x2}{2:x2}|#{3:x2}{4:x2}{5:x2}' -f $a.R, $a.G, $a.B, $c.R, $c.G, $c.B)",
    ].join("; "),
  ).trim();
  // The screen is read until two reads 300 ms apart agree (at most 10 s), and that settled frame is judged. A single
  // read after a fixed 400 ms was wrong under load: in S1's run with 8 busy CPU loops the screen still showed the frame
  // from before the palette opened (both pixels #ffffff) though the DOM had the open palette.
  let result = read();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const again = read();
    if (again === result) break;
    result = again;
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.setAlwaysOnTop(false)));
  const [topBar, caption] = result.split("|");
  return { file: out, topBar: topBar ?? "", caption: caption ?? "" };
}

/** Running animations of the mark (CSS animations named cairn-*), optionally inside one element. */
async function runningMarkAnimations(page: Page, selector = "body"): Promise<{ running: number; paused: number; marksMoving: number }> {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return { running: 0, paused: 0, marksMoving: 0 };
    const all = root.getAnimations({ subtree: true }).filter((a) => (a as CSSAnimation).animationName?.startsWith("cairn-"));
    const moving = new Set<Element>();
    for (const a of all) {
      const target = (a.effect as KeyframeEffect | null)?.target;
      if (a.playState === "running" && target) moving.add(target.closest("svg") ?? target);
    }
    return { running: all.filter((a) => a.playState === "running").length, paused: all.filter((a) => a.playState === "paused").length, marksMoving: moving.size };
  }, selector);
}

// ─── Tests ──────────────────────────────────────────────────────────────────────────────────────────────────

test("the display name is Cairn Code: window titles, the installed shortcuts, the uninstall entry and the exe icon", async () => {
  test.setTimeout(120_000);
  current = await launch(["--cairn-gallery"]);
  const { app } = current;
  await findPage(app, "gallery.html");
  const titles = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()).sort());
  expect(DISPLAY_NAME).toBe("Cairn Code");
  expect(titles).toEqual(["Cairn Code", "Cairn Code · Component gallery"]);

  mkdirSync(OUT, { recursive: true });
  const exe = INSTALLED_EXE.replace(/'/g, "''");
  const installDir = INSTALL_DIR.replace(/'/g, "''");
  const raw = powershell(
    [
      "$sh = New-Object -ComObject WScript.Shell",
      "$start = Join-Path ([Environment]::GetFolderPath('Programs')) 'Cairn Code.lnk'",
      "$desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Cairn Code.lnk'",
      `$entry = Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | Get-ItemProperty | Where-Object { $_.UninstallString -and $_.UninstallString.Contains('${installDir}') } | Select-Object -First 1`,
      "Add-Type -AssemblyName System.Drawing",
      `$icon = [System.Drawing.Icon]::ExtractAssociatedIcon('${exe}').ToBitmap()`,
      `$icon.Save('${join(process.cwd(), OUT, "exe-icon.png").replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
      "$corner = $icon.GetPixel([int]($icon.Width / 2), 2); $stone = $icon.GetPixel([int]($icon.Width / 2), [int]($icon.Height * 0.72))",
      "[pscustomobject]@{ start = (Test-Path $start); startTarget = $(if (Test-Path $start) { $sh.CreateShortcut($start).TargetPath }); desktop = (Test-Path $desk); desktopTarget = $(if (Test-Path $desk) { $sh.CreateShortcut($desk).TargetPath }); displayName = $entry.DisplayName; publisher = $entry.Publisher; iconSize = $icon.Width; tile = ('#{0:x2}{1:x2}{2:x2}' -f $corner.R, $corner.G, $corner.B); stone = ('#{0:x2}{1:x2}{2:x2}' -f $stone.R, $stone.G, $stone.B) } | ConvertTo-Json -Compress",
    ].join("; "),
  );
  const found = JSON.parse(raw) as Record<string, unknown>;
  p2b["displayName"] = { titles, ...found };
  console.log(`[p2b] display name: ${JSON.stringify(p2b["displayName"])}`);
  expect(found["start"]).toBe(true);
  expect(String(found["startTarget"]).toLowerCase()).toBe(INSTALLED_EXE.toLowerCase());
  expect(found["desktop"]).toBe(true);
  expect(String(found["desktopTarget"]).toLowerCase()).toBe(INSTALLED_EXE.toLowerCase());
  expect(found["displayName"]).toBe("Cairn Code");
  // The exe carries the cairn icon, not Electron's: a near-black tile with light stones (assets/brand).
  const lum = (hex: string) => Number.parseInt(hex.slice(1, 3), 16) + Number.parseInt(hex.slice(3, 5), 16) + Number.parseInt(hex.slice(5, 7), 16);
  expect(lum(String(found["tile"]))).toBeLessThan(90);
  expect(lum(String(found["stone"]))).toBeGreaterThan(600);
});

test("the theme choice survives a restart, for each of System, Light and Dark", async () => {
  test.setTimeout(240_000);
  const systemDark = systemIsDark();
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-data-"));
  current = await launch([], dataDir);
  await realMedia(current.page);
  expect(await current.page.evaluate(() => window.cairn.getTheme())).toEqual({ v: 1, choice: "system", saved: true });
  const rounds: Record<string, unknown>[] = [];
  for (const choice of ["dark", "light", "system"] as const) {
    await chooseTheme(current.page, choice);
    await closeApp(current.app);
    current = undefined;
    current = await launch([], dataDir);
    const { app, page } = current;
    await realMedia(page);
    const dark = choice === "system" ? systemDark : choice === "dark";
    const state = await page.evaluate(() => window.cairn.getTheme());
    const main = await app.evaluate(({ nativeTheme }) => ({ source: nativeTheme.themeSource, dark: nativeTheme.shouldUseDarkColors }));
    const loaded = await freshLog(current, "theme choice loaded");
    await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(dark);
    const background = await pageBackground(page);
    rounds.push({ choice, state, main, loaded, background });
    expect(state).toEqual({ v: 1, choice, saved: true });
    expect(main).toEqual({ source: choice, dark });
    expect(loaded["choice"]).toBe(choice);
    expect(background).toBe(BACKGROUND[dark ? "dark" : "light"]);
    // The settings dialog shows the stored choice.
    await page.keyboard.press("Control+Comma");
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    await expect(page.getByTestId("theme-choice").getByRole("radio", { checked: true })).toHaveAttribute("data-option", choice);
    await page.keyboard.press("Escape");
  }
  p2b["themeRestart"] = { systemDark, rounds };
  console.log(`[p2b] theme across restarts: ${JSON.stringify(p2b["themeRestart"])}`);
});

test("at first paint the window and caption buttons already have the chosen theme, opposite to Windows'", async () => {
  test.setTimeout(180_000);
  const systemDark = systemIsDark();
  const choice = systemDark ? ("light" as const) : ("dark" as const);
  const expected = BACKGROUND[choice];
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-data-"));
  current = await launch([], dataDir);
  await chooseTheme(current.page, choice);
  await closeApp(current.app);
  current = undefined;
  current = await launch(["--cairn-probe-first-paint", "--cairn-gallery"], dataDir);
  // Only this process's lines: everything from its own "app ready" on (the log file is shared by both launches). A
  // time window around launchedAt was wrong: when the first instance quit and the second started within a second of
  // the first window's creation, that window was counted too (S1, baseline run 1: three windows, one "system").
  const readyAt = Math.max(...logLines(dataDir, "main").filter((l) => l["msg"] === "app ready").map((l) => Date.parse(String(l["ts"]))));
  const thisLaunch = (l: Record<string, unknown>) => Date.parse(String(l["ts"])) >= readyAt;
  const created = logLines(dataDir, "main").filter((l) => l["msg"] === "window created" && thisLaunch(l));
  await expect.poll(() => logLines(dataDir, "main").filter((l) => l["msg"] === "first paint" && thisLaunch(l)).length, { timeout: 20_000 }).toBe(2);
  const painted = logLines(dataDir, "main").filter((l) => l["msg"] === "first paint" && thisLaunch(l)).map((l) => l["data"] as Record<string, unknown>);
  const windows = logLines(dataDir, "main")
    .filter((l) => l["msg"] === "window created" && thisLaunch(l))
    .map((l) => l["data"] as Record<string, unknown>);
  const page = current.page;
  await realMedia(page);
  const background = await pageBackground(page);
  p2b["firstPaint"] = { systemDark, choice, windows, painted, pageBackground: background, windowsSeenAtCreation: created.length };
  console.log(`[p2b] first paint: ${JSON.stringify(p2b["firstPaint"])}`);
  expect(windows).toHaveLength(2);
  for (const w of windows) {
    expect(w["choice"]).toBe(choice);
    expect(w["backgroundColor"]).toBe(expected);
    expect(w["captionBackdrop"]).toBe(TITLE_BAR[choice]);
  }
  for (const p of painted) expect(p["pixel"]).toBe(expected);
  expect(background).toBe(expected);
});

test("changing the theme repaints every open window at once: page, window background and caption buttons", async () => {
  test.setTimeout(180_000);
  current = await launch(["--cairn-gallery"]);
  const { app, page } = current;
  const gallery = await findPage(app, "gallery.html");
  await realMedia(page);
  await realMedia(gallery);
  const seen: Record<string, unknown>[] = [];
  for (const choice of ["dark", "light"] as const) {
    // Chosen in the gallery; the frame (another window) follows without any action of its own.
    await gallery.getByTestId("gallery-theme").getByRole("radio", { name: choice === "dark" ? "Dark" : "Light" }).click();
    await expect(page.getByTestId("frame")).toBeVisible();
    await expect.poll(() => pageBackground(page)).toBe(BACKGROUND[choice]);
    await expect.poll(() => pageBackground(gallery)).toBe(BACKGROUND[choice]);
    const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getBackgroundColor().toLowerCase().slice(0, 7)));
    // The settings dialog's switch in the frame agrees with the gallery's.
    await page.keyboard.press("Control+Comma");
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    await expect(page.getByTestId("theme-choice").getByRole("radio", { checked: true })).toHaveAttribute("data-option", choice);
    await page.keyboard.press("Escape");
    const screen = await screenCapture(app, `frame-screen-${choice}.png`);
    seen.push({ choice, windows, screen });
    expect(windows).toEqual([BACKGROUND[choice], BACKGROUND[choice]]);
    expect(screen.topBar).toBe(TITLE_BAR[choice]);
    expect(screen.caption).toBe(TITLE_BAR[choice]);
  }
  p2b["themeChange"] = seen;
  console.log(`[p2b] theme change: ${JSON.stringify(seen)}`);
});

test("the scrim dims the whole window, Windows' caption buttons included, and lets them go when it closes", async () => {
  test.setTimeout(180_000);
  current = await launch();
  const { app, page } = current;
  await realMedia(page);
  await sizeWindow(app, "index.html", 1280, 760);
  const seen: Record<string, unknown>[] = [];
  for (const choice of ["light", "dark"] as const) {
    await chooseTheme(page, choice);
    await page.keyboard.press("Control+K");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await page.waitForTimeout(500);
    const open = await screenCapture(app, `frame-palette-screen-${choice}.png`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    const closed = await screenCapture(app, `frame-palette-closed-screen-${choice}.png`);
    seen.push({ choice, open, closed });
    // Under the scrim, the top bar and the caption backdrop are the same dimmed colour (no seam); after, both clear.
    const near = (a: string, b: string) => [1, 3, 5].every((i) => Math.abs(Number.parseInt(a.slice(i, i + 2), 16) - Number.parseInt(b.slice(i, i + 2), 16)) <= 3);
    expect(near(open.topBar, open.caption), `${open.topBar} vs ${open.caption}`).toBe(true);
    expect(open.caption).not.toBe(TITLE_BAR[choice]);
    expect(closed.topBar).toBe(TITLE_BAR[choice]);
    expect(closed.caption).toBe(TITLE_BAR[choice]);
  }
  p2b["scrim"] = seen;
  console.log(`[p2b] scrim: ${JSON.stringify(seen)}`);
});

test("the mark: still under reduced motion, paused when unseen, one moving mark at a time in the frame", async () => {
  test.setTimeout(180_000);
  // Since P7 the header's mark follows a real run: a scripted session whose one step is a command that takes a while.
  const fake = new FakeProvider({ script: {} });
  await fake.start(7313);
  const project = makeProject();
  try {
  current = await launch(["--cairn-gallery"]);
  const { app, page } = current;
  const gallery = await findPage(app, "gallery.html");
  await realMedia(page);
  await realMedia(gallery);

  // Launch: the opening plays on the wordmark, then the session's working mark takes over; never two at once.
  const samples: number[] = [];
  for (let i = 0; i < 16; i++) {
    samples.push((await runningMarkAnimations(page)).marksMoving);
    await page.waitForTimeout(250);
  }
  expect(Math.max(...samples)).toBeLessThanOrEqual(1);
  await addFakeAccount(page, fake);
  await answerFolderDialog(app, project);
  script(fake, [calls({ name: "run_command", args: { command: "ping -n 40 127.0.0.1" } })]);
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-bypass").click();
  await page.getByTestId("bypass-dialog").getByRole("button", { name: "Switch to Bypass" }).click();
  await page.getByTestId("empty-action").click();
  await page.locator("#composer").fill("Ping the loopback for a while");
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "working", { timeout: 30_000 });
  await expect.poll(async () => (await runningMarkAnimations(page, "[data-testid=session-status]")).running, { timeout: 15_000 }).toBeGreaterThan(0);
  const whileWorking: number[] = [];
  for (let i = 0; i < 8; i++) {
    whileWorking.push((await runningMarkAnimations(page)).marksMoving);
    await page.waitForTimeout(250);
  }
  expect(Math.max(...whileWorking)).toBeLessThanOrEqual(1);

  // A hidden window is proven in its own test, with no Playwright attached (P2b.3): Playwright keeps pages visible.

  // Off screen: the gallery's specimens stop when scrolled out of view and move again when back.
  await expect.poll(async () => (await runningMarkAnimations(gallery, "#logo ~ div")).running, { timeout: 10_000 }).toBeGreaterThan(0);
  await gallery.evaluate(() => document.querySelector("[data-testid=gallery]")?.scrollTo(0, 100_000));
  await expect.poll(async () => (await runningMarkAnimations(gallery, "#logo ~ div")).running).toBe(0);
  const offScreen = await runningMarkAnimations(gallery, "#logo ~ div");
  await gallery.evaluate(() => document.querySelector("[data-testid=gallery]")?.scrollTo(0, 0));
  await expect.poll(async () => (await runningMarkAnimations(gallery, "#logo ~ div")).running).toBeGreaterThan(0);

  // Reduced motion: reload both pages under it; no mark animation exists at all, every mark is drawn still and the
  // state is still told in words.
  for (const p of [page, gallery]) await p.emulateMedia({ colorScheme: null, reducedMotion: "reduce" });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.reload()));
  await expect(page.getByTestId("session-status")).toBeVisible({ timeout: 20_000 });
  await expect(gallery.getByTestId("motion-working")).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2500);
  const reduced = {
    frame: await page.evaluate(() => document.getAnimations().filter((a) => (a as CSSAnimation).animationName?.startsWith("cairn-")).length),
    gallery: await gallery.evaluate(() => document.getAnimations().filter((a) => (a as CSSAnimation).animationName?.startsWith("cairn-")).length),
    marksDrawn: await gallery.evaluate(() => document.querySelectorAll("svg.cairn-mark path").length),
    stonesMoved: await gallery.evaluate(() => [...document.querySelectorAll("svg.cairn-mark path, svg.cairn-mark g")].filter((p) => getComputedStyle(p).transform !== "none").length),
  };
  await expect(page.getByTestId("session-status")).toContainText("Working");
  p2b["motion"] = { marksMovingAtOnceMax: Math.max(...samples), samples, offScreen, reduced };
  console.log(`[p2b] motion: ${JSON.stringify(p2b["motion"])}`);
  expect(reduced.frame).toBe(0);
  expect(reduced.gallery).toBe(0);
  expect(reduced.marksDrawn).toBeGreaterThan(40);
  expect(reduced.stonesMoved).toBe(0);
  } finally {
    await fake.stop();
    // The command may still hold the folder as its working directory until the app is closed: best effort.
    try {
      rmSync(project, { recursive: true, force: true });
    } catch {
      /* removed with the other e2e folders at teardown */
    }
  }
});

test("screenshots: the frame with the wordmark, settings, the gallery's logo section and each motion caught mid-way", async () => {
  test.setTimeout(300_000);
  current = await launch(["--cairn-gallery"], seededDataDir().dataDir);
  const { app, page } = current;
  const gallery = await findPage(app, "gallery.html");
  await realMedia(page);
  await realMedia(gallery);
  const files: string[] = [];
  for (const choice of ["light", "dark"] as const) {
    await chooseTheme(page, choice);
    for (const [label, w, h] of [["default", 1280, 820], ["min", 800, 560]] as const) {
      await sizeWindow(app, "index.html", w, h);
      await page.waitForTimeout(700);
      files.push(await capture(app, "index.html", `frame-${label}-${choice}.png`));
      // The wordmark clears Windows' caption buttons at this size (they cover the right 138 px of the top bar).
      const wordmark = await page.getByRole("heading", { name: "Cairn Code" }).first().boundingBox();
      const width = await page.evaluate(() => innerWidth);
      expect(wordmark).not.toBeNull();
      expect((wordmark?.x ?? 0) + (wordmark?.width ?? 0)).toBeLessThan(width - 138);
      expect(wordmark?.height ?? 99).toBeLessThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await sizeWindow(app, "index.html", 1280, 820);
    await page.keyboard.press("Control+Comma");
    await page.waitForTimeout(500);
    files.push(await capture(app, "index.html", `settings-theme-${choice}.png`));
    await page.keyboard.press("Escape");
    // The empty session with its barely swaying mark.
    await page.getByRole("button", { name: /^New session/ }).last().click();
    await expect(page.getByTestId("session-empty")).toBeVisible();
    await page.waitForTimeout(3000);
    files.push(await capture(app, "index.html", `session-empty-${choice}.png`));
    await page.getByTestId("session-row").first().click();

    await gallery.evaluate(() => document.querySelector("[data-testid=gallery]")?.scrollTo(0, 0));
    await gallery.waitForTimeout(500);
    const logo = await gallery.locator("section[aria-labelledby=logo]").boundingBox();
    if (logo) files.push(await capture(app, "gallery.html", `gallery-logo-${choice}.png`, logo));
  }

  // Each motion stopped at a telling moment: all its animations paused at the same time since the start.
  const moments: Record<string, number> = { opening: 1290, loading: 1200, thinking: 700, working: 1330, waiting: 1150, done: 330, failed: 880, empty: 3000 };
  for (const [state, at] of Object.entries(moments)) {
    const specimen = gallery.getByTestId(`motion-${state}`);
    await specimen.getByRole("button", { name: /again/ }).click();
    await gallery.waitForTimeout(80);
    await specimen.evaluate((el, t) => {
      for (const a of el.getAnimations({ subtree: true })) {
        a.pause();
        a.currentTime = t;
      }
    }, at);
    await gallery.waitForTimeout(150);
    const box = await specimen.locator("div").first().boundingBox();
    if (box) files.push(await capture(app, "gallery.html", `motion-${state}.png`, box));
    await specimen.evaluate((el) => el.getAnimations({ subtree: true }).forEach((a) => a.play()));
  }
  // All eight at 18 px, at rest and each caught at its moment, in both themes: told apart without a label?
  for (const choice of ["light", "dark"] as const) {
    await chooseTheme(page, choice);
    const strip = gallery.getByTestId("motion-strip");
    await strip.scrollIntoViewIfNeeded();
    await gallery.getByRole("button", { name: "Play every motion at 18 px again" }).click();
    await gallery.waitForTimeout(80);
    const box = await strip.boundingBox();
    for (const [label, pick] of [["rest", (s: string) => (s === "opening" ? 5000 : 0)], ["mid", (s: string) => moments[s] ?? 0]] as const) {
      for (const state of Object.keys(moments)) {
        await strip.locator('[data-state="' + state + '"]').evaluate((el, t) => {
          for (const a of el.getAnimations({ subtree: true })) {
            a.pause();
            a.currentTime = t;
          }
        }, pick(state));
      }
      await gallery.waitForTimeout(150);
      if (box) files.push(await capture(app, "gallery.html", `motion-18px-${label}-${choice}.png`, box));
    }
    await strip.evaluate((el) => el.getAnimations({ subtree: true }).forEach((a) => a.play()));
  }
  p2b["screenshots"] = files;
  console.log(`[p2b] screenshots: ${files.join(", ")}`);
});

/**
 * Starts the installed app with only main's Node inspector attached: no Playwright, whose attach keeps every page
 * "visible" whatever its window does (P2b.3, UpFork lesson L-AYBF). Evaluates in main; the page is reached through
 * main's executeJavaScript.
 */
async function mainOnly(dataDir: string): Promise<{ main: (expr: string) => Promise<unknown>; quit: () => Promise<void> }> {
  const child = spawn(INSTALLED_EXE, ["--inspect=0", `--cairn-data-dir=${dataDir}`], { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.resume();
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  const url = await bounded("main inspector URL", 30_000, () =>
    new Promise<string>((resolve) => {
      let buf = "";
      child.stderr?.on("data", (c) => {
        buf += String(c);
        const m = /Debugger listening on (ws:\/\/\S+)/.exec(buf);
        if (m?.[1]) resolve(m[1]);
      });
    }),
  );
  const ws = new WebSocket(url);
  await bounded("main inspector connects", 15_000, () => new Promise((r) => ws.addEventListener("open", r, { once: true })));
  let next = 0;
  const main = (expr: string) =>
    bounded("evaluate in main", 15_000, () =>
      new Promise<unknown>((resolve) => {
        const id = ++next;
        const on = (e: MessageEvent) => {
          const m = JSON.parse(String(e.data)) as { id?: number; result?: { result?: { value?: unknown } } };
          if (m.id !== id) return;
          ws.removeEventListener("message", on);
          resolve(m.result?.result?.value);
        };
        ws.addEventListener("message", on);
        ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: expr, includeCommandLineAPI: true, awaitPromise: true, returnByValue: true } }));
      }),
    );
  const quit = async () => {
    await main(`setTimeout(() => require("electron").app.quit(), 0)`).catch(() => undefined);
    ws.close();
    await bounded("the app exits after quit", 20_000, () => exited).catch(() => {
      child.kill();
    });
  };
  return { main, quit };
}

test("a hidden window runs no animation, and the mark moves again when it is shown (no Playwright attached)", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-data-"));
  const app = await mainOnly(dataDir);
  const frame = `require("electron").BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("index.html"))`;
  const probe = `(async () => ${frame}?.webContents.executeJavaScript(${JSON.stringify(
    `(() => { const a = document.getAnimations().filter((x) => x.animationName?.startsWith("cairn-")); return { visibility: document.visibilityState, running: a.filter((x) => x.playState === "running").length }; })()`,
  )}))()`;
  const read = async () => ((await app.main(probe)) ?? { visibility: "none", running: -1 }) as { visibility: string; running: number };
  try {
    await expect.poll(async () => (await read()).running, { timeout: 30_000 }).toBeGreaterThan(0);
    const shown = await read();
    await app.main(`${frame}?.hide()`);
    await expect.poll(async () => (await read()).visibility, { timeout: 15_000 }).toBe("hidden");
    await expect.poll(async () => (await read()).running, { timeout: 15_000 }).toBe(0);
    const hidden = await read();
    await app.main(`${frame}?.show()`);
    await expect.poll(async () => (await read()).running, { timeout: 15_000 }).toBeGreaterThan(0);
    const again = await read();
    p2b["hiddenWindow"] = { shown, hidden, again };
    console.log(`[p2b] hidden window: ${JSON.stringify(p2b["hiddenWindow"])}`);
  } finally {
    await app.quit();
  }
});
