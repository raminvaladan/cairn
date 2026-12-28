/**
 * Electron main (brief §3.2): small and boring. It opens one hardened window, starts and supervises the core, and
 * relays the renderer's few calls. Every hardening default is set explicitly here and listed in
 * docs/ARCHITECTURE.md §6, so a reader never has to know Electron's defaults to know what is on.
 */
import { existsSync, readdirSync, renameSync, rmdirSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, normalize, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, Notification, Tray, app, clipboard, dialog, ipcMain, nativeTheme, net, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session, shell, utilityProcess, type WebContents } from "electron";
import { BrowserDownloadAnswer, BrowserHideRequest, BrowserNavRequest, BrowserShowRequest, BrowserStateRequest, Channel, ClipboardWriteRequest, ConnectionReply, EmptyRequest, EventPayloads, PROTOCOL_VERSION, CoreStatus, NetSignalKind, PingResult, PowerSetRequest, PowerState, ScrimRequest, ThemeChoice, ThemeRequest, ThemeState, issueSummary } from "@cairn/protocol";
import { NetworkWatch } from "./network-watch.js";
import { KeepAwake } from "./keep-awake.js";
import { createLogger } from "@cairn/logging";
import { CoreSupervisor, type CoreChild } from "./core-supervisor.js";
import { StreamBatcher, createProviderHandlers, createSessionHandlers, handlePreloadRejection, handleRendererPing, isDevServer, isTrustedSender } from "./ipc.js";
import { isGitHubPage } from "./github-link.js";
import { SCHEME, callbackFromArgv, isUpForkPage, upforkOrigin } from "./upfork-link.js";
import { openUpForkSignIn } from "./signin-browser.js";
import { loadOrCreateMasterKey, SecureStorageUnavailableError } from "./secure-storage.js";
import { resolveDataDir } from "./data-dir.js";
import { signedUpdatePublisher, startUpdates } from "./updates.js";
import { UpForkUpdates, markUpForkDownload } from "./upfork-updates.js";
import { notifyWaiting, notifyWorkEnded, type NotifyDeps } from "./notify.js";
import { SCRIM_FADE_MS, WINDOW_BACKGROUND, applyTheme, scrimProgress, titleBarOverlay } from "./theme.js";
import { BrowserPanes } from "./browser-pane.js";
import { removePendingPartitions } from "./partition-cleanup.js";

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
  "media-src blob:",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

// ─── Before ready ──────────────────────────────────────────────────────────────────────────────────────────────

/** What people see: window titles, the installer, shortcuts (D-P2b-01). The app id and `cairn` command stay. */
const DISPLAY_NAME = "Cairn Code";

// The data folder is fixed, not derived from the display name (D-P2b-02, data-dir.ts): `%APPDATA%\Cairn`, a dev
// run's own `Cairn-dev`, or `--cairn-data-dir=<dir>` (tests, portable use). Set before anything opens a file in it
// (the single-instance lock and the log live there).
const dataDir = resolveDataDir(
  {
    appData: app.getPath("appData"),
    override: process.argv.find((a) => a.startsWith("--cairn-data-dir="))?.slice("--cairn-data-dir=".length),
    portableDir: process.env["PORTABLE_EXECUTABLE_DIR"],
    packaged: app.isPackaged,
  },
  {
    exists: existsSync,
    rename: renameSync,
    removeIfEmpty: (path) => {
      try {
        if (readdirSync(path).length === 0) rmdirSync(path);
      } catch {
        // Not there, or not empty: leave it.
      }
    },
  },
);
app.setPath("userData", dataDir.dir);
const returningProfile = existsSync(join(dataDir.dir, "cairn.db"));
// Windows shows a notification only for an app with an identity: the installer's appId (electron-builder.config.cjs).
if (process.platform === "win32") app.setAppUserModelId("dev.upfork.cairn");
const probeSqliteRequested = process.argv.includes("--cairn-probe-sqlite");
// `--cairn-probe-first-paint` logs one pixel of each window's first painted frame (the P2b no-flash proof).
const probeFirstPaint = process.argv.includes("--cairn-probe-first-paint");
// `--cairn-gallery` also opens the component gallery window (brief §12 P2: for review).
const galleryRequested = process.argv.includes("--cairn-gallery");
// `--cairn-downloads-dir=<dir>`: where the browser pane saves a download the person said "Save" to (tests); else the
// system's Downloads folder.
const downloadsOverride = process.argv.find((a) => a.startsWith("--cairn-downloads-dir="))?.slice("--cairn-downloads-dir=".length);
// No command-line option reads or writes a stored value (D-P4-08): keys arrive only through the typed provider
// messages, from the window.

const log = createLogger({ dir: join(app.getPath("userData"), "logs"), name: "main", src: "main" });
if (dataDir.event !== "override") log.info("data folder", dataDir);

/** The theme the person chose (System, Light, Dark), read from the core's settings before the first window. */
let themeChoice: ThemeChoice = "system";
let themeSaved = true;
/** How long the first window waits for the stored choice before it follows the system (a bounded wait). */
const THEME_WAIT_MS = 4000;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Sandbox every renderer, including any created later by mistake.
  app.enableSandbox();
  // The scheme our own pages load from: standard and secure, so 'self' in the CSP means exactly app://cairn.
  protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true } }]);
  void app.whenReady().then(onReady);
}

