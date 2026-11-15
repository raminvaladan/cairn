/**
 * S1's probe of the GPU process's two memory levels (not part of `pnpm test:e2e`; `pnpm test:e2e:probe`). The app is
 * started as the idle budget starts it (no Playwright), plus main's Node inspector so the probe can read and change
 * the window's state; the GPU process's private memory is sampled every 2 s through each state.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { test } from "@playwright/test";
import { bounded, closeApp, expectNoCairnProcesses, findPage, launch, waitForLog } from "./app.js";
import { seededDataDir } from "./live.js";
import { INSTALLED_EXE } from "./paths.js";
import { MiB, cairnProcesses } from "./proc.js";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

async function inspector(url: string): Promise<(expr: string) => Promise<unknown>> {
  const ws = new WebSocket(url);
  await new Promise((r, j) => {
    ws.addEventListener("open", r, { once: true });
    ws.addEventListener("error", j, { once: true });
  });
  let id = 0;
  const waiting = new Map<number, (v: unknown) => void>();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; result?: { result?: { value?: unknown } } };
    if (m.id !== undefined) waiting.get(m.id)?.(m.result?.result?.value);
  });
  return (expr) =>
    new Promise((resolve) => {
      const n = ++id;
      waiting.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression: `(async () => { const electron = require("electron"); ${expr} })()`, includeCommandLineAPI: true, awaitPromise: true, returnByValue: true } }));
    });
}

const STATE = `const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); if (!w) return null;
  const vis = await w.webContents.executeJavaScript("document.visibilityState");
  return { visible: w.isVisible(), focused: w.isFocused(), minimized: w.isMinimized(), vis };`;

/**
 * With Playwright attached, as every proof runs: what a window that is covered or minimised still does (a frame for
 * requestAnimationFrame, a capture, its visibility). The cover is a second, opaque, larger window of the same app.
 */
for (const variant of (process.env["CAIRN_PROBE_ATTACHED"] ?? "").split(",").filter(Boolean)) {
  test(`attached: a covered window (${variant})`, async () => {
    test.setTimeout(300_000);
    const extra = variant === "default" || variant === "nothrottle" ? [] : variant.split(" ");
    const { app, page } = await launch(extra);
    try {
      if (variant === "nothrottle") {
        await app.evaluate((electron) => {
          const e = electron as unknown as { webContents: { getAllWebContents(): { setBackgroundThrottling(on: boolean): void }[] } };
          for (const wc of e.webContents.getAllWebContents()) wc.setBackgroundThrottling(false);
        });
      }
      const look = async (label: string) => {
        const raf = await page.evaluate(() => Promise.race([new Promise((r) => requestAnimationFrame(() => r("frame"))), new Promise((r) => setTimeout(() => r("no frame in 3 s"), 3000))]));
        const vis = await page.evaluate(() => document.visibilityState);
        const started = Date.now();
        const capture = await app.evaluate(async ({ BrowserWindow }) => {
          const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'));
          if (!w) return "no window";
          return Promise.race([
            w.webContents.capturePage().then((i) => `captured ${i.toPNG().toString("base64").length} b64 chars`, (e: unknown) => `capture failed: ${String(e)}`),
            new Promise<string>((r) => setTimeout(() => r("capture still waiting after 10 s"), 10_000)),
          ]);
        });
        const gpu = MiB(cairnProcesses(INSTALLED_EXE).find((p) => p.role === "gpu-process")?.privateBytes ?? 0);
        console.log(`[probe attached ${variant}] ${label}: raf=${String(raf)} vis=${vis} capture=${capture} (${Date.now() - started} ms) gpu=${gpu}`);
      };
      await look("as launched");
      await app.evaluate(({ BrowserWindow }) => {
        const b = new (BrowserWindow as unknown as new (o: object) => { center(): void; show(): void; moveTop(): void; setAlwaysOnTop(f: boolean): void })({ width: 1700, height: 1050, show: false, backgroundColor: "#808080" });
        b.center();
        b.setAlwaysOnTop(true);
        b.show();
        (globalThis as unknown as { cover: unknown }).cover = b;
      });
      await new Promise((r) => setTimeout(r, 3000));
      await look("covered by an opaque window");
      await app.evaluate(() => (globalThis as unknown as { cover: { destroy(): void } }).cover.destroy());
      await new Promise((r) => setTimeout(r, 2000));
      await look("uncovered");
      await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')) as unknown as { minimize(): void }).minimize());
      await new Promise((r) => setTimeout(r, 3000));
      await look("minimised");
      await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')) as unknown as { restore(): void }).restore());
      await new Promise((r) => setTimeout(r, 2000));
      await look("restored");
    } finally {
      await closeApp(app);
      await expectNoCairnProcesses();
    }
  });
}

