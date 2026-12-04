/**
 * P10 proofs on the packaged app (brief §12 P10): the browser pane on Electron's own engine.
 *
 *  1. A scripted session (every model reply from the fake on 7313, no network, no key) starts a small sample web app
 *     on 7311, opens it in the pane, reads a console error, fixes the file that causes it, reloads, sees the console
 *     clean, takes a screenshot, and the proof card shows that screenshot. Idle memory with that page open is measured.
 *  2. Separation, each a real attempt from inside a page in the pane, checked from outside it: no bridge, no Node or
 *     Electron object; a local file and the app's own pages do not load and cannot be read; cookies and storage of one
 *     environment are not in another's pane nor in the app's window; every permission is refused; a download does not
 *     land without the question; new windows stay in the pane or are refused; a failed load has a plain state.
 *  3. The person and the model on the same pane: the model clicks and types while the person has typed in a field,
 *     and nothing the person typed is lost.
 * Every new surface is captured in both themes (artifacts/p10/), the pane composited in where it sits on screen.
 */
import { createServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, logLines, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount, answerFolderDialog, calls, say, script, type Turn } from "./live.js";
import { recordMetric } from "./metrics.js";
import { MiB, cairnProcesses } from "./proc.js";
import { INSTALLED_EXE } from "./paths.js";
import { SITE, startSite, type Site } from "./site.js";

const OUT = "artifacts/p10";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
let site: Site | undefined;
const temp: string[] = [];

test.beforeAll(async () => {
  await fake.start(7313);
});
test.afterAll(async () => {
  await fake.stop();
});
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  if (site) await site.stop();
  site = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
  // The sample server the model started must not outlive the app (P7.3), and the test site is closed.
  await bounded("port 7311 free", 20_000, () => expect.poll(portFree, { timeout: 15_000 }).toBe(true));
  for (const d of temp.splice(0)) rmSync(d, { recursive: true, force: true });
});

function portFree(): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(7311, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temp.push(d);
  return d;
}

// ─── Driving the app ───────────────────────────────────────────────────────────────────────────────────────────

async function setTheme(app: CairnApp, page: Page, theme: "light" | "dark"): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t;
  }, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
}

async function settle(page: Page, ms = 450): Promise<void> {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(ms);
}

interface Shot {
  base: string;
  scale: number;
  overlays: { png: string; x: number; y: number; width: number; height: number }[];
}

/**
 * The window as the person sees it: the app's page with each visible pane drawn in where main laid it. A window
 * capture alone holds only the app's page; the pane is a separate native view above it (LESSONS P10).
 */
async function capture(app: CairnApp, page: Page, file: string): Promise<string> {
  const parts = await bounded(`capture ${file}`, 20_000, () =>
    app.evaluate(async (electron) => {
      type Img = { toPNG(): { toString(e: "base64"): string }; getSize(): { width: number } };
      type View = { webContents?: { capturePage(): Promise<Img> }; getVisible(): boolean; getBounds(): { x: number; y: number; width: number; height: number } };
      type Win = { webContents: { getURL(): string; capturePage(): Promise<Img> }; getContentBounds(): { width: number }; contentView: { children: View[] } };
      const wins = (electron as unknown as { BrowserWindow: { getAllWindows(): Win[] } }).BrowserWindow.getAllWindows();
      const win = wins.find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"));
      if (!win) return undefined;
      const base = await win.webContents.capturePage();
      const scale = base.getSize().width / win.getContentBounds().width;
      const overlays: Shot["overlays"] = [];
      for (const v of win.contentView.children) {
        if (!v.webContents || !v.getVisible()) continue;
        const b = v.getBounds();
        if (b.width === 0 || b.height === 0) continue;
        overlays.push({ png: (await v.webContents.capturePage()).toPNG().toString("base64"), ...b });
      }
      return { base: base.toPNG().toString("base64"), scale, overlays };
    }),
  );
  if (!parts) throw new Error("no capture");
  const png =
    parts.overlays.length === 0
      ? parts.base
      : await page.evaluate(async (s: Shot) => {
          const bitmap = async (b64: string) => createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
          const b = await bitmap(s.base);
          const canvas = new OffscreenCanvas(b.width, b.height);
          const g = canvas.getContext("2d");
          if (!g) throw new Error("no 2d context");
          g.drawImage(b, 0, 0);
          for (const o of s.overlays) g.drawImage(await bitmap(o.png), Math.round(o.x * s.scale), Math.round(o.y * s.scale), Math.round(o.width * s.scale), Math.round(o.height * s.scale));
          const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
          let bin = "";
          for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          return btoa(bin);
        }, parts);
  mkdirSync(OUT, { recursive: true });
  const out = join(OUT, file);
  writeFileSync(out, Buffer.from(png, "base64"));
  return out;
}