/**
 * P9: the sign-in's `cairn://auth/callback` link, when the operating system starts a second Cairn with it (Windows) or
 * hands it to this one (macOS). It goes to the core, which uses it only for a sign-in waiting with that `state`.
 */
let schemeLink: ((url: string) => void) | undefined;
const earlyLinks: string[] = [];
function onSchemeLink(url: string): void {
  if (schemeLink) schemeLink(url);
  else if (earlyLinks.length < 4) earlyLinks.push(url);
}
const firstLink = callbackFromArgv(process.argv);
if (firstLink) onSchemeLink(firstLink);
app.on("open-url", (event, url) => {
  event.preventDefault();
  const link = callbackFromArgv([url]);
  if (link) onSchemeLink(link);
});

app.on("second-instance", (_event, argv) => {
  const link = callbackFromArgv(argv);
  if (link) onSchemeLink(link);
  showMainWindow();
});

// ─── Every web contents, whoever creates it ────────────────────────────────────────────────────────────────────

app.on("web-contents-created", (_event, contents) => lockDown(contents));

function lockDown(contents: WebContents): void {
  // A browser pane's page has its own rules (browser-pane.ts: web pages only, new windows open in the pane); every
  // other web contents is the app's own and never navigates. The check runs at event time: a pane registers itself
  // after this event fired for it.
  const pane = (): boolean => panes?.owns(contents) ?? false;
  // No new windows, ever. Links that should open a browser arrive with a real feature (P10), through main.
  contents.setWindowOpenHandler(({ url }) => {
    log.warn("blocked window.open", { url: safeOrigin(url) });
    return { action: "deny" };
  });
  // No navigation away from the app. The app is one page; it never navigates its main frame.
  contents.on("will-navigate", (event, url) => {
    if (pane()) return;
    event.preventDefault();
    log.warn("blocked navigation", { url: safeOrigin(url) });
  });
  contents.on("will-frame-navigate", (event) => {
    if (pane()) return;
    if (!event.isMainFrame) {
      event.preventDefault();
      log.warn("blocked frame navigation", { url: safeOrigin(event.url) });
    }
  });
  contents.on("will-redirect", (event, url) => {
    if (pane()) return;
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
/** The browser panes (P10). Nothing of a pane exists until it is first opened. */
let panes: BrowserPanes | undefined;
let mainWindow: BrowserWindow | undefined;
let tray: Tray | undefined;

function showMainWindow(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Electron's Windows tray API, reviewed 2026-11-26. Windows decides whether it shows in the overflow area. */
function startTray(win: BrowserWindow, core: CoreSupervisor): void {
  if (process.platform !== "win32") return;
  try {
    tray = new Tray(app.isPackaged ? join(process.resourcesPath, "cairn-tray.ico") : join(here, "../../build/icon.ico"));
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Cairn Code", click: showMainWindow },
      { type: "separator" },
      { label: "Quit Cairn Code", click: () => app.quit() },
    ]));
    tray.on("click", showMainWindow);
    const setStatus = (count: number) => tray?.setToolTip(count > 0 ? `Cairn Code · ${count} active ${count === 1 ? "session" : "sessions"}` : "Cairn Code · Idle");
    setStatus(core.running);
    core.onRuns(setStatus);
    win.on("close", (event) => {
      if (quitting || core.running === 0 || !tray || tray.isDestroyed()) return;
      event.preventDefault();
      win.hide();
    });
    log.info("Windows tray ready");
  } catch (error) {
    tray?.destroy();
    tray = undefined;
    log.warn("Windows tray unavailable", { error });
  }
}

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
  // P11: browser storage of environments removed in an earlier run whose folder Chromium still held then.
  const pendingGone = removePendingPartitions(app.getPath("userData"));
  if (pendingGone > 0) log.info("removed browser storage left from an earlier run", { folders: pendingGone });

  // The system proxy is Chromium's resolution of Windows' settings (PAC included); the core asks for it per address.
  panes = new BrowserPanes({
    log,
    window: () => mainWindow,
    broadcast: (channel, payload) => {
      const name = channel === "state" ? Channel.browserState : channel === "download" ? Channel.browserDownloadAsk : channel === "reveal" ? Channel.browserReveal : Channel.browserDismiss;
      if (channel === "dismiss") {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.focus();
          mainWindow.webContents.send(name, payload);
        }
        return;
      }
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(name, payload);
    },
    downloadsDir: () => downloadsOverride ?? app.getPath("downloads"),
    background: () => WINDOW_BACKGROUND[nativeTheme.shouldUseDarkColors ? "dark" : "light"],
    devTools: !app.isPackaged,
  });
  const browserPanes = panes;
  supervisor = new CoreSupervisor({
    fork: forkCore,
    log,
    resolveProxy: (url) => session.defaultSession.resolveProxy(url),
    browser: (call) => browserPanes.call(call.environmentId, call.request),
  });
  supervisor.onStatus((status) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(Channel.coreStatus, CoreStatus.parse(status));
  });
  supervisor.start();
  unlockSecureStorage(supervisor);
  registerIpc(supervisor);
  watchNetwork(supervisor);

  // The chosen theme is applied before any window exists, so the first paint is already in it (D-P2b-05).
  await loadThemeChoice(supervisor);
  mainWindow = createWindow("index.html");
  startTray(mainWindow, supervisor);
  const publisher = signedUpdatePublisher();
  const updates = registerUpdateIpc();
  if (publisher && returningProfile) {
    let running = 0;
    supervisor.onRuns((count) => { running = count; });
    void startUpdates(publisher, { window: () => mainWindow, busy: () => running > 0, log })
      .catch((error: unknown) => log.warn("Cairn update setup failed", { error }));
  } else if (updates.status().state !== "disabled") {
    setTimeout(() => void updates.check(), 30_000).unref();
    setInterval(() => void updates.check(), 60 * 60_000).unref();
  }
  if (galleryRequested) createWindow("gallery.html");
  // The window paints the page's background and caption colours itself: repaint them whenever the effective theme
  // changes (Windows' setting under "System", or a new choice).
  nativeTheme.on("updated", repaintWindows);
  nativeTheme.on("updated", () => panes?.repaint());

  if (probeSqliteRequested) void runSqliteProbe(supervisor);
}

