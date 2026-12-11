/**
 * P2 proofs against the installed, packaged app (brief §12 P2): screenshots of the frame at three window sizes and of
 * the gallery, in both themes; a keyboard walk of the frame; menus, pickers, the palette and dialogs closing on
 * Escape and on an outside press; contrast of the rendered text; a 5,000-row transcript scroll, measured.
 * Screenshots go to artifacts/p2/*.png, numbers to test-results/p1-metrics.json (key "p2").
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { bounded, closeApp, expectNoCairnProcesses, findPage, launch, type CairnApp, type Launched } from "./app.js";
import { seededDataDir } from "./live.js";
import { recordMetric } from "./metrics.js";

type Theme = "light" | "dark";
const THEMES: Theme[] = ["light", "dark"];
/** Not test-results/: Playwright empties its output folder at the start of every run, and these are kept for review. */
const OUT = "artifacts/p2";

let current: Launched | undefined;
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
});

const p2: Record<string, unknown> = {};
test.afterAll(() => recordMetric("p2", p2));

// ─── Helpers ────────────────────────────────────────────────────────────────────────────────────────────────

async function setTheme(app: CairnApp, pages: Page[], theme: Theme): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t;
  }, theme);
  for (const page of pages) {
    // Playwright emulates prefers-color-scheme: light by default, which wins over the OS theme; set it explicitly.
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
    await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
  }
}

/** Resizes the window showing `path` so its page is `width` × `height` CSS pixels. */
async function sizeWindow(app: CairnApp, path: string, width: number, height: number): Promise<void> {
  await bounded(`size ${path} to ${width}×${height}`, 15_000, () =>
    app.evaluate(
      ({ BrowserWindow }, a) => {
        const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(`app://cairn/${a.path}`));
        win?.setContentSize(a.width, a.height);
        win?.center();
      },
      { path, width, height },
    ),
  );
}

/** Electron's own capture of the window showing `path` (P1: Playwright's page.screenshot once hung on this window). */
async function capture(app: CairnApp, path: string, file: string): Promise<string> {
  const png = await bounded(`capture ${file}`, 20_000, () =>
    app.evaluate(async ({ BrowserWindow }, p) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(`app://cairn/${p}`));
      return (await win?.webContents.capturePage())?.toPNG().toString("base64");
    }, path),
  );
  if (!png) throw new Error(`no capture of ${path}`);
  mkdirSync(OUT, { recursive: true });
  const out = join(OUT, file);
  writeFileSync(out, Buffer.from(png, "base64"));
  return out;
}

/** Lets animations finish and the next frames paint. */
async function settle(page: Page, ms = 450): Promise<void> {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(ms);
}

/**
 * Makes the page behave as the focused window. Chromium matches :focus (and draws focus rings) only in a window that
 * has the system focus, and a window started by a test is often behind the terminal that started it. Returns whether
 * the document had the focus before, for the record.
 */
async function emulateFocus(page: Page): Promise<boolean> {
  const before = await page.evaluate(() => document.hasFocus());
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return before;
}

async function cspViolations(page: Page): Promise<number> {
  return Number(await page.evaluate(() => document.documentElement.dataset["cspViolations"]));
}

