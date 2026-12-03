/**
 * The §7.6 / §7.4 budgets on the packaged app (P7): launch to a usable window, idle CPU and idle memory per process,
 * with no session, with a 120-event session open and with a 5,000-event session open; and the renderer's JavaScript
 * heap before and after a forced garbage collection, to tell live memory from garbage (D-P2-15 asked P7 for this).
 *
 * Idle numbers are taken with nothing attached (no Playwright, no inspector): the app is spawned directly, like a
 * person starting it, with a DevTools port open that the reading uses once, for a forced collection (B1), and closes.
 * The heap check attaches, because only DevTools can force a collection and read the heap.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { bounded, closeApp, expectCleanMachine, expectNoCairnProcesses, launch, waitForLog } from "./app.js";
import { seededDataDir } from "./live.js";
import { recordMetric } from "./metrics.js";
import { INSTALLED_EXE } from "./paths.js";
import { MiB, cairnProcesses, keepOnTop, parkCursor, powershell, windowFacts, type CairnProcess } from "./proc.js";

const p7: Record<string, unknown> = {};
test.afterAll(() => recordMetric("p7-budgets", p7));

function machine(): { onMains: boolean | null; cpuLoadPercent: number | null } {
  const out = powershell(
    "$b=(Get-CimInstance -Namespace root/wmi -ClassName BatteryStatus -ErrorAction SilentlyContinue | Select-Object -First 1).PowerOnline; $c=(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; \"$b|$c\"",
  ).trim();
  const [b, c] = out.split("|");
  return { onMains: b === "True" ? true : b === "False" ? false : null, cpuLoadPercent: c ? Number(c) : null };
}

function summary(list: CairnProcess[]) {
  const byRole: Record<string, { privateMiB: number; cpuSeconds: number }> = {};
  for (const p of list) byRole[p.role] = { privateMiB: MiB(p.privateBytes), cpuSeconds: Math.round(p.cpuSeconds * 100) / 100 };
  return { processes: list.length, privateMiB: MiB(list.reduce((n, p) => n + p.privateBytes, 0)), byRole };
}

/**
 * B1: one call to the renderer's DevTools endpoint (the port the app was started with), then the socket is closed:
 * nothing stays attached. Node 22's own WebSocket; the page target is the main window's.
 */