/**
 * brand.spec 332 / 411: the gallery window covered by an opaque window of the same size and place, with Playwright
 * attached: its visibility, a frame, its running mark animations, and a capture of it.
 */
if (process.env["CAIRN_PROBE_GALLERY"]) {
  test("the gallery window covered", async () => {
    test.setTimeout(300_000);
    const { app } = await launch(["--cairn-gallery"]);
    try {
      const gallery = await findPage(app, "gallery.html");
      const look = async (label: string) => {
        const state = await gallery.evaluate(() =>
          Promise.race([new Promise((r) => requestAnimationFrame(() => r("frame"))), new Promise((r) => setTimeout(() => r("no frame in 3 s"), 3000))]).then((raf) => ({
            raf,
            vis: document.visibilityState,
            running: document.getAnimations().filter((a) => (a as CSSAnimation).animationName?.startsWith("cairn-") && a.playState === "running").length,
          })),
        );
        const capture = await app.evaluate(async ({ BrowserWindow }) => {
          const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes("gallery.html"));
          if (!w) return "no gallery window";
          return Promise.race([
            w.webContents.capturePage().then((i) => `captured ${i.toPNG().toString("base64").length} b64 chars`, (e: unknown) => `capture failed: ${String(e)}`),
            new Promise<string>((r) => setTimeout(() => r("capture still waiting after 10 s"), 10_000)),
          ]);
        });
        console.log(`[probe gallery] ${label}: ${JSON.stringify(state)} capture=${capture}`);
      };
      await look("as launched");
      await app.evaluate(({ BrowserWindow }) => {
        const g = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes("gallery.html")) as unknown as { getBounds(): object };
        const b = new (BrowserWindow as unknown as new (o: object) => { setBounds(b: object): void; show(): void; moveTop(): void; setAlwaysOnTop(f: boolean): void })({ show: false, frame: false, backgroundColor: "#808080" });
        b.setBounds({ ...g.getBounds() });
        b.setAlwaysOnTop(true);
        b.show();
        (globalThis as unknown as { cover: unknown }).cover = b;
      });
      for (const s of [1, 5, 15]) {
        await new Promise((r) => setTimeout(r, s * 1000));
        await look(`covered ${s} s`);
      }
      await app.evaluate(() => (globalThis as unknown as { cover: { destroy(): void } }).cover.destroy());
      await new Promise((r) => setTimeout(r, 2000));
      await look("uncovered");
    } finally {
      await closeApp(app);
      await expectNoCairnProcesses();
    }
  });
}

/**
 * Chromium's memory-infra dump of every process's allocators, taken over the browser's DevTools protocol as JSON (the
 * main-process contentTracing API writes Perfetto's binary format), 40 s after launch with a session on screen.
 */