function registerUpdateIpc(): UpForkUpdates {
  const updates = new UpForkUpdates({
    cache: join(app.getPath("userData"), "upfork-updates"),
    version: app.getVersion(),
    arch: process.arch,
    kind: process.env["PORTABLE_EXECUTABLE_DIR"] ? "portable" : "setup",
    enabled: app.isPackaged && process.platform === "win32" && ["x64", "arm64", "ia32"].includes(process.arch)
      && upforkOrigin() === "https://upfork.dev",
    // Keep updater traffic off the hardened defaultSession. An in-memory
    // partition has no persisted cookies/cache and is not exposed to windows.
    fetch: (input, init) => session.fromPartition("cairn-updater").fetch(input, init),
    markAsDownloaded: markUpForkDownload,
    showFile: (path) => shell.showItemInFolder(path),
    changed: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(Channel.updateChanged, status);
    },
    log,
  });
  function trusted(event: Electron.IpcMainInvokeEvent, raw: unknown): boolean {
    return event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame
      && isTrustedSender(event.senderFrame?.url, DEV_SERVER) && EmptyRequest.safeParse(raw).success;
  }
  ipcMain.handle(Channel.updateStatus, (event, raw: unknown) => {
    if (!trusted(event, raw)) throw new Error("Not allowed");
    return updates.status();
  });
  ipcMain.handle(Channel.updateCheck, (event, raw: unknown) => {
    if (!trusted(event, raw)) throw new Error("Not allowed");
    void updates.check();
    return updates.status();
  });
  ipcMain.handle(Channel.updateReveal, async (event, raw: unknown) => {
    if (!trusted(event, raw)) throw new Error("Not allowed");
    return await updates.reveal() ? { v: PROTOCOL_VERSION, ok: true }
      : { v: PROTOCOL_VERSION, ok: false, error: "The downloaded file is unavailable. Check for updates again." };
  });
  return updates;
}

/**
 * Reads the stored theme choice through the core (the settings service lives in `@cairn/db`, which main never
 * imports) and applies it as `nativeTheme.themeSource`, so every page's `prefers-color-scheme`, every window's
 * background and its caption buttons agree. Bounded: a core that is not up in time leaves the system theme.
 */
async function loadThemeChoice(core: CoreSupervisor): Promise<void> {
  const started = performance.now();
  try {
    await core.whenReady(THEME_WAIT_MS);
    themeChoice = await core.getTheme(app.getPath("userData"));
    log.info("theme choice loaded", { choice: themeChoice, waitedMs: Math.round(performance.now() - started) });
  } catch (error) {
    log.warn("theme choice not loaded; following the system", { error, waitedMs: Math.round(performance.now() - started) });
  }
  nativeTheme.themeSource = themeChoice;
}

/** Per window: how far its caption backdrop is dimmed (0..1) and the fade in progress. */
const scrims = new WeakMap<BrowserWindow, { amount: number; timer?: NodeJS.Timeout | undefined }>();

function repaintWindows(): void {
  for (const win of BrowserWindow.getAllWindows()) applyTheme(win, nativeTheme.shouldUseDarkColors, scrims.get(win)?.amount ?? 0);
}

/**
 * Dims (or restores) the backdrop of Windows' caption buttons in step with the page's scrim, which covers the rest of
 * the top bar (D-P2b-06). Stepped about every 16 ms over the page's own fade time and curve.
 */
function fadeScrim(win: BrowserWindow, shown: boolean): void {
  const state = scrims.get(win) ?? { amount: 0 };
  scrims.set(win, state);
  if (state.timer) clearInterval(state.timer);
  const from = state.amount;
  const to = shown ? 1 : 0;
  const duration = shown ? SCRIM_FADE_MS.in : SCRIM_FADE_MS.out;
  const start = performance.now();
  const step = (): void => {
    if (win.isDestroyed()) {
      clearInterval(state.timer);
      return;
    }
    const t = (performance.now() - start) / duration;
    state.amount = from + (to - from) * scrimProgress(t, shown);
    win.setTitleBarOverlay(titleBarOverlay(nativeTheme.shouldUseDarkColors, state.amount));
    if (t >= 1) {
      clearInterval(state.timer);
      state.timer = undefined;
    }
  };
  state.timer = setInterval(step, 16);
  step();
}