/** Nothing scrolls sideways: the document and every scroller that is not meant to (code, diffs, tables, tab rows). */
async function sidewaysScrollers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const allowed = (el: Element) => el.closest("pre, .content-code, .content-table, [role=tablist], [role=region], table") !== null;
    const bad: string[] = [];
    const doc = document.scrollingElement!;
    if (doc.scrollWidth > doc.clientWidth + 1) bad.push(`document ${doc.scrollWidth} > ${doc.clientWidth}`);
    for (const el of document.querySelectorAll("*")) {
      const style = getComputedStyle(el);
      if (!["auto", "scroll"].includes(style.overflowX) || allowed(el)) continue;
      if (el.scrollWidth > el.clientWidth + 1) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} ${el.scrollWidth} > ${el.clientWidth}`);
    }
    return bad;
  });
}

/** WCAG contrast of every visible text node, against the backgrounds actually painted under it (canvas-composited). */
const CONTRAST_PROBE = `(() => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const rgba = (css) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "rgba(0,0,0,0)"; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (top, bottom) => [0, 1, 2].map((i) => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const page = rgba(getComputedStyle(document.body).backgroundColor);
  const background = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } }
    let bg = page;
    for (const layer of layers.reverse()) bg = over(layer, bg);
    return bg;
  };
  const results = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.trim();
    const el = n.parentElement;
    if (!text || !el || el.closest("[aria-hidden=true], .visually-hidden, [disabled], [aria-disabled=true], [inert]")) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || Number(s.opacity) < 1) continue;
    let opacity = 1;
    for (let e = el; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
    if (opacity < 1) continue;
    const bg = background(el);
    const fg = over(rgba(s.color), bg);
    const size = parseFloat(s.fontSize), weight = Number(s.fontWeight);
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    results.push({ text: text.slice(0, 40), ratio: Math.round(ratio(fg, bg) * 100) / 100, need: large ? 3 : 4.5 });
  }
  return results;
})()`;

interface ContrastResult {
  text: string;
  ratio: number;
  need: number;
}

async function contrastOf(page: Page): Promise<{ checked: number; min: ContrastResult | undefined; failures: ContrastResult[] }> {
  const all = (await page.evaluate(CONTRAST_PROBE)) as ContrastResult[];
  const failures = all.filter((r) => r.ratio < r.need);
  const min = [...all].sort((a, b) => a.ratio - b.ratio)[0];
  return { checked: all.length, min, failures };
}

/** Power and CPU load, written beside every timing number (BUILD-RULES). */
function machineState(): { onMains: boolean | null; cpuLoadPercent: number | null } {
  const ps = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const out = execFileSync(
      ps,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$b = Get-CimInstance Win32_Battery; $c = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; Write-Output \"$($b.BatteryStatus)|$c\"",
      ],
      { encoding: "utf8", timeout: 30_000 },
    ).trim();
    const [battery, cpu] = out.split("|");
    // BatteryStatus 2 = on AC power. No battery (a desktop) reads empty: on mains.
    return { onMains: battery === "" ? true : battery === "2", cpuLoadPercent: cpu ? Number(cpu) : null };
  } catch {
    return { onMains: null, cpuLoadPercent: null };
  }
}

// ─── Tests ──────────────────────────────────────────────────────────────────────────────────────────────────

test("the frame at three window sizes, in both themes: screenshots, nothing scrolls sideways, no CSP violation", async () => {
  test.setTimeout(240_000);
  // Since P7 the frame shows real sessions written into the data folder; open the seeded one deliberately.
  current = await launch([], seededDataDir().dataDir);
  await current.page.getByTestId("session-row").first().click();
  await expect(current.page.locator("[data-row=user]").first()).toBeVisible();
  const { app, page } = current;
  const work = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize as { width: number; height: number });
  const sizes = [
    { name: "min", width: 800, height: 560 },
    { name: "default", width: 1280, height: Math.min(800, work.height - 40) },
    { name: "large", width: Math.min(1680, work.width - 40), height: Math.min(1050, work.height - 40) },
  ];
  p2["screen"] = work;
  const shots: string[] = [];
  for (const size of sizes) {
    await sizeWindow(app, "index.html", size.width, size.height);
    // The hidden title bar keeps a thin resize frame, so the smallest page is a pixel or two wider than asked.
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThanOrEqual(size.width);
    expect(await page.evaluate(() => innerWidth)).toBeLessThanOrEqual(size.width + 4);
    (size as { page?: number[] }).page = await page.evaluate(() => [innerWidth, innerHeight]);
    for (const theme of THEMES) {
      await setTheme(app, [page], theme);
      await settle(page);
      shots.push(await capture(app, "index.html", `frame-${size.name}-${theme}.png`));
      expect(await sidewaysScrollers(page), `${size.name} ${theme}`).toEqual([]);
    }
  }
  // The minimum window shows the same on-demand details, with geometry unchanged.
  await sizeWindow(app, "index.html", 800, 560);
  for (const theme of THEMES) {
    await setTheme(app, [page], theme);
    await page.getByRole("button", { name: "Session details", exact: true }).click();
    await settle(page);
    shots.push(await capture(app, "index.html", "frame-min-" + theme + "-panel-drawer.png"));
    expect(await sidewaysScrollers(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("panel")).toHaveCount(0);
  }
  // Open picker and palette, for a person to look at.
  await sizeWindow(app, "index.html", 1280, Math.min(800, work.height - 40));
  for (const theme of THEMES) {
    await setTheme(app, [page], theme);
    await page.getByTestId("model-picker").click();
    await settle(page);
    shots.push(await capture(app, "index.html", `frame-model-picker-${theme}.png`));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+K");
    await page.keyboard.type("show");
    await settle(page);
    shots.push(await capture(app, "index.html", `frame-palette-${theme}.png`));
    await page.keyboard.press("Escape");
    await settle(page, 200);
  }
  p2["frameSizes"] = sizes;
  p2["frameShots"] = shots;
  expect(await cspViolations(page)).toBe(0);
});

test("the component gallery in both themes: screenshots, bundled fonts loaded, Persian page laid out right to left", async () => {
  test.setTimeout(240_000);
  current = await launch(["--cairn-gallery"]);
  const { app } = current;
  const gallery = await findPage(app, "gallery.html");
  const work = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize as { width: number; height: number });
  await sizeWindow(app, "gallery.html", Math.min(1200, work.width - 40), Math.min(900, work.height - 40));
  const sections = ["tokens", "buttons", "menus", "diff", "transcript", "persian"];
  const shots: string[] = [];
  for (const theme of THEMES) {
    await setTheme(app, [gallery], theme);
    for (const id of sections) {
      await gallery.evaluate((s) => document.getElementById(s)?.scrollIntoView({ block: "start" }), id);
      await settle(gallery, 300);
      shots.push(await capture(app, "gallery.html", `gallery-${id}-${theme}.png`));
    }
    // The Persian page from its second half: the table, the quote and the code block.
    await gallery.evaluate(() => document.querySelector("[data-testid=persian-page] table")?.scrollIntoView({ block: "center" }));
    await settle(gallery, 300);
    shots.push(await capture(app, "gallery.html", `gallery-persian-2-${theme}.png`));
  }
  // An open menu and the dialog, in dark.
  await gallery.evaluate(() => document.getElementById("menus")?.scrollIntoView({ block: "start" }));
  await gallery.getByRole("button", { name: "Example menu" }).click();
  await settle(gallery);
  shots.push(await capture(app, "gallery.html", "gallery-menu-open-dark.png"));
  await gallery.keyboard.press("Escape");
  await gallery.getByRole("button", { name: "Open a dialog" }).click();
  await settle(gallery);
  shots.push(await capture(app, "gallery.html", "gallery-dialog-dark.png"));
  await gallery.keyboard.press("Escape");
  await gallery.getByRole("button", { name: "Toast with action" }).click();
  await gallery.getByRole("button", { name: "Error toast" }).click();
  await settle(gallery);
  shots.push(await capture(app, "gallery.html", "gallery-toasts-dark.png"));

  const fonts = await gallery.evaluate(async () => {
    await document.fonts.ready;
    const loaded = [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, ""));
    return [...new Set(loaded)].sort();
  });
  expect(fonts).toEqual(expect.arrayContaining(["Geist Variable", "Geist Mono Variable", "Vazirmatn Variable"]));
  // Direction per block, code left-to-right, Latin isolated.
  const persian = await gallery.evaluate(() => {
    const root = document.querySelector("[data-testid=persian-page]")!;
    return {
      firstParagraph: root.querySelector("p")?.getAttribute("dir"),
      list: root.querySelector("ol")?.getAttribute("dir"),
      table: root.querySelector("table")?.getAttribute("dir"),
      code: getComputedStyle(root.querySelector(".content-code pre")!).direction,
      isolated: [...root.querySelectorAll("bdi")].map((b) => b.textContent),
      lastParagraph: [...root.querySelectorAll("p")].at(-1)?.getAttribute("dir"),
      codeText: root.querySelector(".content-code code")?.textContent ?? "",
    };
  });
  expect(persian).toMatchObject({ firstParagraph: "rtl", list: "rtl", table: "rtl", code: "ltr", lastParagraph: "ltr" });
  expect(persian.isolated).toEqual(expect.arrayContaining(["React", "C++", "C#", "Use system proxy", "1 min 12 s"]));
  // The code block keeps the Arabic letters exactly as written (display fix is for prose only).
  expect(persian.codeText).toContain("\u0643\u062A\u0627\u0628");
  p2["galleryFonts"] = fonts;
  p2["galleryShots"] = shots;
  expect(await cspViolations(gallery)).toBe(0);
});

test("keyboard walk of the frame: every control reachable by Tab, focus always visible, F6 between regions", async () => {
  test.setTimeout(180_000);
  current = await launch([], seededDataDir().dataDir);
  await current.page.getByTestId("session-row").first().click();
  await expect(current.page.locator("[data-row=user]").first()).toBeVisible();
  const { app, page } = current;
  await sizeWindow(app, "index.html", 1280, 760);
  await setTheme(app, [page], "light");
  const hadFocus = await emulateFocus(page);
  await settle(page);
  // Every control a keyboard must reach, outside the transcript's rows (which mount as the focus moves through them):
  // visible, enabled, not taken out of the tab order.
  const required = await page.evaluate(() => {
    const sel = 'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), textarea:not([disabled]), [tabindex="0"], a[href]';
    return [...document.querySelectorAll<HTMLElement>(sel)]
      .filter((el) => el.getClientRects().length > 0 && !el.closest("[inert], [role=article]") && getComputedStyle(el).visibility !== "hidden")
      .map((el, i) => {
        el.dataset["walk"] = String(i);
        return el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? el.tagName;
      });
  });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const seen = new Set<string>();
  const withoutVisibleFocus: string[] = [];
  let first: string | undefined;
  let presses = 0;
  let inRows = 0;
  for (; presses < 600; presses++) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      // At least two device pixels of outline. At 125 % scaling Chromium snaps 2 CSS px (2.5 device px) down to 2 device px
      // and getComputedStyle then reports 1.6px (docs/LESSONS.md P2.5), so CSS px alone would fail a ring that is drawn.
      const ring = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) * devicePixelRatio >= 1.99;
      // The composer's field shows its focus as a ring around the whole composer card.
      const card = el.id === "composer" ? getComputedStyle(el.closest(".rounded-2xl")!).boxShadow !== "none" : false;
      if (!el.dataset["seen"]) el.dataset["seen"] = String(Math.random());
      return {
        key: el.dataset["seen"],
        walk: el.dataset["walk"] ?? "",
        inRow: el.closest("[role=article]") !== null,
        name: el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? el.tagName,
        visible: (ring || card) && el.matches(":focus-visible"),
        why: `outline ${s.outlineStyle} ${s.outlineWidth} at dpr ${devicePixelRatio}, focus-visible ${el.matches(":focus-visible")}, hasFocus ${document.hasFocus()}`,
      };
    });
    if (!info) continue;
    if (first === info.key) break; // back where the walk started: one full cycle
    first ??= info.key;
    if (info.walk) seen.add(info.walk);
    if (info.inRow) inRows++;
    if (!info.visible) withoutVisibleFocus.push(`${info.name} (${info.why})`);
  }
  const missed = required.filter((_, i) => !seen.has(String(i)));
  // F6 skips closed details and covered conversation controls.
  const regions: string[] = [];
  const region = () => page.evaluate(() => document.activeElement?.closest("[data-region]")?.getAttribute("data-region") ?? "none");
  const newSession = page.getByRole("button", { name: "New session", exact: true });
  await newSession.focus();
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("F6");
    regions.push(await region());
  }
  await page.getByRole("button", { name: "Session details", exact: true }).click();
  await newSession.focus();
  await page.keyboard.press("F6");
  regions.push(await region());
  await page.keyboard.press("Shift+F6");
  regions.push(await region());
  p2["keyboardWalk"] = { devicePixelRatio: await page.evaluate(() => devicePixelRatio), windowHadSystemFocus: hadFocus, required: required.length, reached: seen.size, presses, controlsInTranscriptRows: inRows, missed, withoutVisibleFocus, f6: regions };
  expect(missed).toEqual([]);
  expect(withoutVisibleFocus).toEqual([]);
  // The real frame (P7) has fewer tab stops than the P2 mock had (no pinned or demo rows): this only proves the walk saw the frame.
  expect(required.length).toBeGreaterThan(15);
  expect(inRows).toBeGreaterThan(0);
  expect(regions).toEqual(["transcript", "composer", "sidebar", "panel", "sidebar"]);
});

test("menus, pickers, the palette, dialogs and drawers close on Escape and on an outside press", async () => {
  current = await launch([], seededDataDir().dataDir);
  await current.page.getByTestId("session-row").first().click();
  await expect(current.page.locator("[data-row=user]").first()).toBeVisible();
  const { app, page } = current;
  await sizeWindow(app, "index.html", 1280, 760);
  await emulateFocus(page);
  await settle(page);
  const results: Record<string, string> = {};

  // Session menu: opened from the keyboard, Escape closes it and the focus is back on its trigger.
  const menuButton = page.getByRole("button", { name: "Session actions" });
  await menuButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(menuButton).toBeFocused();
  // B1: Enter then Escape before the menu's first frame (a quick person, or a slower machine: NARSIS run 1). The
  // menu moves the focus into itself one frame after opening; that move must not land in a menu already closed.
  const race = () => page.evaluate(async () => {
    const b = document.activeElement as HTMLElement;
    b.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    // The menu's own focus move was queued for the next frame during that Enter; this flag is queued after it.
    let framed = false;
    requestAnimationFrame(() => (framed = true));
    // Wait for React to draw the menu (a microtask or a message turn, both before the next frame), then Escape.
    for (let i = 0; i < 20 && !document.querySelector("[role=menu]"); i++) {
      await new Promise<void>((r) => {
        const c = new MessageChannel();
        c.port1.onmessage = () => r();
        c.port2.postMessage(0);
      });
    }
    const opened = document.querySelector("[role=menu]") !== null;
    const escapeBeforeFirstFrame = !framed;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r));
    return { opened, escapeBeforeFirstFrame, focusOnTrigger: document.activeElement === b, menus: document.querySelectorAll("[role=menu]").length };
  });
  // Whether React draws the menu before the next frame varies, so up to 10 tries; at least one must be a real race,
  // and in every one the focus must end on the trigger with the menu gone.
  const tries: Awaited<ReturnType<typeof race>>[] = [];
  for (let i = 0; i < 10 && tries.filter((t) => t.escapeBeforeFirstFrame).length < 3; i++) {
    await menuButton.focus();
    tries.push(await race());
  }
  expect(tries.filter((t) => t.escapeBeforeFirstFrame).length, JSON.stringify(tries)).toBeGreaterThan(0);
  for (const t of tries) expect({ opened: t.opened, focusOnTrigger: t.focusOnTrigger, menus: t.menus }, JSON.stringify(tries)).toEqual({ opened: true, focusOnTrigger: true, menus: 0 });
  results["menu race"] = `${tries.filter((t) => t.escapeBeforeFirstFrame).length} of ${tries.length} tries raced the first frame`;
  await menuButton.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.mouse.click(400, 300);
  await expect(page.getByRole("menu")).toHaveCount(0);
  results["menu"] = "Escape and outside press";

  // The model picker.
  for (const close of ["Escape", "outside"] as const) {
    await page.getByTestId("model-picker").click();
    await expect(page.getByRole("listbox", { name: "Model" })).toBeVisible();
    if (close === "Escape") await page.keyboard.press("Escape");
    else await page.mouse.click(640, 200);
    await expect(page.getByRole("listbox", { name: "Model" })).toHaveCount(0);
  }
  // A picker's choice from the keyboard.
  await page.getByTestId("mode-picker").click();
  await page.keyboard.type("plan");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("mode-picker")).toContainText("Plan");
  results["picker"] = "Escape, outside press, type and Enter";

  // The command palette: Ctrl+K, Escape; Ctrl+K, a press outside it.
  await page.keyboard.press("Control+K");
  await expect(page.getByTestId("palette")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("palette")).toHaveCount(0);
  await page.keyboard.press("Control+K");
  await expect(page.getByTestId("palette")).toBeVisible();
  await page.mouse.click(20, 700);
  await expect(page.getByTestId("palette")).toHaveCount(0);
  // Running a command from it.
  await page.keyboard.press("Control+K");
  await page.keyboard.type("show output");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Output" })).toHaveAttribute("aria-selected", "true");
  results["palette"] = "Escape, outside press, run by Enter";

  // The settings dialog: the rest of the window is inert while it is open; Escape and the scrim close it.
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.click();
  await expect(page.getByTestId("settings-dialog")).toBeVisible();
  expect(await page.evaluate(() => document.getElementById("root")?.hasAttribute("inert"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toHaveCount(0);
  await expect(settings).toBeFocused();
  await settings.click();
  await expect(page.getByTestId("settings-dialog")).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(page.getByTestId("settings-dialog")).toHaveCount(0);
  results["dialog"] = "Escape (focus returned), scrim press";

  // A dialog opened from a menu item takes the focus into its field; Escape closes it.
  await menuButton.click();
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await expect(page.getByRole("dialog", { name: "Rename session" })).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Rename session" })).toHaveCount(0);

  // At minimum width the destination rail stays visible while session navigation opens as a drawer.
  await sizeWindow(app, "index.html", 800, 560);
  await settle(page);
  const rail = page.getByTestId("destination-rail");
  const sidebar = page.getByTestId("sidebar");
  await expect(rail).toBeVisible();
  await expect(rail.getByTestId("environments-button")).toBeVisible();
  await expect(sidebar).toBeHidden();
  await rail.getByRole("button", { name: "Show session navigation (Ctrl+B)" }).click();
  await expect(sidebar.getByTestId("session-search")).toBeVisible();
  await expect(rail).toBeVisible();
  await rail.getByRole("button", { name: "Hide session navigation (Ctrl+B)" }).click();
  await expect(sidebar).toBeHidden();
  await page.keyboard.press("Control+J");
  await expect(page.getByRole("complementary", { name: "Session details" })).toBeVisible();
  await page.mouse.click(100, 300);
  await expect(page.getByRole("complementary", { name: "Session details" })).toBeVisible();
  await page.keyboard.press("Control+J");
  await expect(page.getByRole("complementary", { name: "Session details" })).toHaveCount(0);
  results["drawers"] = "Inline details remains open while the workspace is used. Compact rail remains operable.";
  p2["dismissal"] = results;
  expect(await cspViolations(page)).toBe(0);
});

test("desktop menus execute commands and Session details preserves the thread and draft", async () => {
  current = await launch([], seededDataDir().dataDir);
  await current.page.getByTestId("session-row").first().click();
  const { app, page, dataDir } = current;
  const actualProfile = await app.evaluate((electron) =>
    (electron as unknown as { app: { getPath(name: "userData"): string } }).app.getPath("userData"));
  expect(actualProfile).toBe(dataDir);
  await sizeWindow(app, "index.html", 1280, 760);
  await emulateFocus(page);
  await expect(page.locator("[data-row=user]").first()).toBeVisible();
  const details = page.getByRole("button", { name: "Session details", exact: true });
  const panel = page.getByRole("complementary", { name: "Session details" });
  await expect(panel).toHaveCount(0);
  const menu = (name: string) => page.getByRole("group", { name: "App menus" }).getByRole("button", { name, exact: true });
  await page.keyboard.press("F10");
  await expect(menu("File")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(menu("Edit")).toBeFocused();
  await page.keyboard.press("Alt+f");
  await expect(page.getByRole("menu", { name: "File" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page.getByTestId("settings-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("settings-dialog")).toHaveCount(0);
  await menu("Help").click();
  await page.getByRole("menuitem", { name: "Cairn help" }).click();
  await expect(page.getByRole("dialog", { name: /Cairn help/i })).toBeVisible();
  await page.keyboard.press("Escape");
  const overview = page.getByRole("complementary", { name: "Session overview" });
  await expect(overview.locator("section button.overview-heading svg:first-child")).toHaveCount(6);
  await menu("Help").click();
  await expect(page.getByRole("menuitem", { name: "Check for updates…" })).toBeVisible();
  await page.getByRole("menuitem", { name: "About Cairn Code" }).click();
  const about = page.getByRole("dialog", { name: "About Cairn Code" });
  await expect(about.getByText(/^Version \d+\.\d+\.\d+/)).toBeVisible();
  await expect(about.getByRole("button", { name: /Cairn Code on UpFork/ })).toBeVisible();
  await settle(page);
  await capture(app, "index.html", "about-cairn-light.png");
  await setTheme(app, [page], "dark");
  await settle(page);
  await capture(app, "index.html", "about-cairn-dark.png");
  await setTheme(app, [page], "light");
  await page.keyboard.press("Escape");
  await app.evaluate(({ BrowserWindow, app }) => {
    BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().startsWith("app://cairn/index.html"))
      ?.webContents.send("cairn:update-changed", { currentVersion: app.getVersion(), state: "ready", version: "99.1.0" });
  });
  await page.getByRole("button", { name: "Cairn Code 99.1.0 update ready" }).click();
  await expect(about.getByText("Cairn Code 99.1.0 is ready.")).toBeVisible();
  await expect(about.getByRole("button", { name: "Show downloaded file" })).toBeVisible();
  await page.keyboard.press("Escape");

  const draft = page.locator("#composer");
  await draft.fill("Keep this draft");
  await page.keyboard.press("Alt+e");
  await page.getByRole("menuitem", { name: "Select all", exact: true }).click();
  await expect(draft).toBeFocused();
  expect(await draft.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 15]);
  const feed = page.getByTestId("transcript");
  const geometry = () => feed.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height, scrollTop: el.scrollTop };
  });
  const initial = await geometry();
  await page.keyboard.press("Control+J");
  await expect(panel.getByRole("tab", { name: "Changes" })).toBeFocused();
  await expect(panel.getByRole("tab")).toHaveCount(8);
  expect((await geometry()).width).toBeLessThan(initial.width);
  await panel.getByRole("button", { name: "Expand details to full width" }).click();
  await expect(panel.getByRole("button", { name: "Restore details width" })).toBeVisible();
  expect(await panel.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const workspace = el.parentElement!.getBoundingClientRect();
    return { left: rect.left - workspace.left, right: workspace.right - rect.right };
  })).toEqual({ left: 0, right: 0 });
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(draft).toHaveValue("Keep this draft");
  await expect(draft).toBeFocused();
  expect(await geometry()).toEqual(initial);

  await menu("View").click();
  await page.getByRole("menuitem", { name: "Session details", exact: true }).click();
  await expect(panel).toBeVisible();
  await details.click();
  await expect(panel).toHaveCount(0);
});

test("contrast of the rendered frame and gallery text, in both themes", async () => {
  test.setTimeout(180_000);
  current = await launch(["--cairn-gallery"], seededDataDir().dataDir);
  await current.page.getByTestId("session-row").first().click();
  await expect(current.page.locator("[data-row=user]").first()).toBeVisible();
  const { app, page } = current;
  const gallery = await findPage(app, "gallery.html");
  await sizeWindow(app, "index.html", 1280, 760);
  const report: Record<string, unknown> = {};
  const failures: string[] = [];
  for (const theme of THEMES) {
    await setTheme(app, [page, gallery], theme);
    await settle(page);
    const frame = await contrastOf(page);
    let galleryChecked = 0;
    let galleryMin: ContrastResult | undefined;
    for (const id of ["tokens", "type", "buttons", "chips", "steps", "diff", "transcript", "persian", "english"]) {
      await gallery.evaluate((s) => document.getElementById(s)?.scrollIntoView({ block: "start" }), id);
      await settle(gallery, 150);
      const g = await contrastOf(gallery);
      galleryChecked += g.checked;
      if (g.min && (!galleryMin || g.min.ratio < galleryMin.ratio)) galleryMin = g.min;
      failures.push(...g.failures.map((f) => `${theme} gallery#${id}: "${f.text}" ${f.ratio} < ${f.need}`));
    }
    failures.push(...frame.failures.map((f) => `${theme} frame: "${f.text}" ${f.ratio} < ${f.need}`));
    report[theme] = { frameTextNodes: frame.checked, frameMin: frame.min, galleryTextNodes: galleryChecked, galleryMin };
  }
  p2["renderedContrast"] = { ...report, failures };
  expect(failures).toEqual([]);
});

