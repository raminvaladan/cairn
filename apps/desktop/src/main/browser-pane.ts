/**
 * The browser pane (brief §5.9, P10): one `WebContentsView` per environment, on Electron's own engine, laid over the
 * Browser tab's page area in the main window. The person and the model drive the same view.
 *
 * Separation, each line a defence of docs/THREAT-MODEL.md:
 *  - B1: every environment has its own persistent partition (`persist:env-<id>`): its own cookies, storage and cache,
 *    apart from every other environment and from the app's own (default) session.
 *  - B2: the view has **no preload**, context isolation, the sandbox, no Node anywhere, no `<webview>`: the page is an
 *    ordinary web page. It cannot reach `window.cairn`, main, the core or the bridge's IPC channels (main also refuses
 *    every IPC call whose sender is not the app's own page, `isTrustedSender`).
 *  - B3: only http(s) loads, in the main frame and in sub-frames; `file:` is answered with a refusal by the partition's
 *    own protocol handler, and the app's `app://` pages are not served in a pane's partition at all.
 *  - B4: every permission request and check is refused (camera, microphone, location, notifications, clipboard read,
 *    MIDI, HID, serial, USB, screen capture, …), and each refusal is said once on the chrome.
 *  - B5: a download is stopped before a byte is saved and asked about; only a "Save" downloads it again, into the
 *    Downloads folder.
 *  - New windows: an http(s) one opens in this pane instead (said on the chrome); any other is refused.
 *
 * Nothing exists until the pane is first opened: no view, no partition, no debugger (the §7.4 idle budget).
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, parse as parsePath } from "node:path";
import { BrowserWindow, WebContentsView, session as electronSession, type Session, type WebContents } from "electron";
import { PROTOCOL_VERSION, type BrowserDownloadAsk, type BrowserReply, type BrowserRequest, type BrowserState, type PaneBounds } from "@cairn/protocol";
import type { Logger } from "@cairn/logging";
import { Ring, consoleText, networkText, normalizeTyped, pageText, paneMayLoad, partitionFor, safeFileName, type AxNode, type ConsoleEntry, type RequestEntry } from "./browser-text.js";
import { partitionFolder, removePartitionFolder } from "./partition-cleanup.js";

export interface PaneDeps {
  log: Logger;
  /** The main window, where panes are laid over the page. */
  window: () => BrowserWindow | undefined;
  /** Sends one message to every app window (state, the download question, reveal, dismiss). */
  broadcast: (channel: "state" | "download" | "reveal" | "dismiss", payload: BrowserState | BrowserDownloadAsk | { v: 1; environmentId: string }) => void;
  /** Where a download the person said "Save" to is written. */
  downloadsDir: () => string;
  /** The page background of the current theme, shown before a page paints its own. */
  background: () => string;
  /** Packaged builds give the page no DevTools. */
  devTools: boolean;
}

/** Permissions are refused; these words name the common ones on the chrome. */
const PERMISSION_WORDS: Record<string, string> = {
  media: "the camera or microphone",
  geolocation: "your location",
  notifications: "notifications",
  "clipboard-read": "reading the clipboard",
  "clipboard-sanitized-write": "writing to the clipboard",
  midi: "MIDI devices",
  midiSysex: "MIDI devices",
  pointerLock: "locking the pointer",
  fullscreen: "full screen",
  openExternal: "opening another app",
  "display-capture": "capturing the screen",
  hid: "HID devices",
  serial: "serial ports",
  usb: "USB devices",
  "idle-detection": "idle detection",
  "window-management": "window placement",
  "storage-access": "storage access",
  "persistent-storage": "keeping its data permanently",
  "speaker-selection": "choosing a speaker",
  "keyboardLock": "locking the keyboard",
};

const DEFAULT_SIZE = { width: 960, height: 720 };
const LOAD_TIMEOUT_MS = 30_000;

class Pane {
  readonly view: WebContentsView;
  readonly wc: WebContents;
  readonly console = new Ring<ConsoleEntry>(300);
  readonly network = new Ring<RequestEntry>(400);
  readonly #requests = new Map<string, RequestEntry>();
  refs = new Map<number, number>();
  failed: BrowserState["failed"] = null;
  notice: string | null = null;
  actor: BrowserState["actor"] = null;
  attached = false;
  #documentStatus: number | undefined;