if (process.env["CAIRN_PROBE_DUMP"]) {
  test("memory-infra dump of the GPU process", async () => {
    test.setTimeout(300_000);
    const { dataDir } = seededDataDir(Number(process.env["CAIRN_PROBE_EVENTS"] ?? 120));
    const { app, page } = await launch([], dataDir);
    try {
      const cdp = await app.browser.newBrowserCDPSession();
      const dump = async (file: string) => {
        const done = new Promise<{ stream: string }>((r) => cdp.once("Tracing.tracingComplete", (e) => r(e as { stream: string })));
        await cdp.send("Tracing.start", {
          traceConfig: { includedCategories: ["disabled-by-default-memory-infra"], excludedCategories: ["*"] },
          transferMode: "ReturnAsStream",
          streamFormat: "json",
        });
        await cdp.send("Tracing.requestMemoryDump", { levelOfDetail: "detailed" });
        await cdp.send("Tracing.end");
        const { stream } = await done;
        let text = "";
        for (;;) {
          const chunk = (await cdp.send("IO.read", { handle: stream })) as { data: string; eof: boolean; base64Encoded?: boolean };
          text += chunk.base64Encoded ? Buffer.from(chunk.data, "base64").toString("utf8") : chunk.data;
          if (chunk.eof) break;
        }
        writeFileSync(file, text);
        console.log(`[probe dump] ${file}: gpu ${MiB(cairnProcesses(INSTALLED_EXE).find((p) => p.role === "gpu-process")?.privateBytes ?? 0)} MiB`);
      };
      await page.waitForTimeout(40_000);
      await dump(process.env["CAIRN_PROBE_DUMP"]!.replace(".json", "-launch.json"));
      await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0] as unknown as { minimize(): void }).minimize());
      await page.waitForTimeout(15_000);
      await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0] as unknown as { restore(): void }).restore());
      await page.waitForTimeout(20_000);
      await dump(process.env["CAIRN_PROBE_DUMP"]!.replace(".json", "-after-hide.json"));
    } finally {
      await closeApp(app);
      await expectNoCairnProcesses();
    }
  });
}

/**
 * The window kept on top (nothing covers it), no Playwright: the GPU process's memory after each change to the page,
 * each change undone before the next, so what holds the upper level can be named.
 */
const CHANGES: Record<string, string> = {
  none: "",
  "transcript hidden": "[data-testid=transcript]{display:none!important}",
  "no masks": "*{mask-image:none!important;-webkit-mask-image:none!important;mask:none!important;-webkit-mask:none!important}",
  "no filters": "*{filter:none!important;backdrop-filter:none!important}",
  "no animations": "*,*::before,*::after{animation:none!important;transition:none!important}",
  "no shadows": "*{box-shadow:none!important;text-shadow:none!important}",
  "no will-change": "*{will-change:auto!important}",
  "nothing at all": "body{display:none!important}",
};
if (process.env["CAIRN_PROBE_BISECT"]) {
  test("bisect: what holds the GPU process's upper level", async () => {
    test.setTimeout(900_000);
    const { dataDir } = seededDataDir(Number(process.env["CAIRN_PROBE_EVENTS"] ?? 120));
    const child = spawn(INSTALLED_EXE, ["--inspect=0", `--cairn-data-dir=${dataDir}`], { stdio: ["ignore", "ignore", "pipe"] });
    try {
      const url = await new Promise<string>((resolve) => {
        const rl = createInterface({ input: child.stderr! });
        rl.on("line", (l) => {
          const m = /^Debugger listening on (ws:\/\/\S+)/.exec(l);
          if (m?.[1]) resolve(m[1]);
        });
      });
      child.stderr!.resume();
      await bounded("first ping", 40_000, () => waitForLog(dataDir, "main", (l) => l["msg"] === "first ping answered"));
      const run = await inspector(url);
      await run("const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); w.setAlwaysOnTop(true); w.show(); w.moveTop(); w.focus(); return 1;");
      const gpu = () => MiB(cairnProcesses(INSTALLED_EXE).find((p) => p.role === "gpu-process")?.privateBytes ?? 0);
      for (const name of (process.env["CAIRN_PROBE_BISECT"] ?? "").split(",")) {
        const css = CHANGES[name] ?? name;
        await run(`const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); await w.webContents.executeJavaScript(${JSON.stringify(`(() => { document.getElementById("s1-probe")?.remove(); const s = document.createElement("style"); s.id = "s1-probe"; s.textContent = ${JSON.stringify(css)}; document.head.append(s); return 1; })()`)}); return 1;`);
        const seen: number[] = [];
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 3000));
          seen.push(gpu());
        }
        const state = await run(STATE);
        console.log(`[probe bisect] ${name}: gpu ${seen.join(" ")} ${JSON.stringify(state)}`);
      }
    } finally {
      try {
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        /* gone */
      }
      await expectNoCairnProcesses();
    }
  });
}

