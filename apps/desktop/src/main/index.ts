/**
 * Electron main (brief §3.2): small and boring. It opens one hardened window, starts and supervises the core, and
 * relays the renderer's few calls. Every hardening default is set explicitly here and listed in
 * docs/ARCHITECTURE.md §6, so a reader never has to know Electron's defaults to know what is on.
 */
import { readFile } from "node:fs/promises";
import { extname, join, normalize, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, app, ipcMain, nativeTheme, protocol, safeStorage, screen, session, utilityProcess, type WebContents } from "electron";
import { Channel, PROTOCOL_VERSION, CoreStatus, PingResult } from "@cairn/protocol";
import { createLogger } from "@cairn/logging";
import { CoreSupervisor, type CoreChild } from "./core-supervisor.js";
import { handlePreloadRejection, handleRendererPing, isDevServer, isTrustedSender } from "./ipc.js";
import { loadOrCreateMasterKey, SecureStorageUnavailableError } from "./secure-storage.js";
import { WINDOW_BACKGROUND, applyTheme, titleBarOverlay } from "./theme.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const RENDERER_DIR = join(here, "../renderer");
const PRELOAD = join(here, "../preload/index.cjs");
const CORE_ENTRY = join(here, "core.js");
/** Set by electron-vite only in `dev`; never honoured in a packaged build. */
const DEV_SERVER = !app.isPackaged ? process.env["ELECTRON_RENDERER_URL"] : undefined;
const APP_ORIGIN = "app://cairn";

/**
 * The content security policy of every page. No remote origin anywhere: scripts, styles, fonts and images come from
 * the app itself; the page may not connect, frame, or submit to anything.
 */
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

// ─── Before ready ──────────────────────────────────────────────────────────────────────────────────────────────

// `--cairn-data-dir=<dir>` puts every file the app writes under one folder (tests, portable use).
const dataDirArg = process.argv.find((a) => a.startsWith("--cairn-data-dir="))?.slice("--cairn-data-dir=".length);
if (dataDirArg) app.setPath("userData", dataDirArg);
const probeSqliteRequested = process.argv.includes("--cairn-probe-sqlite");
// `--cairn-gallery` also opens the component gallery window (brief §12 P2: for review).
const galleryRequested = process.argv.includes("--cairn-gallery");
// `--cairn-mock-events=<n>` gives the P2 frame's mock transcript n events (the 5,000-row scroll measurement). Mock data
// only; it goes away when real sessions arrive (P3/P7).
const mockEvents = Number(process.argv.find((a) => a.startsWith("--cairn-mock-events="))?.slice("--cairn-mock-events=".length));
const PAGE_QUERY = Number.isInteger(mockEvents) && mockEvents > 0 ? `?events=${mockEvents}` : "";
// Secure-storage round-trip for the P3 e2e: store `name:value`, or read `name` back and compare to `name:expected`.
// The value and the retrieved secret are never logged; only whether it was found and matched.
const secretSet = parseNameValue(flagValue("--cairn-secret-set="));
const secretGet = parseNameValue(flagValue("--cairn-secret-get="));

function flagValue(prefix: string): string | undefined {
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}
function parseNameValue(arg: string | undefined): { name: string; value: string } | undefined {
  if (!arg) return undefined;
  const colon = arg.indexOf(":");
  return colon < 0 ? { name: arg, value: "" } : { name: arg.slice(0, colon), value: arg.slice(colon + 1) };
}

const log = createLogger({ dir: join(app.getPath("userData"), "logs"), name: "main", src: "main" });

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Sandbox every renderer, including any created later by mistake.
  app.enableSandbox();
  // The scheme our own pages load from: standard and secure, so 'self' in the CSP means exactly app://cairn.
  protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true } }]);
  void app.whenReady().then(onReady);
}

app.on("second-instance", () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

// ─── Every web contents, whoever creates it ────────────────────────────────────────────────────────────────────

app.on("web-contents-created", (_event, contents) => lockDown(contents));

function lockDown(contents: WebContents): void {
  // No new windows, ever. Links that should open a browser arrive with a real feature (P10), through main.
  contents.setWindowOpenHandler(({ url }) => {
    log.warn("blocked window.open", { url: safeOrigin(url) });
    return { action: "deny" };
  });
  // No navigation away from the app. The app is one page; it never navigates its main frame.
  contents.on("will-navigate", (event, url) => {
    event.preventDefault();
    log.warn("blocked navigation", { url: safeOrigin(url) });
  });
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame) {
      event.preventDefault();
      log.warn("blocked frame navigation", { url: safeOrigin(event.url) });
    }
  });
  contents.on("will-redirect", (event, url) => {
    event.preventDefault();
    log.warn("blocked redirect", { url: safeOrigin(url) });
  });
  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
    log.warn("blocked webview");
  });
}