function broadcastTheme(): void {
  const state = ThemeState.parse({ v: PROTOCOL_VERSION, choice: themeChoice, saved: themeSaved });
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(Channel.themeChanged, state);
}

/**
 * Loads the `safeStorage`-protected master key (creating it on first run) and gives it to the core, which receives it
 * once per process (D-P4-07). When the OS cannot encrypt, nothing is given: the core then refuses to store or use a
 * key and says why, and the rest of the app works.
 */
function unlockSecureStorage(core: CoreSupervisor): void {
  const keyPath = join(app.getPath("userData"), "secure", "master.key.enc");
  try {
    core.setMasterKey(loadOrCreateMasterKey({ safeStorage, keyPath }).toString("hex"));
    log.info("secure storage ready");
  } catch (error) {
    if (error instanceof SecureStorageUnavailableError) log.warn("secure storage unavailable; keys cannot be stored", { message: error.message });
    else log.error("secure storage could not be opened", { error });
  }
}

function hardenSession(): void {
  const ses = session.defaultSession;
  // Only the focused Cairn top frame may request audio capture.
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission === "media" && wc === mainWindow?.webContents && wc.isFocused() &&
        details.isMainFrame && isTrustedSender(details.requestingUrl, DEV_SERVER) &&
        "mediaTypes" in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio") {
      callback(true);
      return;
    }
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
    env: { ...process.env, CAIRN_LOG_DIR: join(app.getPath("userData"), "logs"), CAIRN_APP_VERSION: app.getVersion() },
  });
  return child as unknown as CoreChild;
}

/**
 * P14b: the OS's network and power signals go to the core (a change drops the calls in flight and wakes waiting
 * sessions); its connection status goes to every window; and keep-awake holds while a task runs on mains power.
 */
function watchNetwork(core: CoreSupervisor): void {
  const dir = app.getPath("userData");
  const send = (signal: NetSignalKind): void => {
    core.netSignal(signal, signal === "check" ? dir : undefined).catch((error: unknown) => log.warn("network signal not passed to the core", { signal, error }));
  };
  const watch = new NetworkWatch({ isOnline: () => net.isOnline(), send, log: (m, f) => log.info(m, f) });
  watch.start();
  powerMonitor.on("suspend", () => watch.raise("suspend"));
  powerMonitor.on("resume", () => watch.raise("resume"));
  // The same signals raised by hand (a test simulating a VPN switch or a wake): `app.emit("cairn-network", kind)`.
  (app as unknown as NodeJS.EventEmitter).on("cairn-network", (kind: unknown) => {
    const k = NetSignalKind.safeParse(kind);
    if (k.success) watch.raise(k.data);
  });
  // Each ready core learns whether the OS is online and checks the providers in use once (no model call, no key).
  core.onStatus((s) => {
    if (s.state !== "ready") return;
    if (!watch.online) send("offline");
    send("check");
  });
  core.onConnection((status) => {
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(Channel.connectionStatus, status);
  });
  const trusted = (event: Electron.IpcMainInvokeEvent): boolean => isTrustedSender(event.senderFrame?.url, DEV_SERVER);
  ipcMain.handle(Channel.getConnectionStatus, (event) => {
    if (!trusted(event)) throw new Error("Not allowed.");
    return ConnectionReply.parse({ v: PROTOCOL_VERSION, status: core.getConnection() ?? null });
  });
  ipcMain.handle(Channel.connectionCheck, async (event) => {
    if (!trusted(event)) throw new Error("Not allowed.");
    await core.netSignal("check", dir).catch((error: unknown) => log.warn("connection check failed", { error }));
    return ConnectionReply.parse({ v: PROTOCOL_VERSION, status: core.getConnection() ?? null });
  });

  // Keep awake (off by default): the person's choice is stored with the other preferences in the core.
  const awake = new KeepAwake({
    start: () => powerSaveBlocker.start("prevent-app-suspension"),
    stop: (id) => powerSaveBlocker.stop(id),
    onBattery: () => powerMonitor.isOnBatteryPower(),
    publish: (state) => {
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(Channel.powerState, PowerState.parse(state));
    },
    log: (m, f) => log.info(m, f),
  });
  core.onRuns((n) => awake.setRunning(n));
  powerMonitor.on("on-ac", () => awake.powerChanged());
  powerMonitor.on("on-battery", () => awake.powerChanged());
  core.onStatus((s) => {
    if (s.state !== "ready") return;
    core
      .sessionOp(dir, { op: "prefs" })
      .then((r) => r.op === "prefs" && awake.setOn(r.keepAwake))
      .catch((error: unknown) => log.warn("keep-awake preference not read", { error }));
  });
  ipcMain.handle(Channel.powerGet, (event) => {
    if (!trusted(event)) throw new Error("Not allowed.");
    return PowerState.parse(awake.state());
  });
  ipcMain.handle(Channel.powerSet, async (event, raw: unknown) => {
    if (!trusted(event)) throw new Error("Not allowed.");
    const r = PowerSetRequest.safeParse(raw);
    if (!r.success) throw new Error("Request rejected: it does not match the protocol.");
    await core.sessionOp(dir, { op: "prefs.set", keepAwake: r.data.keepAwake });
    return PowerState.parse(awake.setOn(r.data.keepAwake));
  });
}

