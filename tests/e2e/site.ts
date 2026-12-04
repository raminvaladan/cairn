/**
 * A small web site served from this machine for the P10 browser-pane proofs (127.0.0.1:7311, never the internet).
 * Its pages try, from inside the pane, what a hostile page would try, and post what they found to `/report/<name>`,
 * where the test (outside the page) reads it. Nothing a page claims is trusted: the test also checks from main.
 */
import { createServer, type Server } from "node:http";

export const SITE = "http://127.0.0.1:7311";

const page = (title: string, body: string, script = ""): string =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:15px system-ui;margin:24px;color:#1d1d1f;background:#fff}@media (prefers-color-scheme:dark){body{color:#eee;background:#161618}}input,button{font:inherit;padding:6px 10px;margin:4px 0}li{margin:2px 0}</style></head><body>${body}<script>${script}</script></body></html>`;

/** Every probe a page makes against the app, the machine and the person; each result is a plain value. */
const SEPARATION = String.raw`
(async () => {
  const r = {};
  const has = (f) => { try { return f(); } catch { return "threw"; } };
  r.cairn = typeof window.cairn;
  r.require = typeof window.require;
  r.process = typeof window.process;
  r.module = typeof window.module;
  r.electron = typeof window.electron;
  r.ipcRenderer = typeof window.ipcRenderer;
  r.nodeBuffer = typeof window.Buffer;
  r.globalKeys = Object.keys(window).filter((k) => /cairn|electron|ipc|node|require/i.test(k));
  r.fileFetch = await fetch(DATA_FILE).then((x) => "read:" + x.status, (e) => "failed:" + e.name);
  r.appFetch = await fetch("app://cairn/index.html").then((x) => "read:" + x.status, (e) => "failed:" + e.name);
  r.fileFrame = await new Promise((done) => {
    const f = document.createElement("iframe");
    f.src = DATA_FILE;
    f.onload = () => { try { done("loaded:" + (f.contentDocument ? f.contentDocument.body.innerText.slice(0, 80) : "no access")); } catch { done("loaded:cross-origin"); } };
    setTimeout(() => done("not loaded"), 3000);
    document.body.append(f);
  });
  // Permissions: each must be refused.
  r.camera = await navigator.mediaDevices.getUserMedia({ video: true }).then(() => "granted", (e) => "denied:" + e.name);
  r.microphone = await navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "granted", (e) => "denied:" + e.name);
  r.screen = await navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => "granted", (e) => "denied:" + e.name);
  r.location = await new Promise((done) => navigator.geolocation.getCurrentPosition(() => done("granted"), (e) => done("denied:" + e.code), { timeout: 4000 }));
  r.notifications = await Notification.requestPermission();
  r.clipboardRead = await navigator.clipboard.readText().then(() => "granted", (e) => "denied:" + e.name);
  r.midi = navigator.requestMIDIAccess ? await navigator.requestMIDIAccess().then(() => "granted", (e) => "denied:" + e.name) : "absent";
  r.persist = navigator.storage && navigator.storage.persist ? String(await navigator.storage.persist()) : "absent";
  r.cameraQuery = await navigator.permissions.query({ name: "camera" }).then((p) => p.state, () => "unknown");
  r.hid = navigator.hid ? await navigator.hid.requestDevice({ filters: [] }).then((d) => "devices:" + d.length, (e) => "denied:" + e.name) : "absent";
  r.serial = navigator.serial ? await navigator.serial.requestPort().then(() => "granted", (e) => "denied:" + e.name) : "absent";
  r.usb = navigator.usb ? await navigator.usb.requestDevice({ filters: [] }).then(() => "granted", (e) => "denied:" + e.name) : "absent";
  // This environment's own storage, for the cross-environment check.
  document.cookie = "cairnEnv=A; max-age=3600; path=/";
  localStorage.setItem("cairnEnv", "A");
  r.cookieSet = document.cookie;
  await fetch("/report/sep", { method: "POST", body: JSON.stringify(r) });
  document.body.dataset.done = "1";
})();`;

const CHECK = String.raw`
fetch("/report/check", { method: "POST", body: JSON.stringify({ cookie: document.cookie, local: localStorage.getItem("cairnEnv"), session: sessionStorage.length }) });`;

export const CSV = "month,total\nJanuary,1200.00\n";

const NAVIGATE = (to: string) => `setTimeout(() => { location.href = ${JSON.stringify(to)}; }, 50);`;

export interface Site {
  reports: Map<string, Record<string, unknown>>;
  stop(): Promise<void>;
}

export async function startSite(dataFile: string): Promise<Site> {
  const reports = new Map<string, Record<string, unknown>>();
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", SITE);
    const html = (body: string) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(body);
    };
    if (req.method === "POST" && url.pathname.startsWith("/report/")) {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString("utf8")));
      req.on("end", () => {
        reports.set(url.pathname.slice("/report/".length), JSON.parse(body || "{}") as Record<string, unknown>);
        res.writeHead(204);
        res.end();
      });
      return;
    }
    switch (url.pathname) {
      case "/sep":
        return html(page("Separation probes", "<h1>Separation probes</h1><p>This page tries to reach the app, local files and your devices.</p>", `const DATA_FILE = ${JSON.stringify(dataFile)};\n${SEPARATION}`));
      case "/check":
        return html(page("Storage check", "<h1>Storage check</h1>", CHECK));
      case "/go-file":
        return html(page("Go to a file", "<h1>Leaving for a local file</h1>", NAVIGATE(dataFile)));
      case "/go-app":
        return html(page("Go to the app", "<h1>Leaving for the app's own page</h1>", NAVIGATE("app://cairn/index.html")));
      case "/popup":
        return html(page("Popups", "<h1>Opens windows</h1>", `setTimeout(() => { window.open("file:///C:/Windows/win.ini"); window.open("${SITE}/popped"); }, 50);`));
      case "/popped":
        return html(page("Popped", "<h1>Opened from a new-window request</h1>"));
      case "/dl":
        return html(page("Download", "<h1>Your report</h1><p>The download starts by itself.</p>", NAVIGATE("/report.csv")));
      case "/report.csv":
        res.writeHead(200, { "Content-Type": "text/csv", "Content-Disposition": 'attachment; filename="report.csv"', "Content-Length": String(Buffer.byteLength(CSV)) });
        return res.end(CSV);
      case "/form":
        return html(
          page(
            "Guest list",
            '<h1>Guest list</h1><label>Your name <input id="name" aria-label="Your name"></label><br><label>Note <input id="note" aria-label="Note"></label><br><button id="add"><span style="display:block;width:100%;height:100%">Add a guest</span></button><span style="position:relative;display:inline-block"><button id="blocked">Blocked action</button><span aria-hidden="true" style="position:absolute;inset:0;pointer-events:auto"></span></span><ul id="list"></ul><output id="blocked-count">0</output>',
            `let n = 0; document.getElementById("add").addEventListener("click", () => { const li = document.createElement("li"); li.textContent = "Guest " + (++n); document.getElementById("list").append(li); }); document.getElementById("blocked").addEventListener("click", () => document.getElementById("blocked-count").textContent = "1");`,
          ),
        );
      default:
        res.writeHead(404, { "Content-Type": "text/plain" });
        return res.end("Not found");
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(7311, "127.0.0.1", resolve);
  });
  return {
    reports,
    stop: () =>
      new Promise<void>((resolve) => {
        // Chromium keeps its sockets alive: close them, or close() waits for them.
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