// ─── Ready ─────────────────────────────────────────────────────────────────────────────────────────────────────

let supervisor: CoreSupervisor | undefined;

async function onReady(): Promise<void> {
  log.info("app ready", {
    version: app.getVersion(),
    electron: process.versions.electron,
    packaged: app.isPackaged,
    dataDir: app.getPath("userData"),
  });
  Menu.setApplicationMenu(null);
  hardenSession();
  registerAppProtocol();

  supervisor = new CoreSupervisor({ fork: forkCore, log });
  supervisor.onStatus((status) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(Channel.coreStatus, CoreStatus.parse(status));
  });
  supervisor.start();
  registerIpc(supervisor);

  createWindow("index.html");
  if (galleryRequested) createWindow("gallery.html");
  // The window paints the page's background and caption colours itself: repaint them when Windows' theme changes.
  nativeTheme.on("updated", () => {
    for (const win of BrowserWindow.getAllWindows()) applyTheme(win, nativeTheme.shouldUseDarkColors);
  });

  if (probeSqliteRequested) void runSqliteProbe(supervisor);
  if (secretSet || secretGet) void runSecretRoundTrip(supervisor);
}

/**
 * The P3 secure-storage proof path: main loads the `safeStorage`-protected master key and asks the core to store or
 * read a secret with it. Logs only whether it worked and matched — never the value (brief §3.5, §5.8).
 */
async function runSecretRoundTrip(core: CoreSupervisor): Promise<void> {
  for (let i = 0; i < 100 && core.getStatus().state !== "ready"; i++) await new Promise((r) => setTimeout(r, 100));
  const dir = app.getPath("userData");
  const keyPath = join(dir, "secure", "master.key.enc");
  try {
    const keyHex = loadOrCreateMasterKey({ safeStorage, keyPath }).toString("hex");
    if (secretSet) {
      await core.setSecret(dir, keyHex, secretSet.name, secretSet.value);
      log.info("secret set done", { name: secretSet.name });
    }
    if (secretGet) {
      const result = await core.getSecret(dir, keyHex, secretGet.name);
      log.info("secret get done", { name: secretGet.name, found: result.found, matches: result.value === secretGet.value });
    }
  } catch (error) {
    if (error instanceof SecureStorageUnavailableError) {
      log.warn("secure storage unavailable; refused to store a secret", { message: error.message });
    } else {
      log.error("secret round-trip failed", { error });
    }
  }
}

function hardenSession(): void {
  const ses = session.defaultSession;
  // Every permission (camera, microphone, notifications, geolocation, clipboard read, HID, serial, …) is refused.
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    log.warn("denied permission request", { permission });
    callback(false);
  });
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_request, callback) => {
    log.warn("denied display media request");
    callback({});
  });
  // No remote content at all: every http(s) and ws(s) request from any page is cancelled, except the dev server.
  ses.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (details, callback) => {
    const allowed = DEV_SERVER !== undefined && isDevServer(details.url, DEV_SERVER);
    if (!allowed) log.warn("blocked network request", { url: safeOrigin(details.url), type: details.resourceType });
    callback({ cancel: !allowed });
  });
  if (DEV_SERVER) {
    // Vite's dev server needs an inline preamble and a socket; this relaxed policy exists only in `dev`.
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          // Vite's dev client also injects each stylesheet as a <style> element (hot reload), so dev needs inline
          // styles too. Built pages get one stylesheet file and the strict policy; this branch never runs packaged.
          "Content-Security-Policy": [
            CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
              .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
              .replace("connect-src 'none'", `connect-src ${new URL(DEV_SERVER).origin.replace("http", "ws")}`),
          ],
        },
      });
    });
  }
  // Spell checking downloads dictionaries from a Google host on first use (§7.1): off.
  ses.setSpellCheckerEnabled(false);
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