for (const variant of (process.env["CAIRN_PROBE_VARIANTS"] ?? "").split(",").filter(Boolean)) {
  test(`GPU levels through window states (${variant})`, async () => {
    test.setTimeout(600_000);
    // CAIRN_PROBE_DATA_DIR: one seeded folder kept across runs, so a second launch finds its own caches (shaders).
    const fixed = process.env["CAIRN_PROBE_DATA_DIR"];
    const dataDir = fixed && existsSync(join(fixed, "cairn.db")) ? fixed : seededDataDir(Number(process.env["CAIRN_PROBE_EVENTS"] ?? 120)).dataDir;
    if (fixed && dataDir !== fixed) cpSync(dataDir, fixed, { recursive: true });
    const dir = fixed ?? dataDir;
    const spawnedAt = Date.now();
    const extra = variant === "default" ? [] : variant.split(" ");
    const child = spawn(INSTALLED_EXE, ["--inspect=0", `--cairn-data-dir=${dir}`, ...extra], { stdio: ["ignore", "ignore", "pipe"] });
    try {
      const url = await new Promise<string>((resolve) => {
        const rl = createInterface({ input: child.stderr! });
        rl.on("line", (l) => {
          const m = /^Debugger listening on (ws:\/\/\S+)/.exec(l);
          if (m?.[1]) resolve(m[1]);
        });
      });
      child.stderr!.resume();
      if (process.env["CAIRN_PROBE_EARLY_ANIM"]) {
        // From the moment main answers: every animation and transition in the page, every 100 ms for 4 s.
        const early = await inspector(url);
        const js = `(() => document.getAnimations().map((a) => (a.animationName || a.transitionProperty || "?") + "@" + String((a.effect && a.effect.target && (a.effect.target.getAttribute("data-testid") || a.effect.target.getAttribute("data-row") || (a.effect.target.className && a.effect.target.className.baseVal) || a.effect.target.className || a.effect.target.tagName)) || "").slice(0, 50) + ":" + a.playState).join(" | "))()`;
        let injected = !process.env["CAIRN_PROBE_EARLY_CSS"];
        for (let i = 0; i < 40; i++) {
          if (!injected) {
            const css = process.env["CAIRN_PROBE_EARLY_CSS"]!;
            injected = (await early(`const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); if (!w) return false; await w.webContents.insertCSS(${JSON.stringify(css)}); return true;`)) === true;
            if (injected) console.log(`[probe early] ${Date.now() - spawnedAt} ms after spawn: CSS injected`);
          }
          const list = await early(`const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); if (!w) return "(no window)"; return w.webContents.executeJavaScript(${JSON.stringify(js)}).catch((e) => "(" + String(e) + ")");`);
          console.log(`[probe early] ${Date.now() - spawnedAt} ms after spawn: ${String(list).slice(0, 900)}`);
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      await bounded("first ping", 40_000, () => waitForLog(dir, "main", (l) => l["msg"] === "first ping answered" && Date.parse(String(l["ts"])) >= spawnedAt - 1000));
      const run = await inspector(url);
      if (process.env["CAIRN_PROBE_MOTION_AFTER_START"]) {
        // Started under --force-prefers-reduced-motion; motion turned back on once the page has answered its first
        // ping, through the window's own DevTools protocol: only the first seconds are without motion.
        await run(`const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); w.webContents.debugger.attach("1.3"); await w.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }); return await w.webContents.executeJavaScript("matchMedia('(prefers-reduced-motion: reduce)').matches");`).then((m) => console.log(`[probe ${variant}] reduced motion after the switch: ${String(m)}`));
      }
      console.log(`[probe ${variant}] gpu status ${JSON.stringify(await run("return electron.app.getGPUFeatureStatus();"))}`);
      const sample = async (label: string, seconds: number) => {
        for (let t = 0; t < seconds; t += 2) {
          const all = cairnProcesses(INSTALLED_EXE);
          const gpu = all.find((p) => p.role === "gpu-process");
          const total = all.reduce((n, p) => n + p.privateBytes, 0);
          const renderer = all.find((p) => p.role === "renderer");
          const state = await run(STATE);
          console.log(`[probe ${variant}] ${label} t=${t}s gpu=${MiB(gpu?.privateBytes ?? 0)} total=${MiB(total)} withoutGpu=${MiB(total - (gpu?.privateBytes ?? 0))} renderer=${MiB(renderer?.privateBytes ?? 0)} ${JSON.stringify(state)}`);
          await new Promise((r) => setTimeout(r, 2000));
        }
      };
      if (process.env["CAIRN_PROBE_EARLY_CSS"]) {
        const css = process.env["CAIRN_PROBE_EARLY_CSS"];
        await run(`const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); return w.webContents.executeJavaScript(${JSON.stringify(`(() => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(css)}; document.head.append(s); return 1; })()`)});`);
      }
      if (process.env["CAIRN_PROBE_ANIMATIONS"]) {
        // Which animations and transitions run in the first seconds, by name and target, every 250 ms.
        const js = `(() => document.getAnimations().map((a) => (a.animationName ?? a.transitionProperty ?? "?") + "@" + ((a.effect && a.effect.target && (a.effect.target.getAttribute("data-testid") || a.effect.target.className?.baseVal || a.effect.target.className || a.effect.target.tagName)) + "").slice(0, 60) + ":" + a.playState + ":" + Math.round(a.currentTime ?? 0)).join(" | "))()`;
        for (let i = 0; i < 24; i++) {
          const list = await run(`const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); return w.webContents.executeJavaScript(${JSON.stringify(js)});`);
          console.log(`[probe animations] ${i * 250} ms: ${String(list)}`);
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      await sample("as started", 40);
      if (process.env["CAIRN_PROBE_TRACE"]) {
        // Chromium's memory-infra: a detailed dump of every process's allocators, written as a trace file.
        const file = await run(`await electron.contentTracing.startRecording({ included_categories: ["disabled-by-default-memory-infra"], excluded_categories: ["*"], memory_dump_config: { triggers: [{ mode: "detailed", periodic_interval_ms: 2000 }] } });
          await new Promise((r) => setTimeout(r, 5000));
          return electron.contentTracing.stopRecording(${JSON.stringify(process.env["CAIRN_PROBE_TRACE"])});`);
        console.log(`[probe ${variant}] trace written to ${String(file)}`);
      }
      if (process.env["CAIRN_PROBE_SHORT"]) return;
      await run("const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); w.minimize(); return 1;");
      await sample("minimized", 30);
      await run("const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); w.restore(); w.show(); w.moveTop(); w.focus(); return 1;");
      await sample("restored, on top, focused", 30);
      // Covered by another top-level window of this app, opaque and larger: the first is fully occluded.
      await run(`const b = new electron.BrowserWindow({ width: 1600, height: 1000, show: false, backgroundColor: "#808080" });
        b.center(); b.show(); b.moveTop(); globalThis.__cover = b; return 1;`);
      await sample("covered by another window", 30);
      await run("globalThis.__cover.destroy(); const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html')); w.moveTop(); w.focus(); return 1;");
      await sample("uncovered", 30);
    } finally {
      try {
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        /* gone */
      }
      await expectNoCairnProcesses();
    }
  });
}