  constructor(
    readonly environmentId: string,
    readonly ses: Session,
    private readonly deps: PaneDeps,
    private readonly changed: (pane: Pane) => void,
  ) {
    this.view = new WebContentsView({
      webPreferences: {
        partition: partitionFor(environmentId),
        // B2: an ordinary web page. No preload, no Node, isolated and sandboxed.
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        experimentalFeatures: false,
        navigateOnDragDrop: false,
        spellcheck: false,
        safeDialogs: true,
        devTools: deps.devTools,
      },
    });
    this.wc = this.view.webContents;
    this.view.setBackgroundColor(deps.background());
    this.view.setBounds({ x: 0, y: 0, ...DEFAULT_SIZE });
    this.view.setVisible(false);
    this.#guard();
    this.#watch();
  }

  #note(text: string): void {
    this.notice = text;
    this.changed(this);
  }

  /** Navigation, frames, new windows and webviews: web pages only (B3), and nothing leaves the pane. */
  #guard(): void {
    const wc = this.wc;
    wc.setWindowOpenHandler(({ url }) => {
      if (paneMayLoad(url) && url !== "about:blank") {
        this.#note("The page tried to open a new window; it opened here instead.");
        setTimeout(() => void wc.loadURL(url).catch(() => undefined), 0);
      } else {
        this.#note("The page tried to open a new window that is not a web page; it was refused.");
      }
      this.deps.log.warn("pane: new window handled", { url: originOf(url), opened: paneMayLoad(url) });
      return { action: "deny" };
    });
    const refuse = (event: { preventDefault(): void }, url: string, what: string): void => {
      if (paneMayLoad(url)) return;
      event.preventDefault();
      this.#note(`The page tried to ${what} ${schemeOf(url)} address; only web pages load here.`);
      this.deps.log.warn("pane: navigation refused", { url: originOf(url), what });
    };
    wc.on("will-navigate", (e, url) => refuse(e, url, "go to a"));
    wc.on("will-redirect", (e, url) => refuse(e, url, "redirect to a"));
    wc.on("will-frame-navigate", (e) => refuse(e, e.url, e.isMainFrame ? "go to a" : "load a frame from a"));
    wc.on("will-attach-webview", (e) => e.preventDefault());
  }

  #watch(): void {
    const wc = this.wc;
    const changed = (): void => this.changed(this);
    wc.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.isAutoRepeat || input.alt || input.meta || input.shift) return;
      if (input.key === "Escape" || (input.control && input.key.toLowerCase() === "j")) {
        event.preventDefault();
        this.deps.broadcast("dismiss", { v: PROTOCOL_VERSION, environmentId: this.environmentId });
      }
    });
    wc.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      // A new document: its console and requests start empty, the old [numbers] stop working.
      this.console.clear();
      this.network.clear();
      this.#requests.clear();
      this.refs.clear();
      this.#documentStatus = undefined;
      this.failed = null;
      changed();
    });
    wc.on("did-fail-load", (_e, code, description, url, isMainFrame) => {
      // -3 is ERR_ABORTED: a navigation replaced by another, not a failure to show.
      if (!isMainFrame || code === -3) return;
      this.failed = { code, description: description || "The page could not be loaded.", url };
      changed();
    });
    wc.on("render-process-gone", (_e, d) => {
      this.failed = { code: -1, description: `The page stopped (${d.reason}).`, url: wc.getURL() };
      changed();
    });
    for (const ev of ["did-start-loading", "did-stop-loading", "did-navigate", "did-navigate-in-page", "page-title-updated"] as const) wc.on(ev as "did-stop-loading", changed);

    // The model's eyes: console errors, uncaught exceptions and requests come over the DevTools protocol, attached
    // from main (the page cannot see or reach it).
    try {
      wc.debugger.attach("1.3");
    } catch (error) {
      this.deps.log.error("pane: debugger not attached", { error });
      return;
    }
    wc.debugger.on("message", (_e, method, params: Record<string, unknown>) => this.#cdp(method, params));
    wc.debugger.on("detach", (_e, reason) => this.deps.log.warn("pane: debugger detached", { reason }));
    for (const domain of ["Runtime.enable", "Log.enable", "Network.enable"]) void wc.debugger.sendCommand(domain).catch((error: unknown) => this.deps.log.warn("pane: domain not enabled", { domain, error }));
  }

  #cdp(method: string, p: Record<string, unknown>): void {
    switch (method) {
      case "Runtime.consoleAPICalled": {
        const type = String(p["type"]);
        if (type !== "error" && type !== "warning" && type !== "assert") return;
        const args = (p["args"] as { value?: unknown; description?: string; type?: string }[] | undefined) ?? [];
        const text = args.map((a) => (a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : (a.description ?? a.type ?? ""))).join(" ");
        const frame = (p["stackTrace"] as { callFrames?: { url?: string; lineNumber?: number }[] } | undefined)?.callFrames?.[0];
        this.console.push({ level: type === "warning" ? "warning" : "error", text, source: frame?.url ? `${shortUrl(frame.url)}:${(frame.lineNumber ?? 0) + 1}` : "", at: Date.now() });
        return;
      }
      case "Runtime.exceptionThrown": {
        const d = p["exceptionDetails"] as { text?: string; exception?: { description?: string }; url?: string; lineNumber?: number } | undefined;
        const text = d?.exception?.description ?? d?.text ?? "Uncaught exception";
        this.console.push({ level: "error", text: `Uncaught: ${text}`, source: d?.url ? `${shortUrl(d.url)}:${(d.lineNumber ?? 0) + 1}` : "", at: Date.now() });
        return;
      }
      case "Log.entryAdded": {
        const e = p["entry"] as { level?: string; text?: string; url?: string; source?: string } | undefined;
        if (!e || (e.level !== "error" && e.level !== "warning")) return;
        this.console.push({ level: e.level === "warning" ? "warning" : "error", text: e.text ?? "", source: e.url ? shortUrl(e.url) : (e.source ?? ""), at: Date.now() });
        return;
      }
      case "Network.requestWillBeSent": {
        const r = p["request"] as { url?: string; method?: string } | undefined;
        const id = String(p["requestId"]);
        if (!r?.url || r.url.startsWith("data:")) return;
        const entry: RequestEntry = { id, method: r.method ?? "GET", url: r.url, type: String(p["type"] ?? "") };
        this.#requests.set(id, entry);
        this.network.push(entry);
        return;
      }
      case "Network.responseReceived": {
        const e = this.#requests.get(String(p["requestId"]));
        const status = (p["response"] as { status?: number } | undefined)?.status;
        if (e && typeof status === "number") e.status = status;
        if (p["type"] === "Document" && typeof status === "number") this.#documentStatus = status;
        return;
      }
      case "Network.loadingFailed": {
        const e = this.#requests.get(String(p["requestId"]));
        if (e) e.failed = String(p["errorText"] ?? "failed");
        return;
      }
      default:
        return;
    }
  }

  state(): BrowserState {
    const wc = this.wc;
    return {
      v: PROTOCOL_VERSION,
      environmentId: this.environmentId,
      opened: true,
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      failed: this.failed,
      notice: this.notice,
      actor: this.actor,
    };
  }

  /** Loads an address and waits for it (bounded); the answer says how it went in words. */
  async open(url: string): Promise<{ ok: boolean; text: string }> {
    this.failed = null;
    this.notice = null;
    try {
      await withTimeout(this.wc.loadURL(url), LOAD_TIMEOUT_MS, "The page did not finish loading within 30 s.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed = this.failed as BrowserState["failed"];
      return { ok: false, text: `Could not open ${url}: ${failed ? `${failed.description} (${failed.code})` : message.split("\n")[0]}` };
    }
    const status = this.#documentStatus;
    return {
      ok: status === undefined || status < 400,
      text: `Opened ${this.wc.getURL()}${status !== undefined ? ` (HTTP ${status})` : ""}, titled ${JSON.stringify(this.wc.getTitle())}. Use browser_read to see it, browser_console for its errors.`,
    };
  }

  async read(): Promise<{ ok: boolean; text: string }> {
    const { nodes } = (await this.wc.debugger.sendCommand("Accessibility.getFullAXTree")) as { nodes: AxNode[] };
    const page = pageText(nodes);
    this.refs = page.refs;
    const head = `Page ${JSON.stringify(this.wc.getTitle())} at ${this.wc.getURL()}${this.wc.isLoading() ? " (still loading)" : ""}. Elements you can act on have a [number].`;
    return { ok: true, text: `${head}\n${page.text || "(The page has no readable content.)"}` };
  }

  #node(ref: number): number | undefined {
    return this.refs.get(ref);
  }

  async click(ref: number): Promise<{ ok: boolean; text: string }> {
    const backendNodeId = this.#node(ref);
    if (backendNodeId === undefined) return { ok: false, text: `There is no element [${ref}]. Call browser_read again: numbers change when the page changes.` };
    const d = this.wc.debugger;
    try {
      await d.sendCommand("DOM.scrollIntoViewIfNeeded", { backendNodeId });
      const { quads } = (await d.sendCommand("DOM.getContentQuads", { backendNodeId })) as { quads: number[][] };
      const q = quads[0];
      if (!q || q.length < 8) return { ok: false, text: `Element [${ref}] is not visible on the page, so it was not clicked.` };
      const x = (q[0]! + q[2]! + q[4]! + q[6]!) / 4;
      const y = (q[1]! + q[3]! + q[5]! + q[7]!) / 4;
      const hit = (await d.sendCommand("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) })) as { backendNodeId?: number };
      if (hit.backendNodeId === undefined) {
        return { ok: false, text: `Could not verify the mouse target for [${ref}]. Call browser_read to refresh the page.` };
      }
      if (hit.backendNodeId !== backendNodeId && !(await this.#containsHit(backendNodeId, hit.backendNodeId))) {
        return { ok: false, text: `Click on [${ref}] was not sent: another visible element intercepts its center. Call browser_read to refresh the page and choose the visible target.` };
      }
      const before = this.wc.getURL();
      await d.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await d.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await d.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      await this.#settle();
      const after = this.wc.getURL();
      return { ok: true, text: `Mouse input was sent to [${ref}]; whether the page action took effect is unverified.${after !== before ? ` The page navigated to ${after}.` : ""} Call browser_read to check the result.` };
    } catch (error) {
      return { ok: false, text: `Could not click [${ref}]: ${firstLine(error)}. Call browser_read again.` };
    }
  }

  async #containsHit(targetId: number, hitId: number): Promise<boolean> {
    const d = this.wc.debugger;
    const objectGroup = `cairn-click-hit-${crypto.randomUUID()}`;
    try {
      const target = (await d.sendCommand("DOM.resolveNode", { backendNodeId: targetId, objectGroup })) as { object: { objectId?: string } };
      const hit = (await d.sendCommand("DOM.resolveNode", { backendNodeId: hitId, objectGroup })) as { object: { objectId?: string } };
      if (!target.object.objectId || !hit.object.objectId) throw new Error("The page no longer exposes the requested target");
      const checked = (await d.sendCommand("Runtime.callFunctionOn", {
        objectId: target.object.objectId,
        arguments: [{ objectId: hit.object.objectId }],
        functionDeclaration: `function (hit) {
          let node = hit;
          for (let depth = 0; node && depth < 128; depth++) {
            if (node === this) return true;
            node = node.parentNode || node.host;
          }
          return node ? null : false;
        }`,
        returnByValue: true,
      })) as { result: { value?: boolean } };
      if (typeof checked.result.value !== "boolean") throw new Error("The page could not verify the requested target");
      return checked.result.value;
    } finally {
      await d.sendCommand("Runtime.releaseObjectGroup", { objectGroup }).catch(() => undefined);
    }
  }

  async type(ref: number, text: string, submit: boolean): Promise<{ ok: boolean; text: string }> {
    const backendNodeId = this.#node(ref);
    if (backendNodeId === undefined) return { ok: false, text: `There is no field [${ref}]. Call browser_read again: numbers change when the page changes.` };
    const d = this.wc.debugger;
    try {
      await d.sendCommand("DOM.scrollIntoViewIfNeeded", { backendNodeId });
      await d.sendCommand("DOM.focus", { backendNodeId });
      if (text) await d.sendCommand("Input.insertText", { text });
      if (submit) {
        await d.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
        await d.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
        await this.#settle();
      }
      return { ok: true, text: `Typed ${text.length} character${text.length === 1 ? "" : "s"} into [${ref}]${submit ? " and pressed Enter" : ""}.` };
    } catch (error) {
      return { ok: false, text: `Could not type into [${ref}]: ${firstLine(error)}. Call browser_read again.` };
    }
  }

  /** After an action: a short wait for the page to react, and for a navigation it started to finish (bounded). */
  async #settle(): Promise<void> {
    await delay(150);
    const deadline = Date.now() + 10_000;
    while (this.wc.isLoading() && Date.now() < deadline) await delay(100);
  }

  async screenshot(): Promise<BrowserReply> {
    const image = await this.wc.capturePage(undefined, { stayHidden: true });
    const { width, height } = image.getSize();
    if (image.isEmpty() || width === 0 || height === 0) return { ok: false, text: "The pane has nothing on screen to capture. Open the Browser tab, then take the screenshot again." };
    return { ok: true, text: "", url: this.wc.getURL(), png: image.toPNG().toString("base64"), width, height };
  }

  close(): void {
    try {
      if (this.wc.debugger.isAttached()) this.wc.debugger.detach();
    } catch {
      // already gone
    }
    this.wc.close();
  }
}