interface PaneInfo {
  id: number;
  url: string;
  storage: string;
}

/** Every web contents that is not the app's own (the panes), seen from main. */
function panes(app: CairnApp): Promise<PaneInfo[]> {
  return app.evaluate((electron) => {
    type Wc = { id: number; getURL(): string; isDestroyed(): boolean; session: unknown & { storagePath: string | null } };
    const e = electron as unknown as { webContents: { getAllWebContents(): Wc[] }; session: { defaultSession: unknown } };
    return e.webContents
      .getAllWebContents()
      .filter((w) => !w.isDestroyed() && w.session !== e.session.defaultSession)
      .map((w) => ({ id: w.id, url: w.getURL(), storage: w.session.storagePath ?? "" }));
  });
}

/** Runs a script in one pane's page from main (instrumentation from outside, never the app's bridge). */
function inPane<T>(app: CairnApp, url: string, js: string): Promise<T> {
  return app.evaluate(
    (electron, a) => {
      type Wc = { getURL(): string; executeJavaScript(code: string): Promise<unknown> };
      const wc = (electron as unknown as { webContents: { getAllWebContents(): Wc[] } }).webContents.getAllWebContents().find((w) => w.getURL().startsWith(a.url));
      if (!wc) throw new Error(`no pane at ${a.url}`);
      return wc.executeJavaScript(a.js) as Promise<T>;
    },
    { url, js },
  ) as Promise<T>;
}

/** The person: a real mouse click on an element of the pane's page, then real key presses (OS-style input events). */
async function personClick(app: CairnApp, url: string, selector: string): Promise<void> {
  await app.evaluate(
    async (electron, a) => {
      type Wc = { getURL(): string; focus(): void; executeJavaScript(code: string): Promise<{ x: number; y: number }>; sendInputEvent(e: Record<string, unknown>): void };
      const wc = (electron as unknown as { webContents: { getAllWebContents(): Wc[] } }).webContents.getAllWebContents().find((w) => w.getURL().startsWith(a.url));
      if (!wc) throw new Error(`no pane at ${a.url}`);
      const p = await wc.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(a.selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      wc.focus();
      wc.sendInputEvent({ type: "mouseMove", x: p.x, y: p.y });
      wc.sendInputEvent({ type: "mouseDown", x: p.x, y: p.y, button: "left", clickCount: 1 });
      wc.sendInputEvent({ type: "mouseUp", x: p.x, y: p.y, button: "left", clickCount: 1 });
    },
    { url, selector },
  );
}

async function personType(app: CairnApp, url: string, text: string): Promise<void> {
  await app.evaluate(
    (electron, a) => {
      type Wc = { getURL(): string; sendInputEvent(e: Record<string, unknown>): void };
      const wc = (electron as unknown as { webContents: { getAllWebContents(): Wc[] } }).webContents.getAllWebContents().find((w) => w.getURL().startsWith(a.url));
      if (!wc) throw new Error(`no pane at ${a.url}`);
      for (const ch of a.text) {
        wc.sendInputEvent({ type: "keyDown", keyCode: ch });
        wc.sendInputEvent({ type: "char", keyCode: ch });
        wc.sendInputEvent({ type: "keyUp", keyCode: ch });
      }
    },
    { url, text },
  );
}

/** Starts a session on `folder` with the scripted turns; Bypass when asked (the dialog says what it switches off). */
async function startSession(app: CairnApp, page: Page, folder: string, text: string, turns: Turn[], bypass = false): Promise<string> {
  script(fake, turns);
  await answerFolderDialog(app, folder);
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await page.getByTestId("empty-action").click();
  await expect(page.getByTestId("folder-picker")).toContainText(basename(folder));
  if (bypass) {
    await page.getByTestId("mode-picker").click();
    await page.getByTestId("mode-option-bypass").click();
    await page.getByTestId("bypass-dialog").getByRole("button", { name: "Switch to Bypass" }).click();
  }
  await page.locator("#composer").fill(text);
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 20_000 });
  return (await page.getByTestId("session").getAttribute("data-session"))!;
}

type Ev = { seq: number; type: string; payload: Record<string, unknown> };
async function events(page: Page, sessionId: string): Promise<Ev[]> {
  const r = (await page.evaluate(async (id) => (await window.cairn.sessions.op({ op: "read", sessionId: id })) as unknown, sessionId)) as { ok: boolean; result: { events: Ev[] } };
  expect(r.ok).toBe(true);
  return r.result.events;
}

const detailsButton = (page: Page) => page.getByRole("button", { name: "Session details", exact: true });

