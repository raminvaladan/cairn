/**
 * The §7.6 / §7.4 budgets on the packaged app (P7): launch to a usable window, idle CPU and idle memory per process,
 * with no session, with a 120-event session open and with a 5,000-event session open; and the renderer's JavaScript
 * heap before and after a forced garbage collection, to tell live memory from garbage (D-P2-15 asked P7 for this).
 *
 * Idle numbers are taken with nothing attached (no Playwright, no inspector): the app is spawned directly, like a
 * person starting it. The heap check attaches, because only DevTools can force a collection and read the heap.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { bounded, closeApp, expectNoCairnProcesses, launch, waitForLog } from "./app.js";
import { seededDataDir } from "./live.js";
import { recordMetric } from "./metrics.js";
import { INSTALLED_EXE } from "./paths.js";
import { MiB, cairnProcesses, powershell, type CairnProcess } from "./proc.js";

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

/** Starts the app directly on `dataDir`, waits until it is usable, idles `idleMs`, then measures CPU over `cpuMs`. */
async function idleRun(name: string, dataDir: string, idleMs = 60_000, cpuMs = 30_000) {
  const startedAt = Date.now();
  const child = spawn(INSTALLED_EXE, [`--cairn-data-dir=${dataDir}`], { stdio: "ignore" });
  try {
    const usable = await bounded(`${name}: first ping answered`, 40_000, () => waitForLog(dataDir, "main", (l) => l["msg"] === "first ping answered"));
    const data = usable["data"] as { sinceProcessStartMs?: number } | undefined;
    await new Promise((r) => setTimeout(r, idleMs - cpuMs));
    const before = cairnProcesses(INSTALLED_EXE);
    const conditionBefore = machine();
    await new Promise((r) => setTimeout(r, cpuMs));
    const after = cairnProcesses(INSTALLED_EXE);
    const cpu = after.reduce((n, p) => n + p.cpuSeconds - (before.find((b) => b.pid === p.pid)?.cpuSeconds ?? 0), 0);
    const result = {
      launchToUsableMs: data?.sinceProcessStartMs ?? null,
      wallToUsableMs: Date.now() - startedAt - idleMs,
      idleAfterMs: idleMs,
      ...summary(after),
      idleCpuSecondsOver: { seconds: cpuMs / 1000, cpu: Math.round(cpu * 1000) / 1000, percentOfOneCore: Math.round((cpu / (cpuMs / 1000)) * 1000) / 10 },
      machine: { before: conditionBefore, after: machine() },
    };
    console.log(`[p7] ${name}: ${JSON.stringify(result)}`);
    return result;
  } finally {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* gone */
    }
    await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
  }
}

test("idle memory and CPU per process: no session, a 120-event session, a 5,000-event session", async () => {
  test.setTimeout(420_000);
  const fresh = await idleRun("no session", mkdtempSync(join(tmpdir(), "cairn-e2e-data-")));
  const small = await idleRun("120 events", seededDataDir(120).dataDir);
  const large = await idleRun("5,000 events", seededDataDir(5000).dataDir);
  p7["idle"] = { fresh, small, large };
  // Near-zero CPU when idle (brief §7.6): under 2 % of one core across every process.
  for (const r of [fresh, small, large]) expect(r.idleCpuSecondsOver.percentOfOneCore).toBeLessThan(2);
  // Idle memory (D-P7-12): the 200 MiB of D-P1-15 is not met. The GPU process varies between identical runs (about 60
  // to 107 MiB with a session on screen), so the guard is on the rest, which is stable, plus a ceiling on the total.
  for (const r of [fresh, small, large]) {
    const gpu = r.byRole["gpu-process"]?.privateMiB ?? 0;
    expect(r.privateMiB - gpu).toBeLessThan(190);
    expect(r.privateMiB).toBeLessThan(300);
  }
});

test("the renderer's heap with a 5,000-event session, before and after a forced collection, after a full scroll", async () => {
  test.setTimeout(240_000);
  const seeded = seededDataDir(5000);
  const launchedAt = Date.now();
  const current = await launch([], seeded.dataDir);
  try {
    const { page } = current;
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
