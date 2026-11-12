/**
 * Starts the installed, packaged Cairn for a test and drives it.
 *
 * Why not Playwright's `_electron.launch`: with `executablePath` (a packaged app) Playwright cannot inject its
 * loader, which normally holds back Electron's `ready` until Playwright has attached. Cairn then creates its window
 * and commits the first navigation while Playwright is attaching; when the commit falls between the attach and
 * `Page.enable`, `Page.getFrameTree` still reports the initial empty document, the `Page.frameNavigated` is never
 * delivered, and the page's initialisation waits forever for "the first non-initial navigation", so
 * `_electron.launch` never returns (docs/LESSONS.md P1.5, measured in the P1 follow-up).
 *
 * So the harness attaches only when the race is over: it starts the app itself with the inspector and the remote
 * debugging port, waits for the app's own log to say the page has answered its first ping (its navigation is long
 * finished), then connects with `chromium.connectOverCDP`. Main-process code runs over the Node inspector, with the
 * same `evaluate(({ BrowserWindow }, arg) => …)` shape as Playwright's ElectronApplication.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { INSTALLED_EXE } from "./paths.js";

/**
 * Every wait that has no time limit of its own runs inside a named step with one, so a hang fails fast and says
 * which step hung. Each step also prints a timestamped line to the test's output.
 */
export async function bounded<T>(name: string, ms: number, body: () => Promise<T>): Promise<T> {
  const started = Date.now();
  console.log(`[step] ${new Date().toISOString()} start ${name}`);
  try {
    return await test.step(name, body, { timeout: ms });
  } finally {
    console.log(`[step] ${new Date().toISOString()} end   ${name} (${Date.now() - started} ms)`);
  }
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The members of Electron's main-process module the tests use. Typed here: `electron` is not resolvable from tests/. */
export interface ElectronMain {
  app: { quit(): void };
  nativeTheme: { themeSource: "system" | "light" | "dark"; readonly shouldUseDarkColors: boolean };
  screen: {
    getPrimaryDisplay(): { workAreaSize: { width: number; height: number } };
    getDisplayMatching(rect: Rect): { scaleFactor: number };
  };
  BrowserWindow: {
    getAllWindows(): {
      setContentSize(width: number, height: number): void;
      getContentSize(): number[];
      getContentBounds(): Rect;
      getBackgroundColor(): string;
      getTitle(): string;
      center(): void;
      show(): void;
      hide(): void;
      moveTop(): void;
      setAlwaysOnTop(flag: boolean): void;
      webContents: {
        executeJavaScript(code: string): Promise<unknown>;
        getURL(): string;
        getOSProcessId(): number;
        forcefullyCrashRenderer(): void;
        reload(): void;
        capturePage(rect?: Rect): Promise<{ toPNG(): { toString(encoding: "base64"): string } }>;
      };
    }[];
  };
}

/** A minimal client for the main process's Node inspector (Chrome DevTools Protocol over a WebSocket). */
class InspectorClient {
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (msg.id === undefined) return;
      const w = this.waiting.get(msg.id);
      if (!w) return;
      this.waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message));
      else w.resolve(msg.result);
    });
    ws.addEventListener("close", () => {
      for (const w of this.waiting.values()) w.reject(new Error("inspector connection closed"));
      this.waiting.clear();
    });
  }

  static connect(url: string): Promise<InspectorClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener("open", () => resolve(new InspectorClient(ws)), { once: true });
      ws.addEventListener("error", () => reject(new Error(`could not connect to ${url}`)), { once: true });
    });
  }

  send(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.ws.close();
  }
}

export class CairnApp {
  private exited = false;
  readonly exitPromise: Promise<void>;

  constructor(
    readonly child: ChildProcess,
    private readonly inspector: InspectorClient,
    readonly browser: Browser,
  ) {
    this.exitPromise = new Promise<void>((resolve) => {
      if (child.exitCode !== null) resolve();
      child.once("exit", () => resolve());
    }).then(() => {
      this.exited = true;
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  /** Runs `fn` in the main process with Electron's module as its first argument, like ElectronApplication.evaluate. */
  async evaluate<R, A = undefined>(fn: (electron: ElectronMain, arg: A) => R | Promise<R>, arg?: A): Promise<Awaited<R>> {
    const expression = `(async () => (${fn.toString()})(require("electron"), ${JSON.stringify(arg ?? null)}))()`;
    const reply = (await this.inspector.send("Runtime.evaluate", {
      expression,
      includeCommandLineAPI: true, // gives the evaluated code `require` (Electron 28+)
      awaitPromise: true,
      returnByValue: true,
    })) as { result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text: string } };
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value as Awaited<R>;
  }

  windowCount(): Promise<number> {
    return this.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  }

  /**
   * Asks the app to quit and waits for the process to exit. The inspector is closed right after the request:
   * a Node process with an inspector client attached prints "Waiting for the debugger to disconnect..." at exit
   * and does not exit until the client goes.
   */
  async quit(): Promise<void> {
    if (!this.exited) await this.evaluate(({ app }) => setTimeout(() => app.quit(), 0)).catch(() => undefined);
    this.inspector.close();
    await this.exitPromise;
    await this.browser.close().catch(() => undefined);
  }
}

export interface Launched {
  app: CairnApp;
  page: Page;
  dataDir: string;
  launchedAt: number;
}

/** Polls a DevTools HTTP endpoint until it answers 200: the browser is up and ready for a CDP attach. */
async function waitForHttpOk(url: string): Promise<void> {
  const deadline = Date.now() + 18_000;
  for (;;) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).status === 200) return;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`DevTools endpoint ${url} never answered 200`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Reads a child's stderr line by line until one matches `re`. */
function waitForStderrLine(child: ChildProcess, re: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!child.stderr) return reject(new Error("no stderr"));
    const rl = createInterface({ input: child.stderr });
    rl.on("line", (line) => {
      const m = line.match(re);
      if (m?.[1]) {
        rl.removeAllListeners("line");
        resolve(m[1]);
      }
    });
    child.once("exit", (code) => reject(new Error(`Cairn exited (${code}) before printing ${re}`)));
  });
}