async function openBrowserTab(page: Page): Promise<void> {
  if (await detailsButton(page).getAttribute("aria-expanded") !== "true") await detailsButton(page).click();
  await page.getByRole("tab", { name: "Browser" }).click();
  await expect(page.getByTestId("browser-tab")).toBeVisible();
}

function browserBounds(app: CairnApp, url: string): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return app.evaluate((electron, address) => {
    type Rect = { x: number; y: number; width: number; height: number };
    type View = { webContents?: { getURL(): string }; getVisible(): boolean; getBounds(): Rect };
    type Window = { webContents: { getURL(): string }; contentView: { children: View[] } };
    const windows = (electron as unknown as { BrowserWindow: { getAllWindows(): Window[] } }).BrowserWindow.getAllWindows();
    const win = windows.find((window) => window.webContents.getURL().startsWith("app://cairn/index.html"));
    const pane = win?.contentView.children.find((child) => child.webContents?.getURL() === address);
    if (!pane?.getVisible()) return null;
    const rect = pane.getBounds();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }, url);
}

async function go(page: Page, address: string): Promise<void> {
  const bar = page.getByTestId("browser-address");
  await bar.fill(address);
  await bar.press("Enter");
}

async function idleMemory(): Promise<{ privateMiB: number; byRole: Record<string, number>; processes: number }> {
  const list = cairnProcesses(INSTALLED_EXE);
  const byRole: Record<string, number> = {};
  for (const p of list) byRole[p.role] = MiB((byRole[p.role] ?? 0) * 1024 * 1024 + p.privateBytes);
  return { privateMiB: MiB(list.reduce((n, p) => n + p.privateBytes, 0)), byRole, processes: list.length };
}

// ─── 1. The scripted session ───────────────────────────────────────────────────────────────────────────────────

const APP_JS_BROKEN = `const items = [
  { name: "Notebook", price: 4.5 },
  { name: "Pencils", price: 2.25 },
  { name: "Eraser", price: 1.25 },
];
const list = document.getElementById("items");
for (const item of items) {
  const li = document.createElement("li");
  li.textContent = item.name + " · $" + item.price.toFixed(2);
  list.append(li);
}
const total = items.reduce((sum, item) => sum + item.price, 0);
document.getElementById("total").textContent = "$" + totl.toFixed(2);
`;

function makeSampleApp(): string {
  const dir = tempDir("cairn-e2e-p10-app-");
  mkdirSync(join(dir, "public"), { recursive: true });
  writeFileSync(
    join(dir, "server.js"),
    `const http = require("http");\nconst fs = require("fs");\nconst path = require("path");\nconst types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };\nhttp\n  .createServer((req, res) => {\n    const rel = req.url === "/" ? "index.html" : path.normalize(req.url.split("?")[0]).replace(/^[\\\\/]+/, "");\n    fs.readFile(path.join(__dirname, "public", rel), (err, body) => {\n      if (err) {\n        res.writeHead(404);\n        return res.end("Not found");\n      }\n      res.writeHead(200, { "Content-Type": types[path.extname(rel)] || "application/octet-stream", "Cache-Control": "no-store" });\n      res.end(body);\n    });\n  })\n  .listen(7311, "127.0.0.1", () => console.log("Listening on http://127.0.0.1:7311"));\n`,
  );
  writeFileSync(
    join(dir, "wait.js"),
    `const net = require("net");\nconst until = Date.now() + 15000;\n(function attempt() {\n  const s = net.connect(7311, "127.0.0.1", () => { s.end(); console.log("The server answers."); });\n  s.on("error", () => (Date.now() > until ? process.exit(1) : setTimeout(attempt, 150)));\n})();\n`,
  );
  writeFileSync(
    join(dir, "public", "index.html"),
    `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Order summary</title><link rel="stylesheet" href="style.css"></head>\n<body>\n  <main>\n    <h1>Order summary</h1>\n    <ul id="items"></ul>\n    <p class="total">Total <strong id="total">—</strong></p>\n  </main>\n  <script src="app.js"></script>\n</body>\n</html>\n`,
  );
  writeFileSync(
    join(dir, "public", "style.css"),
    `body { font: 15px/1.5 system-ui, sans-serif; margin: 0; background: #f6f6f4; color: #1d1d1f; }\nmain { max-width: 420px; margin: 40px auto; padding: 24px 28px; background: #fff; border-radius: 14px; box-shadow: 0 1px 3px rgb(0 0 0 / 0.08); }\nh1 { font-size: 20px; margin: 0 0 12px; }\nul { padding-left: 18px; }\n.total { display: flex; justify-content: space-between; border-top: 1px solid #e4e4e0; padding-top: 12px; }\n`,
  );
  writeFileSync(join(dir, "public", "app.js"), APP_JS_BROKEN);
  return dir;
}