export class BrowserPanes {
  readonly #deps: PaneDeps;
  readonly #panes = new Map<string, Pane>();
  readonly #hardened = new WeakSet<Session>();
  /** The pane shown in the Browser tab, and where. */
  #shown: { environmentId: string; bounds: PaneBounds } | undefined;
  readonly #downloads = new Map<string, { environmentId: string; url: string; filename: string }>();
  /** Downloads the person said "Save" to, by address: the next download of that address is written here. */
  readonly #approved = new Map<string, string>();
  /** Downloads in progress, held until they end: a DownloadItem nothing references can be collected, and its "done" with it. */
  readonly #saving = new Set<Electron.DownloadItem>();
  /** P11: environments removed in this run; their pane is never made again (that would recreate their storage). */
  readonly #forgotten = new Set<string>();

  constructor(deps: PaneDeps) {
    this.#deps = deps;
  }

  /** True for a pane's page: the app-wide lock-down leaves it to the pane's own rules. */
  owns(contents: WebContents): boolean {
    for (const p of this.#panes.values()) if (p.wc === contents) return true;
    return false;
  }

  get openedCount(): number {
    return this.#panes.size;
  }

  #pane(environmentId: string): Pane {
    let pane = this.#panes.get(environmentId);
    if (pane) return pane;
    const ses = electronSession.fromPartition(partitionFor(environmentId));
    this.#harden(ses, environmentId);
    pane = new Pane(environmentId, ses, this.#deps, (p) => this.#deps.broadcast("state", p.state()));
    this.#panes.set(environmentId, pane);
    this.#deps.log.info("pane created", { environmentId, partition: partitionFor(environmentId) });
    this.#layout();
    return pane;
  }

  /** B4 and B5 on the environment's own session, and `file:` refused (B3). */
  #harden(ses: Session, environmentId: string): void {
    if (this.#hardened.has(ses)) return;
    this.#hardened.add(ses);
    const told = new Set<string>();
    const refused = (permission: string): void => {
      this.#deps.log.warn("pane: permission refused", { environmentId, permission });
      if (told.has(permission)) return;
      told.add(permission);
      const pane = this.#panes.get(environmentId);
      if (pane) {
        pane.notice = `The page asked for ${PERMISSION_WORDS[permission] ?? permission}; Cairn refused it.`;
        this.#deps.broadcast("state", pane.state());
      }
    };
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      refused(permission);
      callback(false);
    });
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_request, callback) => {
      refused("display-capture");
      callback({});
    });
    ses.on("select-hid-device", (event, _details, callback) => {
      event.preventDefault();
      refused("hid");
      callback("");
    });
    ses.on("select-serial-port", (event, _list, _wc, callback) => {
      event.preventDefault();
      refused("serial");
      callback("");
    });
    ses.on("select-usb-device", (event, _details, callback) => {
      event.preventDefault();
      refused("usb");
      callback("");
    });
    ses.setSpellCheckerEnabled(false);
    // B3: a local file never loads, whatever asks for it (the address bar, a link, a frame, a fetch).
    ses.protocol.handle("file", () => new Response("Local files do not open in the browser pane.", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } }));
    // B5: nothing is saved until the person says so.
    ses.on("will-download", (event, item) => {
      const url = item.getURL();
      const approvedPath = this.#approved.get(url);
      if (approvedPath) {
        this.#approved.delete(url);
        item.setSavePath(approvedPath);
        this.#saving.add(item);
        this.#deps.log.info("pane: download saving", { environmentId });
        item.once("done", (_e, state) => {
          this.#saving.delete(item);
          const pane = this.#panes.get(environmentId);
          this.#deps.log.info("pane: download finished", { environmentId, state });
          if (pane) {
            pane.notice = state === "completed" ? `Saved ${parsePath(approvedPath).base} to your Downloads folder.` : `The download of ${parsePath(approvedPath).base} did not finish (${state}).`;
            this.#deps.broadcast("state", pane.state());
          }
        });
        return;
      }
      event.preventDefault();
      const id = randomUUID().replace(/-/g, "");
      const filename = safeFileName(item.getFilename() || "download");
      this.#downloads.set(id, { environmentId, url, filename });
      const total = item.getTotalBytes();
      this.#deps.log.info("pane: download asked", { environmentId, origin: originOf(url) });
      this.#deps.broadcast("download", { v: PROTOCOL_VERSION, id, environmentId, filename, origin: originOf(url), bytes: total > 0 ? total : null });
    });
  }

  /** The person's answer to a download question. Only "Save" downloads it again, now with a place to go. */
  answerDownload(id: string, save: boolean): void {
    const ask = this.#downloads.get(id);
    if (!ask) throw new Error("That download is no longer waiting.");
    this.#downloads.delete(id);
    const pane = this.#panes.get(ask.environmentId);
    if (!save || !pane) {
      this.#deps.log.info("pane: download refused by the person", { environmentId: ask.environmentId });
      return;
    }
    const path = uniquePath(this.#deps.downloadsDir(), ask.filename);
    this.#approved.set(ask.url, path);
    pane.wc.downloadURL(ask.url);
  }

  /** The Browser tab is showing this environment's pane over `bounds` (created on first show). */
  show(environmentId: string, bounds: PaneBounds): void {
    if (this.#forgotten.has(environmentId)) return;
    const current = this.#shown;
    if (current?.environmentId === environmentId && current.bounds.x === bounds.x && current.bounds.y === bounds.y
      && current.bounds.width === bounds.width && current.bounds.height === bounds.height) return;
    this.#pane(environmentId);
    this.#shown = { environmentId, bounds };
    this.#layout();
    const pane = this.#panes.get(environmentId);
    if (pane) this.#deps.broadcast("state", pane.state());
  }

  hide(): void {
    this.#shown = undefined;
    this.#layout();
  }

  /** Puts every pane in the window, sized and shown or hidden; a pane's page keeps running while it is hidden. */
  #layout(): void {
    const win = this.#deps.window();
    if (!win || win.isDestroyed()) return;
    const zoom = win.webContents.getZoomFactor();
    for (const pane of this.#panes.values()) {
      if (!pane.attached) {
        win.contentView.addChildView(pane.view);
        pane.attached = true;
      }
      const shown = this.#shown?.environmentId === pane.environmentId;
      if (shown && this.#shown) {
        const b = this.#shown.bounds;
        pane.view.setBounds({ x: Math.round(b.x * zoom), y: Math.round(b.y * zoom), width: Math.max(0, Math.round(b.width * zoom)), height: Math.max(0, Math.round(b.height * zoom)) });
      }
      // The page decides when the pane steps aside (a dialog, the palette, a drawer over it): it sends hide().
      pane.view.setVisible(shown && (this.#shown?.bounds.width ?? 0) > 0 && (this.#shown?.bounds.height ?? 0) > 0);
    }
  }

  repaint(): void {
    for (const p of this.#panes.values()) p.view.setBackgroundColor(this.#deps.background());
  }

  state(environmentId: string): BrowserState {
    const pane = this.#panes.get(environmentId);
    if (pane) return pane.state();
    return { v: PROTOCOL_VERSION, environmentId, opened: false, url: "", title: "", loading: false, canGoBack: false, canGoForward: false, failed: null, notice: null, actor: null };
  }

  /** The person's chrome: the address bar, back, forward, reload, stop. */
  async nav(environmentId: string, action: "go" | "back" | "forward" | "reload" | "stop", url?: string): Promise<BrowserState> {
    if (this.#forgotten.has(environmentId)) return this.state(environmentId);
    const pane = this.#pane(environmentId);
    pane.actor = "person";
    switch (action) {
      case "go": {
        const target = normalizeTyped(url ?? "");
        if (!target) {
          pane.notice = "Only web addresses (http or https) open here.";
          break;
        }
        void pane.open(target);
        break;
      }
      case "back":
        if (pane.wc.navigationHistory.canGoBack()) pane.wc.navigationHistory.goBack();
        break;
      case "forward":
        if (pane.wc.navigationHistory.canGoForward()) pane.wc.navigationHistory.goForward();
        break;
      case "reload":
        pane.failed = null;
        pane.wc.reload();
        break;
      case "stop":
        pane.wc.stop();
        break;
    }
    const state = pane.state();
    this.#deps.broadcast("state", state);
    return state;
  }

  /** A model tool (through the core). Every call is the model's, shown on the chrome as such. */
  async call(environmentId: string, request: BrowserRequest): Promise<BrowserReply> {
    if (this.#forgotten.has(environmentId)) return { ok: false, text: "This session's environment was removed, and its browser with it." };
    if (request.op === "state") {
      const pane = this.#panes.get(environmentId);
      return { ok: true, text: "", url: pane ? pane.wc.getURL() : "" };
    }
    const pane = request.op === "open" ? this.#pane(environmentId) : this.#panes.get(environmentId);
    if (!pane) return { ok: false, text: "No page is open in the browser pane. Use browser_open first." };
    pane.actor = "model";
    this.#deps.broadcast("reveal", { v: PROTOCOL_VERSION, environmentId });
    try {
      let out: { ok: boolean; text: string } | BrowserReply;
      switch (request.op) {
        case "open":
          if (!paneMayLoad(request.url) || request.url === "about:blank") return { ok: false, text: "Only http and https addresses open in the pane." };
          out = await pane.open(request.url);
          break;
        case "read":
          out = await pane.read();
          break;
        case "click":
          out = await pane.click(request.ref);
          break;
        case "type":
          out = await pane.type(request.ref, request.text, request.submit);
          break;
        case "console":
          out = { ok: true, text: consoleText(pane.console, pane.wc.getURL()) };
          break;
        case "network":
          out = { ok: true, text: networkText(pane.network, pane.wc.getURL()) };
          break;
        case "screenshot":
          out = await pane.screenshot();
          break;
      }
      return { url: pane.wc.getURL(), ...out };
    } catch (error) {
      this.#deps.log.warn("pane: tool failed", { op: request.op, error });
      return { ok: false, text: `The browser pane could not do that: ${firstLine(error)}`, url: pane.wc.getURL() };
    } finally {
      this.#deps.broadcast("state", pane.state());
    }
  }

  /**
   * P11: the environment was removed. Its pane closes, and everything its partition kept (cookies, storage, cache,
   * service workers, sign-ins) is cleared, then its folder is deleted (now, or at the next start if Chromium still
   * holds a file). A partition that was never used is not created just to be cleared.
   */
  async forget(environmentId: string, userData: string): Promise<{ cleared: boolean; folderGone: boolean }> {
    this.#forgotten.add(environmentId);
    const pane = this.#panes.get(environmentId);
    if (pane) {
      pane.close();
      this.#panes.delete(environmentId);
      if (this.#shown?.environmentId === environmentId) this.#shown = undefined;
      this.#layout();
    }
    for (const [id, d] of this.#downloads) if (d.environmentId === environmentId) this.#downloads.delete(id);
    const folder = partitionFolder(userData, environmentId);
    if (!pane && !folder) return { cleared: true, folderGone: true };
    const ses = electronSession.fromPartition(partitionFor(environmentId));
    await ses.clearStorageData();
    await ses.clearCache();
    await ses.clearAuthCache();
    await ses.clearHostResolverCache();
    const at = folder ?? partitionFolder(userData, environmentId);
    const folderGone = at ? removePartitionFolder(userData, at) : true;
    this.#deps.log.info("pane forgotten", { environmentId, folderGone });
    return { cleared: true, folderGone };
  }

  closeAll(): void {
    for (const p of this.#panes.values()) p.close();
    this.#panes.clear();
  }
}

function uniquePath(dir: string, filename: string): string {
  const { name, ext } = parsePath(filename);
  let path = join(dir, filename);
  for (let i = 1; existsSync(path) && i < 1000; i++) path = join(dir, `${name} (${i})${ext}`);
  return path;
}

function originOf(url: string): string {
  try {
    const u = new URL(url);
    return u.origin === "null" ? `${u.protocol}…` : u.origin;
  } catch {
    return "(unparseable)";
  }
}

function schemeOf(url: string): string {
  try {
    const p = new URL(url).protocol.replace(":", "");
    return `${/^[aeiou]/i.test(p) ? "an" : "a"} ${p}:`;
  } catch {
    return "an unreadable";
  }
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname.split("/").pop() || u.host}`;
  } catch {
    return url.slice(0, 80);
  }
}

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 300);
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}