/**
 * Launches the installed, packaged Cairn with its own data folder, waits until its page has pinged the core, and
 * only then attaches Playwright.
 */
export async function launch(
  extraArgs: string[] = [],
  dataDir: string = mkdtempSync(join(tmpdir(), "cairn-e2e-data-")),
): Promise<Launched> {
  const launchedAt = Date.now();
  // A reused data directory keeps the previous (dead) process's Chromium singleton and DevTools-port files. Left in
  // place, the new browser can reuse the old port while generating a fresh target id, so the "DevTools listening on"
  // line names a browser GUID that no longer matches the live endpoint and connectOverCDP hangs (P3.5). Remove them.
  for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie", "DevToolsActivePort", "lockfile"]) {
    rmSync(join(dataDir, f), { force: true });
  }
  const child = spawn(INSTALLED_EXE, ["--inspect=0", "--remote-debugging-port=0", `--cairn-data-dir=${dataDir}`, ...extraArgs], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.resume();
  const debug = process.env["CAIRN_E2E_DEBUG"] === "1";
  let devtools: string | undefined;
  try {
    const nodeUrl = waitForStderrLine(child, /^Debugger listening on (ws:\/\/\S+)/);
    const chromeUrl = waitForStderrLine(child, /^DevTools listening on (ws:\/\/\S+)/);
    // Keep draining stderr so the app can never block on a full pipe; when debugging, log the telling lines.
    child.stderr?.on("data", (c) => {
      if (!debug) return;
      for (const ln of String(c).split(/\r?\n/)) {
        if (/listening on|Singleton|DevToolsActivePort|Unable|Cannot|already running/i.test(ln)) {
          console.log(`[stderr pid=${child.pid}] ${ln}`);
        }
      }
    });
    const [node, dt] = await bounded("inspector and DevTools endpoints", 30_000, () => Promise.all([nodeUrl, chromeUrl]));
    devtools = dt;
    if (debug) console.log(`[launch pid=${child.pid}] node=${node} devtools=${devtools} dataDir=${dataDir}`);
    // Only a line from THIS launch: a reused data directory may still hold the previous run's "first ping answered".
    await bounded("first ping answered (app log)", 30_000, () =>
      waitForLog(dataDir, "main", (l) => l["msg"] === "first ping answered" && isAfter(l["ts"], launchedAt)),
    );
    const inspector = await bounded("connect Node inspector", 15_000, () => InspectorClient.connect(node));
    // Attach through the HTTP endpoint, not the ws URL printed at startup: Playwright then reads the browser's CURRENT
    // webSocketDebuggerUrl from /json/version, so a stale target id in the printed URL (P3.5) can never make it hang.
    const port = dt.match(/127\.0\.0\.1:(\d+)/)?.[1];
    if (!port) throw new Error(`could not parse the DevTools port from ${dt}`);
    const httpEndpoint = `http://127.0.0.1:${port}`;
    // A reused Chromium profile under load can transiently drop the first CDP connection (observed: the socket closes
    // 1006 while the browser stays alive and /json/version keeps answering 200), and connectOverCDP then hangs the
    // whole timeout instead of failing. So attach with a short per-attempt timeout and retry, re-checking liveness
    // each time (P3.5). The endpoint is this process's own; we never fall back to another.
    const browser = await bounded("connectOverCDP", 60_000, async () => {
      let lastError: unknown;
      for (let attempt = 1; attempt <= 5; attempt++) {
        await waitForHttpOk(`${httpEndpoint}/json/version`);
        try {
          return await chromium.connectOverCDP(httpEndpoint, { timeout: 10_000 });
        } catch (error) {
          lastError = error;
          if (debug) console.log(`[launch pid=${child.pid}] connectOverCDP attempt ${attempt} failed: ${String(error).split("\n")[0]}`);
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    });
    const app = new CairnApp(child, inspector, browser);
    const page = await bounded("find the app page", 15_000, async () => {
      let found: Page | undefined;
      await expect
        .poll(() => (found = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith("app://cairn/index.html"))) !== undefined)
        .toBe(true);
      if (!found) throw new Error("unreachable");
      return found;
    });
    await expect(page.getByTestId("ping-result")).toHaveAttribute("data-ok", "true");
    return { app, page, dataDir, launchedAt };
  } catch (error) {
    if (debug) {
      console.log(`[launch FAIL pid=${child.pid}] exitCode=${child.exitCode} killed=${child.killed} err=${String(error).split("\n")[0]}`);
      // Is the DevTools endpoint we captured still alive? A dead one means the process that printed it is gone.
      const port = devtools?.match(/127\.0\.0\.1:(\d+)/)?.[1];
      if (port) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) });
          console.log(`[launch FAIL] GET /json/version on ${port} -> ${res.status}`);
        } catch (e) {
          console.log(`[launch FAIL] GET /json/version on ${port} -> dead (${String(e).split("\n")[0]})`);
        }
      }
      try {
        const marked = readdirSync(dataDir).filter((f) => /Singleton|DevToolsActivePort|lock/i.test(f));
        console.log(`[launch FAIL] data-dir lock/port files: ${marked.join(", ") || "(none)"}`);
      } catch {
        // ignore
      }
      for (const name of ["main", "core"] as const) {
        const lines = logLines(dataDir, name).slice(-12);
        for (const l of lines) console.log(`[launch FAIL ${name}.log] ${JSON.stringify({ ts: l["ts"], level: l["level"], msg: l["msg"], ...(l["data"] ? { data: l["data"] } : {}) })}`);
      }
    }
    killTree(child.pid);
    throw error;
  }
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    // already gone
  }
}