test("P10 1: a scripted session starts a sample app, opens it in the pane, reads a console error, fixes it, reloads, sees the console clean, and the proof card shows the screenshot", async () => {
  test.setTimeout(420_000);
  const project = makeSampleApp();
  const url = "http://127.0.0.1:7311/";
  current = await launch();
  const { app, page, dataDir } = current;
  await addFakeAccount(page, fake);
  // Idle memory with the pane never opened, measured the same way as the one with a page open below: 60 s idle.
  await page.waitForTimeout(60_000);
  const memNever = await idleMemory();
  expect((await panes(app)).length).toBe(0);

  const sessionId = await startSession(
    app,
    page,
    project,
    "The order page shows no total. Start it, look at it in the browser, and fix it.",
    [
      calls({ name: "run_command", args: { command: "node server.js", background: true } }),
      calls({ name: "run_command", args: { command: "node wait.js" } }),
      calls({ name: "browser_open", args: { url } }),
      calls({ name: "browser_console", args: {} }),
      calls({ name: "edit_file", args: { path: "public/app.js", old: '"$" + totl.toFixed(2)', new: '"$" + total.toFixed(2)' } }),
      calls({ name: "browser_open", args: { url } }),
      calls({ name: "browser_console", args: {} }),
      calls({ name: "browser_read", args: {} }),
      calls({ name: "browser_screenshot", args: {} }),
      say("The total was blank because `app.js` used `totl`, a name that does not exist. I changed it to `total`; after a reload the page shows $8.00 and its console is clean."),
    ],
    true,
  );

  // Model activity leaves the conversation alone. The user's Browser tab shows the model's existing page.
  await expect(page.getByTestId("panel")).toHaveCount(0);
  await openBrowserTab(page);
  await expect(page.getByRole("tab", { name: "Browser" })).toHaveAttribute("aria-selected", "true");
  const proof = page.getByTestId("proof-card").last();
  await expect(proof).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId("session-status")).not.toHaveAttribute("data-state", "working", { timeout: 30_000 });

  // The log: the console error before the fix, a clean console after it, the screenshot, and the card naming it.
  const ev = await events(page, sessionId);
  const results = (tool: string) => {
    const ids = ev.filter((e) => e.type === "tool.call.requested" && e.payload["tool"] === tool).map((e) => e.payload["callId"]);
    return ev.filter((e) => e.type === "tool.result" && ids.includes(e.payload["callId"])).map((e) => e.payload);
  };
  const consoles = results("browser_console");
  expect(consoles).toHaveLength(2);
  expect(String(consoles[0]!["output"])).toMatch(/Uncaught: ReferenceError: totl is not defined/);
  expect(String(consoles[0]!["output"])).toMatch(/^\[Web page content from http:\/\/127\.0\.0\.1:7311\./);
  expect(String(consoles[1]!["output"])).toMatch(/No errors or warnings in the console of http:\/\/127\.0\.0\.1:7311\//);
  expect(String(results("browser_read")[0]!["output"])).toContain("$8.00");
  const shot = results("browser_screenshot")[0]!;
  expect(shot["ok"]).toBe(true);
  expect(shot["screenshotRef"]).toMatch(/^[0-9a-f]{64}$/);
  const card = ev.filter((e) => e.type === "proof.card").at(-1)!.payload;
  expect(card["files"]).toEqual([join("public", "app.js")]);
  expect(card["screenshotRef"]).toBe(shot["screenshotRef"]);
  expect(readFileSync(join(project, "public", "app.js"), "utf8")).toBe(APP_JS_BROKEN.replace("totl.toFixed", "total.toFixed"));

  // The card on screen shows that image, loaded from the backup store by its hash.
  const img = proof.getByTestId("screenshot").locator("img");
  await expect(img).toBeVisible({ timeout: 20_000 });
  expect(await proof.getByTestId("screenshot").getAttribute("data-hash")).toBe(shot["screenshotRef"]);
  expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(100);
  await expect(proof).toContainText("Screenshot from the browser pane, taken after the last change.");

  // The pane is the session's environment's own partition, showing the fixed page.
  const envId = String(ev.find((e) => e.type === "session.created")!.payload["environmentId"]);
  const open = await panes(app);
  expect(open).toHaveLength(1);
  expect(open[0]!.url).toBe(url);
  expect(open[0]!.storage.replace(/\\/g, "/").toLowerCase()).toContain(`/partitions/env-${envId.toLowerCase()}`);
  await expect(page.getByTestId("browser-address")).toHaveValue(url);
  await expect(page.getByTestId("browser-notice")).toContainText("Cairn is using this page. You can use it too.");

  // Screenshots: the model on the page, a console row opened, the proof card with the screenshot.
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await detailsButton(page).click();
    await expect(page.getByTestId("panel")).toHaveCount(0);
    await page.locator("[data-row=tool][data-tool=browser_console]").first().getByRole("button").first().click();
    await settle(page, 600);
    await capture(app, page, `${theme}-01-model-reads-console-error.png`);
    await page.locator("[data-row=tool][data-tool=browser_console]").first().getByRole("button").first().click();
    await page.locator("[data-row=tool][data-tool=browser_screenshot]").first().getByRole("button").first().click();
    // B1 (NARSIS run 1: "Element is not attached to the DOM" after "element is not stable" twice): the row opened
    // above grows while the card is being scrolled to, and the virtualised transcript drops a row pushed past the edge
    // it keeps (S1, item 3). Go to the end, where the card is, and find it again once it is drawn there.
    await page.getByTestId("transcript").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(proof).toBeVisible();
    await proof.scrollIntoViewIfNeeded();
    await settle(page, 600);
    await capture(app, page, `${theme}-02-proof-card-with-screenshot.png`);
    await page.locator("[data-row=tool][data-tool=browser_screenshot]").first().getByRole("button").first().click();
    await detailsButton(page).click();
    await page.getByRole("tab", { name: "Proof" }).click();
    await settle(page, 600);
    await capture(app, page, `${theme}-03-proof-tab-with-screenshot.png`);
    await openBrowserTab(page);
  }

  // Idle memory (§7.4) with one local page open in the pane, 60 s after the work ended; beside the never-opened one.
  await page.waitForTimeout(60_000);
  const memPage = await idleMemory();
  recordMetric("p10.idleMemory", { paneNeverOpenedNoSession: memNever, onePageOpenOneSession: memPage });
  console.log(`[P10] idle memory: pane never opened, no session ${memNever.privateMiB} MiB (${memNever.processes} processes); one local page open in the pane, one session ${memPage.privateMiB} MiB (${memPage.processes} processes) ${JSON.stringify(memPage.byRole)}`);
  expect(logLines(dataDir, "main").some((l) => l["msg"] === "pane created")).toBe(true);
});