function registerIpc(core: CoreSupervisor): void {
  ipcMain.handle(Channel.clipboardWrite, (event, raw: unknown) => {
    const v = PROTOCOL_VERSION;
    if (!isTrustedSender(event.senderFrame?.url, DEV_SERVER) || event.senderFrame !== event.sender.mainFrame || !event.sender.isFocused()) {
      return { v, ok: false, error: "Only the focused Cairn window can copy text." };
    }
    const request = ClipboardWriteRequest.safeParse(raw);
    if (!request.success) return { v, ok: false, error: "That text is too large to copy." };
    clipboard.writeText(request.data.text);
    return { v, ok: true };
  });
  ipcMain.handle(Channel.clipboardPaste, (event, raw: unknown) => {
    const v = PROTOCOL_VERSION;
    if (!isTrustedSender(event.senderFrame?.url, DEV_SERVER) || event.senderFrame !== event.sender.mainFrame || !event.sender.isFocused() || !EmptyRequest.safeParse(raw).success) {
      return { v, ok: false, error: "Only the focused Cairn window can paste." };
    }
    event.sender.paste();
    return { v, ok: true };
  });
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
  ipcMain.handle(Channel.getTheme, (event) => {
    if (!isTrustedSender(event.senderFrame?.url, DEV_SERVER)) throw new Error("Not allowed.");
    return ThemeState.parse({ v: PROTOCOL_VERSION, choice: themeChoice, saved: themeSaved });
  });
  ipcMain.handle(Channel.setTheme, async (event, raw: unknown) => {
    if (!isTrustedSender(event.senderFrame?.url, DEV_SERVER)) throw new Error("Not allowed.");
    const request = ThemeRequest.safeParse(raw);
    if (!request.success) {
      log.warn("rejected invalid message", { boundary: "renderer→main", channel: Channel.setTheme, issues: issueSummary(request.error) });
      throw new Error("Request rejected: it does not match the protocol.");
    }
    // Applied at once in every window (page, background, caption buttons), then stored; a failed store still applies
    // for this run and says so (`saved: false`).
    themeChoice = request.data.choice;
    nativeTheme.themeSource = themeChoice;
    repaintWindows();
    try {
      await core.setTheme(app.getPath("userData"), themeChoice);
      themeSaved = true;
    } catch (error) {
      themeSaved = false;
      log.warn("theme choice not stored", { error });
    }
    log.info("theme choice changed", { choice: themeChoice, saved: themeSaved, dark: nativeTheme.shouldUseDarkColors });
    broadcastTheme();
    return ThemeState.parse({ v: PROTOCOL_VERSION, choice: themeChoice, saved: themeSaved });
  });
  ipcMain.on(Channel.setScrim, (event, raw: unknown) => {
    if (!isTrustedSender(event.senderFrame?.url, DEV_SERVER)) return;
    const request = ScrimRequest.safeParse(raw);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (request.success && win) fadeScrim(win, request.data.shown);
  });
  const knownEnvironments = new Set<string>();
  registerBrowserIpc(knownEnvironments);
  // Provider accounts and network settings (brief §4.3, §7.2). Handlers are pure (ipc.ts) and unit-tested; the key
  // passes through `providersAdd` once and no reply carries it.
  const dir = app.getPath("userData");
  const pickedFolders = new Set<string>();
  const folderKey = (path: string): string => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  const requireFolders = async (paths: readonly string[]): Promise<void> => {
    if (paths.some((path) => !isAbsolute(path))) throw new Error("Choose a full folder path in the system folder dialog.");
    const pending = paths.map(folderKey).filter((path) => !pickedFolders.has(path));
    if (pending.length === 0) return;
    const result = await core.sessionOp(dir, { op: "environments" });
    const saved = new Set(result.op === "environments" ? result.environments.flatMap((env) => env.folders.map((folder) => folderKey(folder.path))) : []);
    if (pending.some((path) => !saved.has(path))) throw new Error("Choose that folder in the system folder dialog before using it in Cairn.");
  };
  const handlers = createProviderHandlers(
    {
      list: () => core.listProviders(dir),
      add: (input) => core.addProvider(dir, input),
      test: (accountId) => core.testProvider(dir, accountId),
      setModels: (accountId, keys) => core.setProviderModels(dir, accountId, keys),
      remove: (accountId) => core.removeProvider(dir, accountId),
      setKey: (accountId, apiKey) => core.setProviderKey(dir, accountId, apiKey),
      getNetwork: () => core.getNetwork(dir),
      setNetwork: (settings) => core.setNetwork(dir, settings),
    },
    log,
  );
  // Sessions (P7): events and outcomes reach every window through one batcher, one batch per frame or 32 KB.
  const batcher = new StreamBatcher((batch) => {
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(Channel.sessionStream, batch);
  });
  // Principle 6 (P8): a notification when work ends while the window is not in front.
  const notifyDeps: NotifyDeps = {
    anyWindowFocused: () => BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isVisible() && w.isFocused()),
    enabled: async () => {
      const r = await core.sessionOp(dir, { op: "prefs" });
      return r.op === "prefs" ? r.notify : true;
    },
    titleOf: async (sessionId) => {
      const r = await core.sessionOp(dir, { op: "list" });
      return r.op === "list" ? (r.sessions.find((s) => s.id === sessionId)?.title ?? "") : "";
    },
    show: (words, onClick) => {
      if (!Notification.isSupported()) return false;
      const n = new Notification({ title: words.title, body: words.body, silent: false });
      n.on("click", onClick);
      n.show();
      return true;
    },
    focus: () => {
      const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    },
    log: (fields) => log.info(fields["status"] === "waiting" ? "work waiting" : "work ended", fields),
  };
  core.setSessionSink({
    event: (e) => {
      if (e.type === "session.created") {
        const created = EventPayloads["session.created"].safeParse(e.payload);
        if (created.success) knownEnvironments.add(created.data.environmentId);
      }
      batcher.event(e);
      // Q1 (items 32.8, 26.4): the work really stopped for the person: a notification with the question's words.
      if (e.type === "work.waiting") {
        const w = EventPayloads["work.waiting"].safeParse(e.payload);
        if (w.success) void notifyWaiting(notifyDeps, e.sessionId, w.data);
      }
    },
    outcome: (id, o) => {
      batcher.outcome(id, o);
      void notifyWorkEnded(notifyDeps, id, o);
    },
  });
  schemeLink = (url) => {
    void core.sessionOp(dir, { op: "upfork.signin.callback", url }).then(
      (r) => log.info("cairn:// link", { used: r.op === "upfork.signin.callback" && r.handled }),
      (error: unknown) => log.warn("cairn:// link not used", { error }),
    );
  };
  for (const url of earlyLinks.splice(0)) schemeLink(url);
  const sessionHandlers = createSessionHandlers(
    {
      op: async (op) => {
        switch (op.op) {
          case "project.create":
            if (!isAbsolute(op.parent) || !pickedFolders.has(folderKey(op.parent))) throw new Error("Choose where to create the project in the system folder dialog.");
            break;
          case "github.clone":
            if (!isAbsolute(op.parent) || !pickedFolders.has(folderKey(op.parent))) throw new Error("Choose where to put the clone in the system folder dialog.");
            break;
          case "environment.save":
            await requireFolders(op.environment.folders.map((folder) => folder.path));
            break;
          case "folder.probe":
          case "knowledge.lessons.open":
            await requireFolders([op.path]);
            break;
          case "checks":
          case "checks.confirm":
            await requireFolders([op.folder]);
            break;
        }
        const result = await core.sessionOp(dir, op);
        if (result.op === "project.create" || result.op === "github.clone") pickedFolders.add(folderKey(result.path));
        if (result.op === "environment.save") knownEnvironments.add(result.environment.id);
        if (result.op === "environments") for (const env of result.environments) knownEnvironments.add(env.id);
        if (result.op === "list") for (const s of result.sessions) if (s.environmentId) knownEnvironments.add(s.environmentId);
        // P9: a sign-in that returns by `cairn://` (no loopback port could be opened) needs the scheme to reach Cairn.
        // Registered for this user only when that happens, and only for the installed app.
        if (result.op === "upfork.signin.start" && result.start.redirect === "scheme" && app.isPackaged && !app.isDefaultProtocolClient(SCHEME)) {
          log.info("cairn:// registered for the sign-in", { ok: app.setAsDefaultProtocolClient(SCHEME) });
        }
        // P11: a removed environment's browser goes with it: the pane closes and its partition is cleared.
        if (op.op === "environment.remove" && result.op === "environment.remove" && panes) {
          knownEnvironments.delete(op.environmentId);
          const gone = await panes.forget(op.environmentId, dir).catch((error: unknown) => {
            log.warn("browser storage of a removed environment not cleared", { error });
            return { cleared: false, folderGone: false };
          });
          if (!gone.cleared) result.report.problems.push("Its browser storage could not be cleared.");
        }
        return result;
      },
      run: async (run) => {
        if (run.action === "start" && !run.environmentId) await requireFolders(run.folders);
        return core.runSession(dir, run);
      },
      cancel: (sessionId) => core.cancelSession(sessionId),
      pickFolder: async () => {
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const options = { title: "Open a folder", properties: ["openDirectory" as const] };
        // Called through the module at the time of the call, so a test can stand in for the system dialog.
        const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
        const path = picked.canceled ? null : (picked.filePaths[0] ?? null);
        if (path) pickedFolders.add(folderKey(path));
        return path;
      },
      // ST1 (item 30): the core builds the file (no secret, by allowlist); main only asks where and writes it.
      exportSettings: async () => {
        const result = await core.sessionOp(dir, { op: "settings.export" });
        if (result.op !== "settings.export") throw new Error("The core did not give the settings file. Nothing was saved.");
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const options = { title: "Save Cairn's settings", defaultPath: `cairn-settings-${result.file.exportedAt.slice(0, 10)}.json`, filters: [{ name: "Cairn settings", extensions: ["json"] }] };
        const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
        if (picked.canceled || !picked.filePath) return null;
        await writeFile(picked.filePath, JSON.stringify(result.file, null, 2) + "\n", "utf8");
        log.info("settings exported", { general: Object.keys(result.file.general).length, projects: result.file.projects.length });
        return picked.filePath;
      },
      importSettings: async () => {
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const options = { title: "Read Cairn's settings from a file", properties: ["openFile" as const], filters: [{ name: "Cairn settings", extensions: ["json"] }] };
        const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
        const path = picked.canceled ? undefined : picked.filePaths[0];
        if (!path) return { path: null, applied: [], refused: [] };
        if ((await stat(path)).size > 1_000_000) throw new Error("That file is too large to be a Cairn settings file, so nothing was changed.");
        let file: unknown;
        try {
          file = JSON.parse(await readFile(path, "utf8"));
        } catch {
          throw new Error("That file is not a Cairn settings file (it is not JSON), so nothing was changed.");
        }
        const result = await core.sessionOp(dir, { op: "settings.import", file });
        if (result.op !== "settings.import") throw new Error("The core did not read the file. Nothing was changed.");
        log.info("settings imported", { applied: result.applied.length, refused: result.refused.length });
        // Main holds the theme: an imported one is applied in every window at once, as the theme control does.
        const theme = ThemeChoice.safeParse((file as { general?: Record<string, unknown> }).general?.["appearance.theme"]);
        if (result.applied.includes("appearance.theme") && theme.success) {
          themeChoice = theme.data;
          themeSaved = true;
          nativeTheme.themeSource = themeChoice;
          repaintWindows();
          broadcastTheme();
        }
        return { path, applied: result.applied, refused: result.refused };
      },
      published: (events) => {
        for (const e of events) batcher.event(e);
      },
      openExternal: async (url) => {
        const upforkPage = isUpForkPage(url);
        if (!upforkPage && !isGitHubPage(url)) throw new Error("Cairn opens only pages of the GitHub and UpFork sites from here.");
        if (upforkPage && new URL(url).pathname === "/oauth/authorize") {
          await openUpForkSignIn(new URL(url).href, (address) => shell.openExternal(address));
          return;
        }
        await shell.openExternal(url);
      },
    },
    log,
  );
  for (const [channel, handler] of [...Object.entries(handlers), ...Object.entries(sessionHandlers)]) {
    ipcMain.handle(channel, async (event, raw: unknown) => {
      if (!isTrustedSender(event.senderFrame?.url, DEV_SERVER)) {
        log.warn("rejected call from an untrusted frame", { channel });
        return { v: PROTOCOL_VERSION, ok: false, error: "Not allowed." };
      }
      return handler(raw);
    });
  }
  ipcMain.on(Channel.reportRejection, (event, raw: unknown) => {
    if (isTrustedSender(event.senderFrame?.url, DEV_SERVER)) handlePreloadRejection(raw, log);
  });
}