/** True when a log line's ISO `ts` is at or after `since` (ms), with a small slack for clock resolution. */
function isAfter(ts: unknown, since: number): boolean {
  if (typeof ts !== "string") return false;
  const t = Date.parse(ts);
  return Number.isFinite(t) && t >= since - 1000;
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
  return ["main", "core"]
    .map((n) => {
      const f = join(dataDir, "logs", `${n}.log`);
      return existsSync(f) ? readFileSync(f, "utf8") : "";
    })
    .join("\n");
}

/** Waits until a log line matching `test` appears. */
export async function waitForLog(dataDir: string, name: "main" | "core", test: (l: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  let found: Record<string, unknown> | undefined;
  await expect.poll(() => (found = logLines(dataDir, name).find(test)) !== undefined, { timeout: 20_000 }).toBe(true);
  if (!found) throw new Error("unreachable");
  return found;
}

/** The page of the window showing `path` ("index.html", "gallery.html"), once it exists. */
export async function findPage(app: CairnApp, path: string): Promise<Page> {
  return bounded(`find the page ${path}`, 20_000, async () => {
    let found: Page | undefined;
    await expect
      .poll(() => (found = app.browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().startsWith(`app://cairn/${path}`))) !== undefined)
      .toBe(true);
    if (!found) throw new Error("unreachable");
    return found;
  });
}

export async function corePid(page: Page): Promise<number> {
  const pid = await page.getByTestId("ping-result").getAttribute("data-pid");
  return Number(pid);
}

/** Runs `js` in the window through main. Works when Playwright's page object is stuck (crashed, mid-navigation). */
export async function inWindow<T>(app: CairnApp, js: string): Promise<T> {
  return (await bounded(`inWindow ${js.slice(0, 40)}`, 15_000, () =>
    app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript(code), js),
  )) as T;
}

export async function windowUrl(app: CairnApp): Promise<string | undefined> {
  return bounded("windowUrl", 15_000, () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getURL()));
}

/** Quits the app; if it has not exited within 15 s, says so and kills its process tree. */
export async function closeApp(app: CairnApp): Promise<void> {
  try {
    await bounded("app.quit", 15_000, () => app.quit());
  } catch (error) {
    console.log(`[step] app.quit failed: ${String(error).split("\n")[0]}`);
    killTree(app.pid);
  }
}

/** Pids of every running process started from the installed Cairn.exe. */
export function cairnPids(): number[] {
  const exe = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const path = INSTALLED_EXE.replace(/'/g, "''");
  const out = execFileSync(
    exe,
    ["-NoProfile", "-NonInteractive", "-Command", `Get-Process -Name Cairn -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${path}' } | ForEach-Object { $_.Id }; exit 0`],
    { encoding: "utf8" },
  );
  return out.split(/\r?\n/).filter(Boolean).map(Number);
}

/** After a test: no Cairn process may remain. Waits up to 10 s for them to exit, then kills them and fails. */
export async function expectNoCairnProcesses(): Promise<void> {
  let left: number[] = [];
  for (let i = 0; i < 20; i++) {
    left = cairnPids();
    if (left.length === 0) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  for (const pid of left) killTree(pid);
  throw new Error(`Cairn processes left behind after the test: ${left.join(", ")} (killed)`);
}