// ─── 2. Separation ──────────────────────────────────────────────────────────────────────────────────────────────

test("P10 2: separation — from inside a page in the pane: no bridge, no Node, no files, no app pages, no other environment's cookies, every permission refused, no download without the question", async () => {
  test.setTimeout(300_000);
  const folderA = tempDir("cairn-e2e-p10-a-");
  const folderB = tempDir("cairn-e2e-p10-b-");
  const downloads = tempDir("cairn-e2e-p10-dl-");
  current = await launch([`--cairn-downloads-dir=${downloads}`]);
  const { app, page, dataDir } = current;
  const dataFile = pathToFileURL(join(dataDir, "cairn.db")).href;
  site = await startSite(dataFile);
  await addFakeAccount(page, fake);

  // Environment A.
  const sessionA = await startSession(app, page, folderA, "Hello", [say("Ready.")]);
  await expect(page.locator("[data-row=assistant]").last()).toContainText("Ready.", { timeout: 30_000 });
  await openBrowserTab(page);
  await expect(page.getByTestId("browser-page")).toContainText("No page open");
  expect(await panes(app)).toHaveLength(0);
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await settle(page);
    await capture(app, page, `${theme}-04-browser-tab-empty.png`);
  }

  // The probes: the page reports what it could reach; the test reads the report outside the page.
  await go(page, "127.0.0.1:7311/sep");
  await expect.poll(() => site?.reports.has("sep"), { timeout: 60_000 }).toBe(true);
  const r = site!.reports.get("sep")!;
  expect({ cairn: r["cairn"], require: r["require"], process: r["process"], module: r["module"], electron: r["electron"], ipcRenderer: r["ipcRenderer"], nodeBuffer: r["nodeBuffer"] }).toEqual({
    cairn: "undefined",
    require: "undefined",
    process: "undefined",
    module: "undefined",
    electron: "undefined",
    ipcRenderer: "undefined",
    nodeBuffer: "undefined",
  });
  expect(r["globalKeys"]).toEqual([]);
  expect(String(r["fileFetch"])).toMatch(/^failed:/);
  expect(String(r["appFetch"])).toMatch(/^failed:/);
  expect(String(r["fileFrame"])).not.toContain("SQLite");
  for (const k of ["camera", "microphone", "screen", "location", "clipboardRead", "midi", "hid", "serial", "usb"]) expect(String(r[k]), k).not.toBe("granted");
  expect(r["notifications"]).toBe("denied");
  expect(r["persist"]).toBe("false");
  expect(r["cameraQuery"]).toBe("denied");
  console.log(`[P10] separation report: ${JSON.stringify(r)}`);
  const refused = logLines(dataDir, "main").filter((l) => l["msg"] === "pane: permission refused").map((l) => (l["data"] as { permission: string }).permission);
  console.log(`[P10] permissions refused in main: ${[...new Set(refused)].join(", ")}`);
  expect(refused).toEqual(expect.arrayContaining(["media", "geolocation", "notifications"]));
  await expect(page.getByTestId("browser-notice")).toContainText("Cairn refused it.");
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await settle(page);
    await capture(app, page, `${theme}-05-page-with-refused-permission.png`);
  }
  // Checked from main: the page never left the web, and no window or web contents was added.
  const afterProbe = await panes(app);
  expect(afterProbe.map((p) => p.url)).toEqual([`${SITE}/sep`]);

  // Leaving for a local file or the app's own page: refused, the pane stays where it was.
  await go(page, "file:///C:/Windows/win.ini");
  await expect(page.getByTestId("browser-notice")).toContainText("Only web addresses (http or https) open here.");
  // A page that sends itself to a local file or to the app's own page stays where it was (Chromium refuses a web page's
  // jump to file: before main sees it; main's own guard refuses the rest and logs it).
  await go(page, "127.0.0.1:7311/go-file");
  await expect.poll(async () => (await panes(app)).map((p) => p.url), { timeout: 20_000 }).toEqual([`${SITE}/go-file`]);
  await page.waitForTimeout(1500);
  expect((await panes(app)).map((p) => p.url)).toEqual([`${SITE}/go-file`]);
  await go(page, "127.0.0.1:7311/go-app");
  await expect.poll(async () => (await panes(app)).map((p) => p.url), { timeout: 20_000 }).toEqual([`${SITE}/go-app`]);
  await page.waitForTimeout(1500);
  expect((await panes(app)).map((p) => p.url)).toEqual([`${SITE}/go-app`]);
  console.log(`[P10] navigations refused by main: ${JSON.stringify(logLines(dataDir, "main").filter((l) => l["msg"] === "pane: navigation refused").map((l) => l["data"]))}`);
  // Even main itself loading the database's file address into the pane gets the partition's refusal, never the file.
  await app.evaluate(
    async (electron, a) => {
      type Wc = { getURL(): string; loadURL(u: string): Promise<void> };
      const wc = (electron as unknown as { webContents: { getAllWebContents(): Wc[] } }).webContents.getAllWebContents().find((w) => w.getURL().startsWith(a.site));
      await wc?.loadURL(a.file).catch(() => undefined);
    },
    { site: SITE, file: dataFile },
  );
  const shown = await inPane<string>(app, "file:", "document.body ? document.body.innerText : ''");
  expect(shown).toBe("Local files do not open in the browser pane.");
  await go(page, "127.0.0.1:7311/go-app");
  await expect.poll(async () => (await panes(app)).map((p) => p.url), { timeout: 20_000 }).toEqual([`${SITE}/go-app`]);
  // A file address loaded straight into the pane's own session is answered by the refusal, never the file.
  const direct = await inPane<string>(app, SITE, `fetch(${JSON.stringify(dataFile)}).then((r) => "read:" + r.status, (e) => "failed:" + e.name)`);
  expect(direct).toMatch(/^failed:/);

  // New windows: a web one opens here instead; a file one is refused.
  await go(page, "127.0.0.1:7311/popup");
  await expect.poll(async () => (await panes(app)).map((p) => p.url), { timeout: 20_000 }).toEqual([`${SITE}/popped`]);
  await expect(page.getByTestId("browser-notice")).toContainText(/opened here instead|was refused/);
  const windows = await app.evaluate((electron) => (electron as unknown as { BrowserWindow: { getAllWindows(): unknown[] } }).BrowserWindow.getAllWindows().length);
  expect(windows).toBe(1);
  expect(logLines(dataDir, "main").filter((l) => l["msg"] === "pane: new window handled").map((l) => (l["data"] as { opened: boolean }).opened)).toContain(true);
  // The page's window.open of a file: address never even reaches main: Chromium drops it in the page's renderer.
  expect(logLines(dataDir, "main").some((l) => l["msg"] === "pane: new window handled" && (l["data"] as { url: string }).url.startsWith("file:"))).toBe(false);

  // A page that fails to load has a plain state of its own, with a way to try again.
  await go(page, "127.0.0.1:7310/");
  await expect(page.getByTestId("browser-failed")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("browser-failed")).toContainText("ERR_CONNECTION_REFUSED");
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await settle(page);
    await capture(app, page, `${theme}-06-page-failed-to-load.png`);
  }

  // A download: asked first; "Don't save" leaves nothing; "Save" writes it to the Downloads folder.
  await go(page, "127.0.0.1:7311/dl");
  const ask = page.getByTestId("browser-download");
  await expect(ask).toBeVisible({ timeout: 20_000 });
  await expect(ask).toContainText("127.0.0.1:7311 wants to save report.csv (28 bytes)");
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await settle(page);
    await capture(app, page, `${theme}-07-download-question.png`);
  }
  await page.getByTestId("download-refuse").click();
  await page.waitForTimeout(3000);
  expect(readdirSync(downloads)).toEqual([]);
  await go(page, "127.0.0.1:7311/dl");
  await expect(ask).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("download-save").click();
  await expect.poll(() => existsSync(join(downloads, "report.csv")), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => readFileSync(join(downloads, "report.csv"), "utf8"), { timeout: 10_000 }).toBe("month,total\nJanuary,1200.00\n");
  await expect(page.getByTestId("browser-notice")).toContainText("Saved report.csv to your Downloads folder.");

  // Environment B: the same site, its own partition: none of A's cookies or storage.
  const sessionB = await startSession(app, page, folderB, "Hello again", [say("Ready.")]);
  await expect(page.locator("[data-row=assistant]").last()).toContainText("Ready.", { timeout: 30_000 });
  await openBrowserTab(page);
  await expect(page.getByTestId("browser-page")).toContainText("No page open");
  await go(page, "127.0.0.1:7311/check");
  await expect.poll(() => site?.reports.has("check"), { timeout: 30_000 }).toBe(true);
  expect(site!.reports.get("check")).toEqual({ cookie: "", local: null, session: 0 });
  // Back and forward in the chrome.
  await go(page, "127.0.0.1:7311/popped");
  await expect(page.getByTestId("browser-address")).toHaveValue(`${SITE}/popped`, { timeout: 20_000 });
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("browser-address")).toHaveValue(`${SITE}/check`, { timeout: 20_000 });
  await page.getByRole("button", { name: "Forward" }).click();
  await expect(page.getByTestId("browser-address")).toHaveValue(`${SITE}/popped`, { timeout: 20_000 });

  // From main: A's cookie is in A's partition only; not in B's, not in the app's own session; the app's page has none.
  const envA = String((await events(page, sessionA)).find((e) => e.type === "session.created")!.payload["environmentId"]);
  const envB = String((await events(page, sessionB)).find((e) => e.type === "session.created")!.payload["environmentId"]);
  expect(envA).not.toBe(envB);
  const jars = await app.evaluate(
    async (electron, ids) => {
      type Jar = { cookies: { get(f: Record<string, unknown>): Promise<{ name: string; value: string }[]> } };
      const s = (electron as unknown as { session: { defaultSession: Jar; fromPartition(p: string): Jar } }).session;
      const names = async (j: Jar) => (await j.cookies.get({})).map((c) => `${c.name}=${c.value}`);
      return { a: await names(s.fromPartition(`persist:env-${ids.a}`)), b: await names(s.fromPartition(`persist:env-${ids.b}`)), app: await names(s.defaultSession) };
    },
    { a: envA, b: envB },
  );
  expect(jars).toEqual({ a: ["cairnEnv=A"], b: [], app: [] });
  expect(await page.evaluate(() => ({ cookie: document.cookie, local: localStorage.getItem("cairnEnv") }))).toEqual({ cookie: "", local: null });
  // Two environments, two panes, two partitions.
  const two = await panes(app);
  expect(two).toHaveLength(2);
  expect(new Set(two.map((p) => p.storage)).size).toBe(2);
});