/** The browser pane's chrome (P10): every message parsed where it enters, from the app's own page only. */
function registerBrowserIpc(knownEnvironments: ReadonlySet<string>): void {
  const trusted = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, channel: string): boolean => {
    if (isTrustedSender(event.senderFrame?.url, DEV_SERVER)) return true;
    log.warn("rejected call from an untrusted frame", { channel });
    return false;
  };
  const invalid = (channel: string, error: Parameters<typeof issueSummary>[0]): void => log.warn("rejected invalid message", { boundary: "renderer→main", channel, issues: issueSummary(error) });
  ipcMain.on(Channel.browserShow, (event, raw: unknown) => {
    if (!trusted(event, Channel.browserShow)) return;
    const r = BrowserShowRequest.safeParse(raw);
    if (!r.success) return invalid(Channel.browserShow, r.error);
    if (!knownEnvironments.has(r.data.environmentId)) return;
    panes?.show(r.data.environmentId, r.data.bounds);
  });
  ipcMain.on(Channel.browserHide, (event, raw: unknown) => {
    if (!trusted(event, Channel.browserHide)) return;
    const r = BrowserHideRequest.safeParse(raw);
    if (!r.success) return invalid(Channel.browserHide, r.error);
    panes?.hide();
  });
  ipcMain.handle(Channel.browserNav, async (event, raw: unknown) => {
    if (!trusted(event, Channel.browserNav)) return { v: PROTOCOL_VERSION, ok: false, error: "Not allowed." };
    const r = BrowserNavRequest.safeParse(raw);
    if (!r.success || !panes) return { v: PROTOCOL_VERSION, ok: false, error: "Request rejected: it does not match the protocol." };
    if (!knownEnvironments.has(r.data.environmentId)) return { v: PROTOCOL_VERSION, ok: false, error: "This browser's environment is unavailable." };
    return { v: PROTOCOL_VERSION, ok: true, state: await panes.nav(r.data.environmentId, r.data.action, r.data.url) };
  });
  ipcMain.handle(Channel.browserGetState, (event, raw: unknown) => {
    if (!trusted(event, Channel.browserGetState)) return { v: PROTOCOL_VERSION, ok: false, error: "Not allowed." };
    const r = BrowserStateRequest.safeParse(raw);
    if (!r.success || !panes) return { v: PROTOCOL_VERSION, ok: false, error: "Request rejected: it does not match the protocol." };
    if (!knownEnvironments.has(r.data.environmentId)) return { v: PROTOCOL_VERSION, ok: false, error: "This browser's environment is unavailable." };
    return { v: PROTOCOL_VERSION, ok: true, state: panes.state(r.data.environmentId) };
  });
  ipcMain.handle(Channel.browserDownloadAnswer, (event, raw: unknown) => {
    if (!trusted(event, Channel.browserDownloadAnswer)) return { v: PROTOCOL_VERSION, ok: false, error: "Not allowed." };
    const r = BrowserDownloadAnswer.safeParse(raw);
    if (!r.success || !panes) return { v: PROTOCOL_VERSION, ok: false, error: "Request rejected: it does not match the protocol." };
    try {
      panes.answerDownload(r.data.id, r.data.save);
      return { v: PROTOCOL_VERSION, ok: true };
    } catch (error) {
      return { v: PROTOCOL_VERSION, ok: false, error: error instanceof Error ? error.message : String(error) };
    }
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
    title: page === "gallery.html" ? `${DISPLAY_NAME} · Component gallery` : DISPLAY_NAME,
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
  // Use Chromium's own selection so right-click copies exactly what Ctrl+C copies.
  win.webContents.on("context-menu", (_event, target) => {
    if (!target.frame || target.frame !== win.webContents.mainFrame || !isTrustedSender(target.frame.url, DEV_SERVER) ||
        !target.selectionText || !target.editFlags.canCopy) return;
    Menu.buildFromTemplate([{ role: "copy", label: "Copy" }]).popup({ window: win });
  });
  log.info("window created", {
    page,
    choice: themeChoice,
    dark,
    backgroundColor: WINDOW_BACKGROUND[dark ? "dark" : "light"],
    captionBackdrop: titleBarOverlay(dark).color,
  });
  win.once("ready-to-show", () => {
    if (probeFirstPaint) void logFirstPaint(win, page);
    win.show();
  });
  // S1: a page whose main thread stops answering is written down, with when it answered again, so a window that
  // "stopped answering" can be told apart from one that was only covered and not drawing.
  let unresponsiveSince = 0;
  win.on("unresponsive", () => {
    unresponsiveSince = Date.now();
    log.warn("window not responding", { page });
  });
  win.on("responsive", () => {
    log.info("window responding again", { page, afterMs: unresponsiveSince ? Date.now() - unresponsiveSince : null });
    unresponsiveSince = 0;
  });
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

/** One pixel of the page's top-left corner (page background) in the first frame it painted, before the window shows. */
async function logFirstPaint(win: BrowserWindow, page: string): Promise<void> {
  try {
    const bitmap = (await win.webContents.capturePage({ x: 1, y: 1, width: 1, height: 1 })).toBitmap();
    // toBitmap() is BGRA.
    const hex = [bitmap[2], bitmap[1], bitmap[0]].map((c) => (c ?? 0).toString(16).padStart(2, "0")).join("");
    log.info("first paint", { page, pixel: `#${hex}`, dark: nativeTheme.shouldUseDarkColors });
  } catch (error) {
    log.warn("first paint probe failed", { error });
  }
}

async function loadApp(win: BrowserWindow, page: "index.html" | "gallery.html"): Promise<void> {
  // A reloaded page starts with no scrim up.
  const scrim = scrims.get(win);
  if (scrim?.amount) {
    if (scrim.timer) clearInterval(scrim.timer);
    scrims.set(win, { amount: 0 });
    applyTheme(win, nativeTheme.shouldUseDarkColors);
  }
  try {
    await win.loadURL(DEV_SERVER ? new URL(`${page === "index.html" ? "/" : `/${page}`}`, DEV_SERVER).toString() : `${APP_ORIGIN}/${page}`);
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
// S1: a GPU or utility process that dies is written down (Chromium restarts the GPU process; a window can then fail a
// capture or stop its animations for a moment). A renderer's death is logged by its window above.
app.on("child-process-gone", (_event, details) => {
  log.warn("child process gone", { type: details.type, reason: details.reason, exitCode: details.exitCode, name: details.name ?? null });
});
// Quitting waits (briefly) for the core to stop its runs, so a command it started never outlives the app (P7).
let quitting = false;
app.on("before-quit", (event) => {
  if (quitting) return;
  quitting = true;
  tray?.destroy();
  tray = undefined;
  log.info("quitting");
  panes?.closeAll();
  if (!supervisor) return;
  event.preventDefault();
  void supervisor.shutdown().finally(() => app.quit());
});

function safeOrigin(url: string): string {
  try {
    const u = new URL(url);
    return u.origin === "null" ? `${u.protocol}…` : u.origin;
  } catch {
    return "(unparseable)";
  }
}