async function devtools(port: number, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
  const page = list.find((t) => t.type === "page" && t.url.startsWith("app://cairn/index.html"));
  if (!page) throw new Error(`no main window among the DevTools targets: ${list.map((t) => t.url).join(", ")}`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("the DevTools socket did not open"));
    });
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method}: no answer in 30 s`)), 30_000);
      ws.onmessage = (m) => {
        const msg = JSON.parse(String(m.data)) as { id?: number; result?: unknown; error?: { message: string } };
        if (msg.id !== 1) return;
        clearTimeout(timer);
        if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
        else resolve(msg.result);
      };
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
  } finally {
    ws.close();
  }
}

/**
 * B1, for the proof that the 190 line still catches a leak after the collection: the page keeps 64 MiB of numbers and
 * 200,000 small objects reachable from a global, so no collection can free them (what a real leak looks like).
 */
const LEAK =
  "globalThis.__b1Leak = { numbers: Array.from({ length: 64 }, () => { const a = new Float64Array(131072); for (let i = 0; i < a.length; i++) a[i] = Math.random(); return a; }), objects: Array.from({ length: 200000 }, (_, i) => ({ i, s: `leak-${i}` })) }; 1";

/** The limits (D-P7-12, unchanged): 190 MiB without the GPU process, 300 MiB in all. */
const LIMITS = { withoutGpuMiB: 190, totalMiB: 300 } as const;
const IDLE_CPU_LIMIT_PERCENT = 2;

/**
 * B1 (Ramin, 2026-11-17): what each reading promises. The total is judged on Cairn in use (its window touched once);
 * the 190 line on the live memory, after a forced collection in the renderer. Everything else is reported, not judged.
 */
function judge(r: { inUse: { privateMiB: number; gpuMiB: number }; collected: { privateMiB: number; gpuMiB: number } }): string[] {
  const breaches: string[] = [];
  const live = Math.round((r.collected.privateMiB - r.collected.gpuMiB) * 10) / 10;
  if (live >= LIMITS.withoutGpuMiB) breaches.push(`everything but the GPU process after a forced collection: ${live} MiB (limit ${LIMITS.withoutGpuMiB})`);
  if (r.inUse.privateMiB >= LIMITS.totalMiB) breaches.push(`the total in use: ${r.inUse.privateMiB} MiB, GPU ${r.inUse.gpuMiB} (limit ${LIMITS.totalMiB})`);
  return breaches;
}

const reading = (list: CairnProcess[]) => {
  const s = summary(list);
  const gpuMiB = s.byRole["gpu-process"]?.privateMiB ?? 0;
  return { ...s, gpuMiB, withoutGpuMiB: Math.round((s.privateMiB - gpuMiB) * 10) / 10 };
};

/**
 * Starts the app directly on `dataDir` (nothing attached; a DevTools port open, used once, for the collection) and
 * reads it three ways (B1):
 * 1. **untouched**: 60 s after it is usable, the window as the desktop left it (reported: Ramin's decision, the first
 *    minute after a launch nobody touched is measured, not promised), with the window's state as Windows reports it;
 * 2. **in use**: then the window is touched once from outside (raised and kept on top, the person's mouse passing
 *    through: S1, D-S1-04), left 30 s, the CPU read over 30 s more, and the memory read (the total is judged here);
 * 3. **collected**: a forced garbage collection in the renderer, then the memory read again (the 190 line is judged
 *    here; the raw reading of step 2 is reported beside it).
 * `CAIRN_E2E_PARK_CURSOR=over` parks the cursor at the window's middle for steps 2 and 3 (B1: the supervisor's lead).
 */
async function idleRun(name: string, dataDir: string, o: { leak?: boolean } = {}) {
  await bounded("nothing left by an earlier test", 30_000, expectCleanMachine);
  const startedAt = Date.now();
  const child = spawn(INSTALLED_EXE, [`--cairn-data-dir=${dataDir}`, "--remote-debugging-port=0"], { stdio: ["ignore", "ignore", "pipe"] });
  let port = 0;
  child.stderr?.on("data", (d: Buffer) => {
    const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(String(d));
    if (m) port = Number(m[1]);
  });
  const pid = child.pid ?? 0;
  try {
    const usable = await bounded(`${name}: first ping answered`, 40_000, () => waitForLog(dataDir, "main", (l) => l["msg"] === "first ping answered"));
    const data = usable["data"] as { sinceProcessStartMs?: number } | undefined;
    const usableAt = Date.now();
    // 1. Untouched: nothing done to the window for its first minute.
    await new Promise((r) => setTimeout(r, Math.max(0, 60_000 - (Date.now() - usableAt))));
    const untouchedWindow = windowFacts(pid);
    const untouched = { ...reading(cairnProcesses(INSTALLED_EXE)), window: { found: untouchedWindow.found, minimized: untouchedWindow.minimized, visible: untouchedWindow.visible, foreground: untouchedWindow.foreground, cursorOver: untouchedWindow.cursorOver } };
    // 2. In use: touched once, then left alone.
    let windowState = keepOnTop(pid, true);
    for (let i = 0; i < 20 && !windowState.found; i++) {
      await new Promise((r) => setTimeout(r, 250));
      windowState = keepOnTop(pid, true);
    }
    expect(windowState, "the app's window was not found, or is not on screen").toEqual({ found: true, minimized: false, visible: true });
    const parked = process.env["CAIRN_E2E_PARK_CURSOR"] === "over";
    if (parked) {
      const f = windowFacts(pid);
      parkCursor((f.rect.left + f.rect.right) / 2, (f.rect.top + f.rect.bottom) / 2);
    }
    await new Promise((r) => setTimeout(r, 30_000));
    const before = cairnProcesses(INSTALLED_EXE);
    const conditionBefore = machine();
    // S1: whether the cursor was over the window during the reading (every 5 s); B1: whether the window had the keyboard.
    const cursorSamples: boolean[] = [];
    const foregroundSamples: boolean[] = [];
    const cpuUntil = Date.now() + 30_000;
    while (Date.now() < cpuUntil) {
      const f = windowFacts(pid);
      cursorSamples.push(f.cursorOver);
      foregroundSamples.push(f.foreground);
      await new Promise((r) => setTimeout(r, Math.max(0, Math.min(5000, cpuUntil - Date.now()))));
    }
    const after = cairnProcesses(INSTALLED_EXE);
    const cpuByRole: Record<string, number> = {};
    for (const p of after) {
      const seconds = p.cpuSeconds - (before.find((b) => b.pid === p.pid)?.cpuSeconds ?? 0);
      cpuByRole[p.role] = (cpuByRole[p.role] ?? 0) + seconds;
    }
    const cpu = Object.values(cpuByRole).reduce((total, seconds) => total + seconds, 0);
    const idleCpuPercent = Math.round((cpu / 30) * 1000) / 10;
    const inUse = reading(after);
    // 3. Collected: the live memory. The leak proof makes the page keep memory first.
    if (!port) throw new Error("the app did not print its DevTools port");
    if (idleCpuPercent >= IDLE_CPU_LIMIT_PERCENT) {
      // Inspect only after the CPU interval. Attaching during it would change the measurement.
      const animationState = await devtools(port, "Runtime.evaluate", {
        expression: `document.getAnimations().map(a => ({ name: a.animationName, state: a.playState, iterations: String(a.effect?.getTiming().iterations) }))`,
        returnByValue: true,
      }).catch((error: unknown) => String(error));
      console.log(`[p7] ${name} animation state after CPU sample: ${JSON.stringify(animationState)}`);
    }
    if (o.leak) await devtools(port, "Runtime.evaluate", { expression: LEAK, returnByValue: true });
    await devtools(port, "HeapProfiler.collectGarbage");
    await new Promise((r) => setTimeout(r, 3000));
    const collected = reading(cairnProcesses(INSTALLED_EXE));
    const result = {
      launchToUsableMs: data?.sinceProcessStartMs ?? null,
      wallToUsableMs: usableAt - startedAt,
      untouched,
      inUse,
      collected,
      window: { keptOnTop: true, ...keepOnTop(pid, true), cursorParked: parked, cursorOverItSamples: cursorSamples.filter(Boolean).length, foregroundSamples: foregroundSamples.filter(Boolean).length, samples: cursorSamples.length },
      // The fields S1's table reads (idle-table.mjs): the in-use reading.
      privateMiB: inUse.privateMiB,
      byRole: inUse.byRole,
      idleCpuSecondsOver: { seconds: 30, cpu: Math.round(cpu * 1000) / 1000, percentOfOneCore: idleCpuPercent, byRole: cpuByRole },
      machine: { before: conditionBefore, after: machine() },
      ...(o.leak ? { leak: "64 MiB of numbers and 200,000 objects kept reachable before the collection" } : {}),
    };
    console.log(`[p7] ${name}: ${JSON.stringify(result)}`);
    const where = untouchedWindow.visible && !untouchedWindow.minimized ? "on screen" : "hidden or minimised";
    console.log(
      `[b1] ${name}: untouched ${untouched.privateMiB} (GPU ${untouched.gpuMiB}, ${where}${untouchedWindow.foreground ? ", foreground" : ""}) | in use ${inUse.privateMiB} (GPU ${inUse.gpuMiB}, without ${inUse.withoutGpuMiB}) | collected ${collected.privateMiB} (GPU ${collected.gpuMiB}, without ${collected.withoutGpuMiB}) | cursor over ${cursorSamples.filter(Boolean).length}/${cursorSamples.length}${parked ? " (parked)" : ""}, foreground ${foregroundSamples.filter(Boolean).length}/${foregroundSamples.length} | idle CPU ${result.idleCpuSecondsOver.percentOfOneCore} % of a core | machine CPU ${conditionBefore.cpuLoadPercent} % before, mains ${conditionBefore.onMains}`,
    );
    return result;
  } finally {
    if (pid) keepOnTop(pid, false);
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* gone */
    }
    await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
  }
}

test("idle memory and CPU per process: no session, a 120-event session, a 5,000-event session", async () => {
  test.setTimeout(720_000);
  const fresh = await idleRun("no session", mkdtempSync(join(tmpdir(), "cairn-e2e-data-")));
  const small = await idleRun("120 events", seededDataDir(120).dataDir);
  const large = await idleRun("5,000 events", seededDataDir(5000).dataDir);
  p7["idle"] = { fresh, small, large };
  // Near-zero CPU when idle (brief §7.6): under 2 % of one core across every process.
  for (const r of [fresh, small, large]) expect(r.idleCpuSecondsOver.percentOfOneCore).toBeLessThan(IDLE_CPU_LIMIT_PERCENT);
  // Idle memory (D-P7-12; B1, D-B1-01 and D-B1-02): the total on Cairn in use, the 190 line after a forced collection.
  // Each state's breaches are reported by name (soft); the limits are the brief's and unchanged. The untouched first
  // minute and the raw reading before the collection are printed above, not judged.
  for (const [name, r] of [["no session", fresh], ["120 events", small], ["5,000 events", large]] as const) expect.soft(judge(r), name).toEqual([]);
});

test("B1: a leak survives the forced collection and the 190 line catches it", async () => {
  test.setTimeout(300_000);
  const leaked = await idleRun("120 events, leaking on purpose", seededDataDir(120).dataDir, { leak: true });
  p7["leakProof"] = leaked;
  const breaches = judge(leaked);
  expect(breaches.some((b) => b.startsWith("everything but the GPU process after a forced collection")), JSON.stringify(breaches)).toBe(true);
  // The leak is live memory: the collection did not give it back.
  expect(leaked.collected.withoutGpuMiB - leaked.inUse.withoutGpuMiB).toBeGreaterThan(40);
});

test("the renderer's heap with a 5,000-event session, before and after a forced collection, after a full scroll", async () => {
  test.setTimeout(240_000);
  const seeded = seededDataDir(5000);
  const launchedAt = Date.now();
  const current = await launch([], seeded.dataDir);
  try {
    const { page } = current;
    await page.getByTestId("session-row").first().click();
    await expect(page.locator("[data-testid=transcript] [role=article]").first()).toHaveAttribute("aria-setsize", String(seeded.rows), { timeout: 30_000 });
    const shownMs = Date.now() - launchedAt;
    const cdp = await page.context().newCDPSession(page);
    const heap = async () => {
      const u = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number; totalSize: number };
      return { usedMiB: MiB(u.usedSize), totalMiB: MiB(u.totalSize) };
    };
    const renderer = () => MiB(cairnProcesses(INSTALLED_EXE).find((p) => p.role === "renderer")?.privateBytes ?? 0);
    const opened = { heap: await heap(), rendererPrivateMiB: renderer() };
    // Scroll the whole transcript (every row mounts and unmounts), then settle.
    await page.evaluate(async () => {
      const el = document.querySelector<HTMLElement>("[data-testid=transcript]")!;
      for (let i = 0; i <= 200; i++) {
        el.scrollTop = (i / 200) * (el.scrollHeight - el.clientHeight);
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      }
    });
    await page.waitForTimeout(3000);
    const scrolled = { heap: await heap(), rendererPrivateMiB: renderer() };
    // Left alone for a minute: does V8's own idle-time collection give the scroll's garbage back?
    await page.waitForTimeout(60_000);
    const idleMinute = { heap: await heap(), rendererPrivateMiB: renderer() };
    await cdp.send("HeapProfiler.enable");
    await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(3000);
    const collected = { heap: await heap(), rendererPrivateMiB: renderer() };
    p7["rendererHeap"] = { events: 5000, rows: seeded.rows, sessionShownMsFromSpawn: shownMs, opened, scrolled, idleMinute, collected };
    console.log(`[p7] renderer heap: ${JSON.stringify(p7["rendererHeap"])}`);
    expect(collected.heap.usedMiB).toBeLessThan(200);
  } finally {
    await closeApp(current.app);
    await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
  }
});