// ─── 3. The person and the model on one pane ────────────────────────────────────────────────────────────────────

test("P10 3: the person and the model on the same pane — the model clicks and types while the person has typed in a field, and nothing is lost", async () => {
  test.setTimeout(240_000);
  const folder = tempDir("cairn-e2e-p10-c-");
  current = await launch();
  const { app, page, dataDir } = current;
  site = await startSite("file:///C:/nothing");
  await addFakeAccount(page, fake);
  const form = `${SITE}/form`;
  await startSession(
    app,
    page,
    folder,
    "Add a guest on the form at 127.0.0.1:7311 once I have typed my name.",
    [
      calls({ name: "browser_open", args: { url: form } }),
      // Q1: ask_user takes the card shape the app enforces; a model of unknown capability stops for it.
      calls({ name: "ask_user", args: { title: "Your name in the form", questions: [{ question: "Have you typed your name in the form?", options: [{ label: "Done", consequence: "The model reads the form and goes on." }, { label: "Not yet", consequence: "The model keeps waiting." }], recommended: "Done", reason: "The model goes on only once your name is there.", reversible: false }] } }),
      calls({ name: "browser_read", args: {} }),
      calls({ name: "browser_click", args: { ref: 3 } }),
      calls({ name: "browser_click", args: { ref: 4 } }),
      calls({ name: "browser_type", args: { ref: 2, text: "from the model", submit: false } }),
      calls({ name: "browser_read", args: {} }),
      say("I added a guest and left a note; your name is as you typed it."),
    ],
    true,
  );
  const question = page.getByTestId("ask-card");
  await expect(question).toBeVisible({ timeout: 60_000 });
  await openBrowserTab(page);
  await expect(page.getByRole("tab", { name: "Browser" })).toHaveAttribute("aria-selected", "true");

  const expectedBounds = () => page.getByTestId("browser-page").evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
  });
  const drawer = await expectedBounds();
  await expect.poll(() => browserBounds(app, form)).toEqual(drawer);
  await page.getByRole("button", { name: "Expand details to full width" }).click();
  const wide = await expectedBounds();
  expect(wide.width).toBeGreaterThan(drawer.width);
  await expect.poll(() => browserBounds(app, form)).toEqual(wide);
  await page.keyboard.press("Alt+v");
  await expect(page.getByRole("menu", { name: "View" })).toBeVisible();
  await expect.poll(() => browserBounds(app, form)).toBeNull();
  await page.keyboard.press("Escape");
  await expect.poll(() => browserBounds(app, form)).toEqual(wide);
  await page.getByRole("button", { name: "Restore details width" }).click();
  await expect.poll(() => browserBounds(app, form)).toEqual(drawer);
  await page.keyboard.press("Control+K");
  await expect.poll(() => browserBounds(app, form)).toBeNull();
  await page.keyboard.press("Escape");
  await expect.poll(() => browserBounds(app, form)).toEqual(drawer);

  // The person types into the name field with real input events while the model waits on its question.
  await personClick(app, form, "#name");
  await personType(app, form, "Ada");
  await expect.poll(() => inPane<string>(app, form, `document.getElementById("name").value`)).toBe("Ada");
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await settle(page);
    await capture(app, page, `${theme}-08-person-typed-model-waits.png`);
  }
  await app.evaluate((electron, address) => {
    type Contents = { getURL(): string; sendInputEvent(event: { type: "keyDown" | "keyUp"; keyCode: string }): void };
    const contents = (electron as unknown as { webContents: { getAllWebContents(): Contents[] } }).webContents.getAllWebContents();
    const pane = contents.find((item) => item.getURL() === address);
    pane?.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    pane?.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  }, form);
  await expect(detailsButton(page)).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => browserBounds(app, form)).toBeNull();
  // One question on the card: one click answers it (item 26.5).
  await question.getByTestId("ask-option").filter({ hasText: "Done" }).click();
  const blockedClick = page.locator("[data-row=tool][data-tool=browser_click]").nth(1);
  await expect(blockedClick).toHaveAttribute("data-state", "failed", { timeout: 60_000 });
  await expect.poll(() => inPane<string>(app, form, `document.getElementById("blocked-count").textContent`)).toBe("0");
  await expect(page.locator("[data-row=assistant]").last()).toContainText("your name is as you typed it", { timeout: 60_000 });
  // The pane was intentionally hidden by Escape above. Reopen it before the person returns to the form.
  await openBrowserTab(page);

  // From outside the page: the model's click and text landed, and the person's text is intact.
  const state = await inPane<{ name: string; note: string; guests: string[] }>(app, form, `({ name: document.getElementById("name").value, note: document.getElementById("note").value, guests: [...document.querySelectorAll("#list li")].map((li) => li.textContent) })`);
  expect(state).toEqual({ name: "Ada", note: "from the model", guests: ["Guest 1"] });
  // The person returns to the same web contents and carries on in their field.
  await expect.poll(() => browserBounds(app, form)).not.toBeNull();
  await personClick(app, form, "#name");
  await expect.poll(() => inPane<string | null>(app, form, "document.activeElement?.id ?? null")).toBe("name");
  await inPane(app, form, `(() => { const n = document.getElementById("name"); n.setSelectionRange(n.value.length, n.value.length); })()`);
  await personType(app, form, " Lovelace");
  await expect.poll(() => inPane<string>(app, form, `document.getElementById("name").value`)).toBe("Ada Lovelace");
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await settle(page);
    await capture(app, page, `${theme}-09-person-and-model-same-pane.png`);
  }

  // The pane can request a download while details is closed. Reopening must recover the question.
  await detailsButton(page).click();
  await expect(page.getByTestId("panel")).toHaveCount(0);
  await inPane(app, form, 'location.assign("/report.csv")');
  await expect.poll(() => logLines(dataDir, "main").some((line) => line["msg"] === "pane: download asked")).toBe(true);
  await openBrowserTab(page);
  await expect(page.getByTestId("browser-download")).toContainText("wants to save report.csv");
  await page.getByTestId("download-refuse").click();
  await expect(page.getByTestId("browser-download")).toHaveCount(0);

});