test("a 5,000-event transcript scrolls top to bottom with few rows in the page, measured", async () => {
  test.setTimeout(240_000);
  // A real session of exactly 5,000 events in the data folder (P7; P2 used mock rows).
  const seeded = seededDataDir(5000);
  current = await launch([], seeded.dataDir);
  await current.page.getByTestId("session-row").first().click();
  const { app, page } = current;
  await sizeWindow(app, "index.html", 1280, 760);
  await setTheme(app, [page], "light");
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0] as unknown as { show(): void; focus(): void; moveTop(): void };
    win.show();
    win.moveTop();
    win.focus();
  });
  await settle(page, 1000);
  // The session is finished, so its header mark has played "done" once and rests: these numbers are the transcript's.
  const markRunning = () =>
    page.evaluate(() => document.querySelector("[data-testid=session-status]")?.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length ?? 0);
  // 5,000 events project to fewer rows: a tool call's request, start and result are one step row.
  await expect(page.locator("[data-testid=transcript] [role=article]").first()).toHaveAttribute("aria-setsize", String(seeded.rows), { timeout: 30_000 });
  const count = await page.locator("[data-testid=transcript] [role=article]").first().getAttribute("aria-setsize");
  expect(Number(count)).toBe(seeded.rows);
  const messageMap = page.getByRole("complementary", { name: "Your messages" });
  const earlierMessage = messageMap.getByRole("button", { name: /^Jump to message 1:/ });
  await earlierMessage.focus();
  const preview = (await page.getByRole("tooltip").locator("p").nth(1).innerText()).trim();
  await earlierMessage.click();
  const targetRow = page.locator("[data-testid=transcript] [role=article]:focus");
  await expect(targetRow).toHaveAttribute("data-index", "0");
  await expect(targetRow.locator("[data-row=user]")).toContainText(preview);
  await expect.poll(() => page.locator("[data-testid=transcript] [role=article]").count()).toBeLessThan(80);
  // S1: the budget is for a machine that is not busy with other work (BUILD-RULES: say the load beside a timing number).
  // Wait up to two minutes for two readings in a row under 50 % before measuring; if it never quiets, measure anyway and
  // the load stands beside the result. Final round 2, run 1: the laptop was at 93 % (other work, a browser in front)
  // and one task took 69 ms against 50, while the frames kept their budget (median 16.7, p95 16.9 ms).
  const quietFrom = Date.now();
  let quiet = 0;
  while (quiet < 2 && Date.now() - quietFrom < 120_000) {
    const load = machineState().cpuLoadPercent;
    quiet = load !== null && load < 50 ? quiet + 1 : 0;
    if (quiet < 2) await page.waitForTimeout(3000);
  }
  const waitedForQuietMs = Date.now() - quietFrom;
  const before = machineState();
  const FRAMES = 1200;
  const result = await bounded("scroll 5,000 rows", 120_000, () =>
    page.evaluate(async (frames) => {
      const el = document.querySelector<HTMLElement>("[data-testid=transcript]")!;
      el.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const intervals: number[] = [];
      let maxRows = 0;
      const longTasks: number[] = [];
      const po = new PerformanceObserver((list) => list.getEntries().forEach((e) => longTasks.push(e.duration)));
      po.observe({ type: "longtask" });
      const started = performance.now();
      await new Promise<void>((resolve) => {
        let i = 0;
        let last = performance.now();
        const tick = (t: number) => {
          if (i > 0) intervals.push(t - last);
          last = t;
          i++;
          el.scrollTop = (i / frames) * (el.scrollHeight - el.clientHeight);
          maxRows = Math.max(maxRows, el.querySelectorAll("[role=article]").length);
          if (i < frames) requestAnimationFrame(tick);
          else resolve();
        };
        requestAnimationFrame(tick);
      });
      const tookMs = performance.now() - started;
      // S1: the last row the view shows, read 100 ms after the last scroll (as before), and then once the view has
      // caught up, frame by frame for at most 120 frames. Reading only at 100 ms mixed two questions: whether the
      // list reaches its end (asserted below) and how fast it follows a scroll (the frame budgets). P9b's run read row
      // 1,668 of 2,003 at 100 ms; the frames it took to catch up are now recorded.
      const lastMounted = () => Math.max(0, ...[...el.querySelectorAll<HTMLElement>("[role=article]")].map((a) => Number(a.getAttribute("aria-posinset"))));
      await new Promise((r) => setTimeout(r, 100));
      const rowAt100Ms = lastMounted();
      let catchUpFrames = 0;
      const total = Number(el.querySelector("[role=article]")?.getAttribute("aria-setsize") ?? 0);
      while (lastMounted() < total && catchUpFrames < 120) {
        await new Promise((r) => requestAnimationFrame(r));
        catchUpFrames++;
      }
      po.disconnect();
      const sorted = [...intervals].sort((a, b) => a - b);
      const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
      const median = q(0.5);
      const lastRow = lastMounted();
      return {
        rowAt100Ms,
        catchUpFrames,
        frames: intervals.length,
        tookMs: Math.round(tookMs),
        medianFrameMs: Math.round(median * 100) / 100,
        p95FrameMs: Math.round(q(0.95) * 100) / 100,
        p99FrameMs: Math.round(q(0.99) * 100) / 100,
        maxFrameMs: Math.round(sorted.at(-1)! * 100) / 100,
        // A frame took longer than one and a half refresh intervals: at least one refresh was missed.
        droppedFrames: intervals.filter((d) => d > median * 1.5).length,
        longTasks: longTasks.length,
        longestTaskMs: longTasks.length ? Math.round(Math.max(...longTasks)) : 0,
        maxRowsInPage: maxRows,
        reachedRow: lastRow,
        scrollHeightPx: el.scrollHeight,
      };
    }, FRAMES),
  );
  const after = machineState();
  const workingMarkAnimationsAfter = await markRunning();
  p2["transcriptScroll"] = { events: 5000, rows: seeded.rows, ...result, markAnimationsAfter: workingMarkAnimationsAfter, machine: { before, after, waitedForQuietMs } };
  console.log(`[p2] transcript scroll: ${JSON.stringify(p2["transcriptScroll"])}`);
  // The budget of docs/DECISIONS.md D-P2-14 (brief §7.6).
  const load = `machine CPU ${before.cpuLoadPercent} % before, ${after.cpuLoadPercent} % after, ${waitedForQuietMs} ms waited for a quiet machine`;
  expect(result.reachedRow).toBe(seeded.rows);
  expect(result.maxRowsInPage).toBeLessThanOrEqual(120);
  expect(result.droppedFrames, `dropped frames; ${load}`).toBeLessThanOrEqual(12);
  expect(result.p95FrameMs, `p95 frame; ${load}`).toBeLessThanOrEqual(20);
  expect(result.longestTaskMs, `longest task; ${load}`).toBeLessThanOrEqual(50);
  expect(await cspViolations(page)).toBe(0);
});