/** Serves the built renderer from inside the app at app://cairn/, with the CSP as a real response header. */
function registerAppProtocol(): void {
  protocol.handle("app", async (request) => {
    const url = new URL(request.url);
    const rel = normalize(decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)).replace(/^[\\/]+/, "");
    const file = join(RENDERER_DIR, rel);
    const inside = relative(RENDERER_DIR, file);
    if (url.host !== "cairn" || inside.startsWith("..") || isAbsolute(inside)) {
      return new Response("Not found", { status: 404 });
    }
    try {
      const body = await readFile(file);
      return new Response(body, {
        headers: {
          "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
          "Content-Security-Policy": CSP,
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Opener-Policy": "same-origin",
          "Cross-Origin-Resource-Policy": "same-origin",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

function forkCore(): CoreChild {
  const child = utilityProcess.fork(CORE_ENTRY, [], {
    serviceName: "Cairn Core",
    stdio: "ignore",
    env: { ...process.env, CAIRN_LOG_DIR: join(app.getPath("userData"), "logs") },
  });
  return child as unknown as CoreChild;
}

function registerIpc(core: CoreSupervisor): void {
  ipcMain.handle(Channel.ping, async (event, raw: unknown) => {
    if (!isTrustedSender(event.senderFrame?.url, DEV_SERVER)) {
      log.warn("rejected call from an untrusted frame", { channel: Channel.ping });
      return { v: PROTOCOL_VERSION, ok: false, error: "Not allowed." };
    }
    // Outgoing results are checked too, so the preload never receives a shape it would have to coerce.
    const result = PingResult.parse(await handleRendererPing(raw, () => core.ping(), log));
    if (result.ok && !firstPingLogged) {
      // The screen is drawn and has round-tripped to the core: the "usable" moment of the §7.4 baseline.
      firstPingLogged = true;
      log.info("first ping answered", { sinceProcessStartMs: Math.round(process.uptime() * 1000), coreRoundTripMs: result.coreRoundTripMs });
    }
    return result;
  });
  ipcMain.handle(Channel.getCoreStatus, (event) => {
    if (!isTrustedSender(event.senderFrame?.url, DEV_SERVER)) throw new Error("Not allowed.");
    return CoreStatus.parse(core.getStatus());
  });
  ipcMain.on(Channel.reportRejection, (event, raw: unknown) => {
    if (isTrustedSender(event.senderFrame?.url, DEV_SERVER)) handlePreloadRejection(raw, log);
  });
}

let rendererReloads = 0;
let firstPingLogged = false;

/** The smallest window the frame is designed for: nothing scrolls sideways down to here (brief §6.7). */
export const MIN_WINDOW = { width: 800, height: 560 } as const;

function createWindow(page: "index.html" | "gallery.html"): BrowserWindow {
  const dark = nativeTheme.shouldUseDarkColors;
  const area = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(page === "gallery.html" ? 1200 : 1280, area.width),
    height: Math.min(page === "gallery.html" ? 900 : 820, area.height),
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    show: false,
    title: page === "gallery.html" ? "Cairn · Component gallery" : "Cairn",
    // The same colour as the page in each theme, so the window never flashes white in dark mode.
    backgroundColor: WINDOW_BACKGROUND[dark ? "dark" : "light"],
    // The page draws its own top bar; Windows draws only the caption buttons over it, in the page's colours, so
    // there is no system-coloured strip above the app (a seam in dark mode).
    titleBarStyle: "hidden",
    titleBarOverlay: titleBarOverlay(dark),
    webPreferences: {
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      safeDialogs: true,
      devTools: !app.isPackaged,
    },
  });
  win.once("ready-to-show", () => win.show());
  // A renderer crash never touches the core: main reloads the page, which asks the core for its state again.
  win.webContents.on("render-process-gone", (_event, details) => {
    log.error("renderer gone", { reason: details.reason, exitCode: details.exitCode });
    if (details.reason === "clean-exit" || win.isDestroyed()) return;
    rendererReloads++;
    if (rendererReloads > 5) {
      log.error("renderer keeps crashing; not reloading again");
      return;
    }
    setTimeout(() => {
      if (!win.isDestroyed()) void loadApp(win, page);
    }, 250 * rendererReloads);
  });
  void loadApp(win, page);
  return win;
}

async function loadApp(win: BrowserWindow, page: "index.html" | "gallery.html"): Promise<void> {
  try {
    await win.loadURL(DEV_SERVER ? new URL(`${page === "index.html" ? "/" : `/${page}`}${PAGE_QUERY}`, DEV_SERVER).toString() : `${APP_ORIGIN}/${page}${PAGE_QUERY}`);
  } catch (error) {
    log.error("could not load the window", { error });
  }
}

async function runSqliteProbe(core: CoreSupervisor): Promise<void> {
  // Wait for the first hello, then ask; the core writes the full result to its own log as well.
  for (let i = 0; i < 100 && core.getStatus().state !== "ready"; i++) await new Promise((r) => setTimeout(r, 100));
  try {
    const result = await core.probeSqlite(join(app.getPath("userData"), "probe"));
    log.info("sqlite probe result", result);
  } catch (error) {
    log.error("sqlite probe failed", { error });
  }
}

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  log.info("quitting");
  supervisor?.stop();
});

function safeOrigin(url: string): string {
  try {
    const u = new URL(url);
    return u.origin === "null" ? `${u.protocol}…` : u.origin;
  } catch {
    return "(unparseable)";
  }
}
